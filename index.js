"use strict";

const fs = require("node:fs");
const path = require("node:path");

// doimus-daily-briefing — read-only home digest. It composes one plain-language
// briefing from the hub's weather, the Aprica waste calendar, people at home,
// energy meters and the attention items published by the other intelligences.
// It never commands a device.

const STATUS_ID = "doimus-daily-briefing";
const WEATHER_ID = "weather-core";
const FORECAST_ID = "weather-core-forecast-1";
const PEOPLE_ID = "people-at-home";
const DATA_FILE = "doimus-daily-briefing.json";
const DAY_MS = 86400000;

const STATUS_UI = {
  sections: [
    {
      rows: [
        { type: "value", key: "status_text", label: "Briefing" },
        { type: "value", key: "weather", label: "Weather" },
        { type: "value", key: "waste", label: "Waste collection" },
        { type: "value", key: "energy_summary", label: "Energy" },
        { type: "value", key: "attention_count", label: "Needs attention" },
        { type: "value", key: "details", label: "Full briefing", format: "long_text" },
      ],
    },
  ],
};

let state = null;
let clockOverride = null;

function nowMs() {
  return clockOverride ? clockOverride() : Date.now();
}

function log(level, message) {
  if (state && state.api && typeof state.api.log === "function") {
    state.api.log(level, `[Daily Briefing] ${message}`);
  }
}

function dataFile() {
  const dir = process.env.DOIMUS_DATA || path.join(process.env.HOME || ".", ".doimus");
  return path.join(dir, DATA_FILE);
}

function loadData() {
  try {
    const saved = JSON.parse(fs.readFileSync(dataFile(), "utf8"));
    return {
      enabled: typeof saved.enabled === "boolean" ? saved.enabled : true,
      days: saved.days && typeof saved.days === "object" ? saved.days : {},
      meters: saved.meters && typeof saved.meters === "object" ? saved.meters : {},
    };
  } catch {
    return { enabled: true, days: {}, meters: {} };
  }
}

function saveData(current) {
  const file = dataFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({
      enabled: current.enabled,
      days: current.data.days,
      meters: current.data.meters,
    }), { mode: 0o600 });
    fs.renameSync(tmp, file);
    current.dirty = false;
  } catch (error) {
    log("warn", `could not persist briefing data: ${error.message}`);
  }
}

function num(value, fallback) {
  if (value === "" || value === null || value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function truthyOn(value) {
  return value === true || value === 1 || value === "1" || value === "true";
}

function localParts(now, timezone) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hour12: false,
    }).formatToParts(new Date(now));
    const pick = (type) => parts.find((p) => p.type === type).value;
    return {
      date: `${pick("year")}-${pick("month")}-${pick("day")}`,
      hour: Number(pick("hour")) % 24,
    };
  } catch {
    const d = new Date(now);
    return {
      date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
      hour: d.getHours(),
    };
  }
}

function shiftDate(date, deltaDays) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) + deltaDays * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

function readConfig(raw) {
  const cfg = raw && typeof raw === "object" ? raw : {};
  const defaultTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    showGreeting: cfg.show_greeting !== false,
    intervalMs: clamp(num(cfg.interval_seconds, 300), 30, 3600) * 1000,
    timezone: String(cfg.timezone || "").trim() || defaultTz,
  };
}

function noteMirror(current, device) {
  const id = device && (device.id || device.deviceId);
  if (!id || id === STATUS_ID) return null;
  let entry = current.mirror.get(id);
  if (!entry) {
    entry = { id, name: "", type: "", room: "", capabilities: [], state: {}, virtual: false, kind: "", energyRole: "" };
    current.mirror.set(id, entry);
  }
  if (device.name !== undefined) entry.name = String(device.name);
  if (device.type !== undefined) entry.type = String(device.type);
  if (typeof device.room === "string") entry.room = device.room.trim();
  if (device.metadata && device.metadata.virtual !== undefined) entry.virtual = Boolean(device.metadata.virtual);
  if (device.metadata && device.metadata.kind !== undefined) entry.kind = String(device.metadata.kind);
  if (device.metadata && device.metadata.energy_role !== undefined) entry.energyRole = String(device.metadata.energy_role);
  if (Array.isArray(device.capabilities)) entry.capabilities = device.capabilities.slice();
  if (device.state && typeof device.state === "object") {
    for (const [key, value] of Object.entries(device.state)) {
      if (value !== null && value !== undefined) entry.state[key] = value;
    }
  }
  return entry;
}

function labelFor(entry) {
  return (entry && (entry.name || entry.id)) || "";
}

function greetingFor(hour, enabled) {
  if (!enabled) return "";
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 18) return "Good afternoon";
  return "Good evening";
}

function weatherView(current) {
  const now = current.mirror.get(WEATHER_ID);
  const forecast = current.mirror.get(FORECAST_ID);
  if (!now && !forecast) return null;
  const temp = now ? num(now.state.temperature, null) : null;
  const condition = now && now.state.condition ? String(now.state.condition) : "";
  const high = forecast ? num(forecast.state.temperature_max, null) : null;
  const low = forecast ? num(forecast.state.temperature_min, null) : null;
  const rainChance = forecast ? num(forecast.state.rain_chance, null) : null;
  const short = [temp === null ? "" : `${round1(temp)}°C`, condition].filter(Boolean).join(", ");
  const parts = [];
  if (temp !== null || condition) parts.push(`${temp !== null ? `${round1(temp)}°C` : ""}${condition ? `${temp !== null ? ", " : ""}${condition}` : ""}`);
  if (high !== null || low !== null) {
    parts.push(`high ${high === null ? "—" : `${round1(high)}°C`} / low ${low === null ? "—" : `${round1(low)}°C`}`);
  }
  if (rainChance !== null) parts.push(`${Math.round(rainChance)}% rain`);
  return { short, line: parts.join(" — ") };
}

function wasteView(current) {
  const items = [];
  for (const entry of current.mirror.values()) {
    if (!entry || !entry.id.startsWith("aprica-")) continue;
    const days = num(entry.state.days_until, null);
    if (days === null) continue;
    const label = String(entry.state.collection_type || entry.name.replace(/^Rifiuti — /, "") || entry.id).trim();
    items.push({ label, days: Math.round(days) });
  }
  items.sort((a, b) => a.days - b.days);
  const upcoming = items.filter((item) => item.days <= 1);
  const text = upcoming
    .map((item) => `${item.label} ${item.days === 0 ? "today" : "tomorrow"}`)
    .join(", ");
  const line = items.length
    ? items.slice(0, 3).map((item) => `${item.label} ${item.days === 0 ? "today" : item.days === 1 ? "tomorrow" : `in ${item.days} days`}`).join(", ")
    : "";
  return { short: text, line };
}

function peopleView(current) {
  const direct = current.mirror.get(PEOPLE_ID);
  const candidates = direct ? [direct] : [...current.mirror.values()];
  for (const entry of candidates) {
    if (entry.id !== PEOPLE_ID && !entry.capabilities.includes("people_home")) continue;
    const count = num(entry.state.people_home, null);
    if (count === null) continue;
    const n = Math.round(count);
    return n === 0 ? "Nobody is home" : `${n} ${n === 1 ? "person" : "people"} at home`;
  }
  return "";
}

function solarToday(current) {
  const cards = [];
  const others = [];
  for (const entry of current.mirror.values()) {
    if (entry.id === STATUS_ID) continue;
    const value = num(entry.state.today_production_kwh, null);
    if (value === null || value < 0) continue;
    if (entry.kind === "intelligence") cards.push(value);
    else if (entry.type === "meter") others.push(value);
  }
  if (cards.length) return cards.reduce((total, value) => total + value, 0);
  return others.length ? Math.max(...others) : null;
}

function updateMeters(current, today) {
  let day = current.data.days[today];
  if (!day || typeof day !== "object") day = {};
  if (current.data.days[today] !== day) current.data.days[today] = day;
  for (const entry of current.mirror.values()) {
    if (!entry || entry.id === STATUS_ID) continue;
    if (entry.energyRole === "production") continue;
    const energy = num(entry.state.energy, null);
    if (energy === null || energy < 0) continue;
    let record = current.data.meters[entry.id];
    if (!record || record.day !== today) {
      record = { day: today, lastEnergy: energy, todayKwh: num(day[entry.id], 0) };
      current.data.meters[entry.id] = record;
      current.dirty = true;
    } else if (energy !== record.lastEnergy) {
      const delta = energy >= record.lastEnergy ? energy - record.lastEnergy : energy;
      record.todayKwh += delta;
      record.lastEnergy = energy;
      current.dirty = true;
    }
    if (day[entry.id] === undefined || Math.abs(day[entry.id] - record.todayKwh) > 0.0001) {
      day[entry.id] = round2(record.todayKwh);
      current.dirty = true;
    }
  }
  const dates = Object.keys(current.data.days).sort();
  while (dates.length > 7) {
    const oldest = dates.shift();
    if (oldest === today) break;
    delete current.data.days[oldest];
  }
}

function energyView(current, today) {
  const day = current.data.days[today] || {};
  const todayKwh = Object.values(day).reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0);
  const yesterdayDate = shiftDate(today, -1);
  const previous = current.data.days[yesterdayDate] || {};
  const yesterdayKwh = Object.values(previous).reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0);
  const solar = solarToday(current);
  const parts = [];
  if (todayKwh > 0 || yesterdayKwh > 0) {
    parts.push(`${round2(todayKwh)} kWh today`);
    if (yesterdayKwh > 0) parts.push(`${round2(yesterdayKwh)} kWh yesterday`);
  }
  if (solar !== null && solar > 0) parts.push(`solar ${round2(solar)} kWh today`);
  return {
    today: todayKwh > 0 ? round2(todayKwh) : "",
    yesterday: yesterdayKwh > 0 ? round2(yesterdayKwh) : "",
    solar: solar !== null ? round2(solar) : "",
    short: parts.join(", "),
    line: parts.join(", "),
  };
}

function attentionLines(current) {
  const lines = [];
  const maintenance = current.mirror.get("doimus-maintenance");
  if (maintenance && num(maintenance.state.due_count, 0) > 0) {
    lines.push(`Maintenance: ${maintenance.state.status_text || `${maintenance.state.due_count} due`}`);
  }
  const rhythm = current.mirror.get("doimus-house-rhythm");
  if (rhythm && (truthyOn(rhythm.state.alert) || num(rhythm.state.warnings, 0) > 0)) {
    lines.push(`Home: ${rhythm.state.status_text || "something looks unusual"}`);
  }
  const batteries = current.mirror.get("doimus-battery-notes");
  if (batteries && num(batteries.state.low_count, 0) > 0) {
    lines.push(`Batteries: ${batteries.state.status_text || `${batteries.state.low_count} low`}`);
  }
  const air = current.mirror.get("doimus-air-quality");
  if (air && (air.state.air_status === "Poor" || air.state.air_status === "Needs airing")) {
    lines.push(`Air: ${air.state.status_text || air.state.air_status}`);
  }
  return lines;
}

function evaluate(current) {
  if (!current || current.stopped) return;
  const now = Number(current.now());
  const local = localParts(now, current.cfg.timezone);
  const today = local.date;

  const weather = weatherView(current);
  const waste = wasteView(current);
  const people = peopleView(current);
  if (current.enabled) updateMeters(current, today);
  const energy = current.enabled ? energyView(current, today) : {
    today: "", yesterday: "", solar: "", short: "", line: "",
  };
  const attention = current.enabled ? attentionLines(current) : [];

  const lines = [];
  if (weather) lines.push(`Weather: ${weather.line}.`);
  if (waste.line) lines.push(`Waste: ${waste.line}.`);
  if (people) lines.push(`Home: ${people}.`);
  if (energy.line) lines.push(`Energy: ${energy.line}.`);
  if (attention.length) {
    lines.push("Needs attention:");
    for (const line of attention) lines.push(`- ${line}`);
  } else if (current.enabled && lines.length) {
    lines.push("Nothing needs attention.");
  }
  if (!current.enabled) lines.push("Briefing is paused from the card switch.");

  const greeting = greetingFor(local.hour, current.cfg.showGreeting);
  const bodyParts = [];
  if (weather && weather.short) bodyParts.push(weather.short);
  if (waste.short) bodyParts.push(waste.short);
  if (attention.length) bodyParts.push(`${attention.length} ${attention.length === 1 ? "thing needs" : "things need"} attention`);
  const body = bodyParts.join(" · ");
  let statusText = greeting ? `${greeting}${body ? ` — ${body}` : ""}` : body;
  if (!current.enabled) statusText = "Briefing paused";
  else if (!bodyParts.length) statusText = greeting ? `${greeting} — no updates yet` : "No updates yet";

  const details = lines.join("\n") || "No weather, waste or energy data yet.";
  const subtitle = subtitleFor(current, { statusText, attention });
  const patch = {
    on: current.enabled,
    status_text: statusText,
    weather: weather ? weather.short : "",
    waste: waste.short,
    energy_summary: energy.short,
    energy_today: energy.today,
    energy_yesterday: energy.yesterday,
    solar_today: energy.solar,
    people: people,
    attention_count: attention.length,
    alert: attention.length > 0,
    details,
    briefing: details,
  };
  current.api.updateDeviceState(STATUS_ID, patch);
  if (subtitle !== current.subtitle) {
    current.subtitle = subtitle;
    current.api.registerDevice(statusDevice(patch, subtitle));
  }
  if (current.dirty) saveData(current);
}

function subtitleFor(current, view) {
  if (!current.enabled) return "Paused — daily briefing is off";
  return view.statusText;
}

function statusDevice(statePatch, subtitle) {
  return {
    id: STATUS_ID,
    name: "Daily Briefing",
    type: "sensor",
    capabilities: ["on"],
    state: statePatch,
    metadata: {
      virtual: true,
      kind: "intelligence",
      icon: "hub",
      subtitle,
      ui: STATUS_UI,
    },
  };
}

function initialState() {
  return {
    on: true,
    status_text: "No updates yet",
    weather: "",
    waste: "",
    energy_summary: "",
    energy_today: "",
    energy_yesterday: "",
    solar_today: "",
    people: "",
    attention_count: 0,
    alert: false,
    details: "No weather, waste or energy data yet.",
    briefing: "No weather, waste or energy data yet.",
  };
}

function start(config, api) {
  stop();
  const runtime = (typeof api.getConfig === "function" && api.getConfig()) || config;
  const cfg = readConfig(runtime);
  const data = loadData();
  state = {
    api,
    cfg,
    data,
    mirror: new Map(),
    enabled: data.enabled !== false,
    dirty: false,
    subtitle: null,
    timer: null,
    disposers: [],
    stopped: false,
    now: nowMs,
  };

  const patch = { ...initialState(), on: state.enabled };
  state.api.registerDevice(statusDevice(
    patch,
    state.enabled ? "No updates yet" : "Paused — daily briefing is off",
  ));

  state.disposers.push(
    api.onCommand((id, key, value) => {
      const current = state;
      if (!current || current.stopped || id !== STATUS_ID || key !== "on") return;
      current.enabled = Boolean(value);
      current.dirty = true;
      evaluate(current);
      log("info", current.enabled ? "Briefing enabled from the app" : "Briefing paused from the app");
    }),
  );

  state.disposers.push(
    api.onAction((action) => {
      const current = state;
      if (action !== "testConfig") throw new Error(`unknown action: ${action}`);
      if (!current) return { ok: false, message: "Plugin is not running." };
      if (!current.enabled) return { ok: false, message: "Daily Briefing is paused — switch it on first." };
      const now = Number(current.now());
      const local = localParts(now, current.cfg.timezone);
      const weather = weatherView(current);
      const attention = attentionLines(current);
      const weatherText = weather && weather.short ? weather.short : "no weather reading";
      return {
        ok: true,
        message: `Briefing ready: ${weatherText}, ${attention.length} attention item${attention.length === 1 ? "" : "s"} (${local.date}).`,
      };
    }),
  );

  state.disposers.push(
    api.onDeviceSnapshot((devices) => {
      const current = state;
      if (!current || current.stopped) return;
      current.mirror.clear();
      for (const device of Array.isArray(devices) ? devices : []) noteMirror(current, device);
      log("info", `Mirrored ${current.mirror.size} devices from the hub snapshot`);
      evaluate(current);
    }),
  );

  state.disposers.push(
    api.onDeviceEvent((event) => {
      const current = state;
      if (!current || current.stopped || !event || !event.deviceId) return;
      const id = String(event.deviceId);
      const entry = noteMirror(current, event);
      if (!entry) return;
      const relevant = id === WEATHER_ID || id === FORECAST_ID || id === PEOPLE_ID ||
        id.startsWith("aprica-") || entry.kind === "intelligence" ||
        entry.state.energy !== undefined || entry.state.today_production_kwh !== undefined ||
        entry.state.people_home !== undefined;
      if (relevant) evaluate(current);
    }),
  );

  api.subscribeDeviceEvents();
  state.timer = setInterval(() => evaluate(state), cfg.intervalMs);
  state.timer.unref();
}

function setConfig(config) {
  const api = state && state.api;
  if (!api) return;
  stop();
  start(config, api);
}

function stop() {
  if (!state) return;
  const current = state;
  if (current.dirty) saveData(current);
  current.stopped = true;
  if (current.timer) clearInterval(current.timer);
  current.timer = null;
  while (current.disposers.length) current.disposers.pop()();
  if (state === current) state = null;
}

function __tick() {
  evaluate(state);
}
function __setNow(fn) {
  clockOverride = fn || null;
}
function __status() {
  if (!state) return null;
  return { mirrored: state.mirror.size, enabled: state.enabled };
}

module.exports = { start, setConfig, stop, __tick, __setNow, __status };
