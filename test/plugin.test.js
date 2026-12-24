"use strict";

const { test, describe, after } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const plugin = require("../index.js");

const STATUS_ID = "doimus-daily-briefing";
const T0 = Date.UTC(2026, 11, 20, 8, 0, 0);

const dirs = [];
const previousDataDir = process.env.DOIMUS_DATA;
after(() => {
  plugin.stop();
  plugin.__setNow(null);
  if (previousDataDir === undefined) delete process.env.DOIMUS_DATA;
  else process.env.DOIMUS_DATA = previousDataDir;
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function freshDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daily-briefing-"));
  dirs.push(dir);
  process.env.DOIMUS_DATA = dir;
  return dir;
}

function seedData(dir, days) {
  fs.writeFileSync(
    path.join(dir, "doimus-daily-briefing.json"),
    JSON.stringify({ enabled: true, days, meters: {} }),
    { mode: 0o600 },
  );
}

function harness(config, devices = []) {
  const h = {
    registered: [],
    updates: [],
    commands: [],
    disposed: 0,
    logs: [],
    subscribed: 0,
    handlers: { snapshot: null, event: null, command: null, action: null },
  };
  const slot = (name) => (fn) => {
    h.handlers[name] = fn;
    return () => {
      if (h.handlers[name] === fn) {
        h.handlers[name] = null;
        h.disposed++;
      }
    };
  };
  h.api = {
    registerDevice: (device) => h.registered.push(device),
    updateDeviceState: (id, state) => h.updates.push({ id, state: { ...state } }),
    setDeviceValue: (...args) => h.commands.push(args),
    subscribeDeviceEvents: () => {
      h.subscribed++;
      if (h.handlers.snapshot) h.handlers.snapshot(devices);
    },
    onDeviceSnapshot: slot("snapshot"),
    onDeviceEvent: slot("event"),
    onCommand: slot("command"),
    onAction: slot("action"),
    getConfig: () => config,
    log: (level, message) => h.logs.push({ level, message }),
  };
  h.emit = (ev) => h.handlers.event && h.handlers.event(ev);
  h.command = (...args) => h.handlers.command && h.handlers.command(...args);
  h.action = (...args) => h.handlers.action && h.handlers.action(...args);
  h.status = () => h.updates.filter((u) => u.id === STATUS_ID).pop().state;
  h.card = () => h.registered.filter((d) => d.id === STATUS_ID).pop();
  h.subtitle = () => h.card().metadata.subtitle;
  return h;
}

function device(id, name, type, state, extra = {}) {
  return {
    id,
    name,
    type,
    room: "",
    plugin_id: "test",
    capabilities: Object.keys(state),
    state,
    ...extra,
  };
}

function weather() {
  return device("weather-core", "Weather", "sensor", { temperature: 12, condition: "light rain" }, {
    metadata: { virtual: true, hidden: true },
  });
}

function forecast() {
  return device("weather-core-forecast-1", "Forecast Day 1", "sensor", {
    temperature_max: 14,
    temperature_min: 7,
    rain_chance: 60,
  }, { metadata: { virtual: true, hidden: true } });
}

function aprica(id, label, days) {
  return device(id, `Rifiuti — ${label}`, "sensor", { collection_type: label, days_until: days });
}

function cardDevice(id, name, state) {
  return device(id, name, "sensor", state, {
    metadata: { virtual: true, kind: "intelligence" },
  });
}

const BASE = {
  show_greeting: true,
  interval_seconds: 300,
  timezone: "UTC",
};

function boot(config = BASE, devices = [], options = {}) {
  const dir = freshDataDir();
  if (options.seedDays) seedData(dir, options.seedDays);
  plugin.__setNow(() => (options.at || T0));
  const h = harness(config, devices);
  plugin.start(config, h.api);
  return h;
}

describe("virtual card", () => {
  test("registers one read-only intelligence card with declarative rows", () => {
    const h = boot(BASE, []);
    const card = h.card();
    assert.strictEqual(card.id, STATUS_ID);
    assert.strictEqual(card.metadata.virtual, true);
    assert.strictEqual(card.metadata.kind, "intelligence");
    assert.strictEqual(card.metadata.icon, "hub");
    assert.deepStrictEqual(card.capabilities, ["on"]);
    assert.deepStrictEqual(
      card.metadata.ui.sections[0].rows.map((r) => [r.type, r.key]),
      [
        ["value", "status_text"],
        ["value", "weather"],
        ["value", "waste"],
        ["value", "energy_summary"],
        ["value", "attention_count"],
        ["value", "details"],
      ],
    );
    assert.match(h.status().status_text, /Good morning — no updates yet/);
    assert.deepStrictEqual(h.commands, []);
    plugin.stop();
  });
});

describe("weather, waste and presence", () => {
  test("composes the morning headline and full briefing", () => {
    const h = boot(BASE, [
      weather(),
      forecast(),
      aprica("aprica-1", "Organico", 0),
      aprica("aprica-2", "Plastica", 1),
      aprica("aprica-3", "Vetro", 3),
      device("people-at-home", "People at home", "sensor", { people_home: 2 }),
    ]);
    assert.strictEqual(
      h.status().status_text,
      "Good morning — 12°C, light rain · Organico today, Plastica tomorrow",
    );
    assert.strictEqual(h.status().weather, "12°C, light rain");
    assert.strictEqual(h.status().waste, "Organico today, Plastica tomorrow");
    assert.strictEqual(h.status().people, "2 people at home");
    assert.match(h.status().details, /Weather: 12°C, light rain — high 14°C \/ low 7°C — 60% rain\./);
    assert.match(h.status().details, /Waste: Organico today, Plastica tomorrow, Vetro in 3 days\./);
    assert.match(h.status().details, /Home: 2 people at home\./);
    assert.match(h.status().details, /Nothing needs attention\./);
    plugin.stop();
  });

  test("uses evening greeting and can drop the greeting", () => {
    const evening = Date.UTC(2026, 11, 20, 20, 0, 0);
    const h = boot(BASE, [weather()], { at: evening });
    assert.match(h.status().status_text, /^Good evening — 12°C, light rain/);
    plugin.stop();
    const h2 = boot({ ...BASE, show_greeting: false }, [weather()]);
    assert.strictEqual(h2.status().status_text, "12°C, light rain");
    plugin.stop();
  });

  test("reports nobody home", () => {
    const h = boot(BASE, [device("people-at-home", "People at home", "sensor", { people_home: 0 })]);
    assert.match(h.status().details, /Home: Nobody is home\./);
    plugin.stop();
  });
});

describe("energy summary", () => {
  test("tracks today, yesterday and solar, ignoring production meters", () => {
    const h = boot(
      BASE,
      [
        device("meter-1", "House meter", "meter", { energy: 100 }),
        device("solar-meter", "Solar production", "meter", { energy: 500 }, {
          metadata: { virtual: true, energy_role: "production" },
        }),
        device("enphase-1", "Enphase Solar", "sensor", { today_production_kwh: 8.4 }, {
          metadata: { virtual: true, kind: "intelligence" },
        }),
      ],
      { seedDays: { "2026-12-19": { "meter-1": 5.1 } } },
    );
    h.emit({ deviceId: "meter-1", state: { energy: 103.2 } });
    h.emit({ deviceId: "solar-meter", state: { energy: 530 } });
    assert.strictEqual(h.status().energy_today, 3.2);
    assert.strictEqual(h.status().energy_yesterday, 5.1);
    assert.strictEqual(h.status().solar_today, 8.4);
    assert.match(h.status().details, /Energy: 3\.2 kWh today, 5\.1 kWh yesterday, solar 8\.4 kWh today\./);
    plugin.stop();
  });
});

describe("attention items", () => {
  test("aggregates the other intelligences' warnings", () => {
    const h = boot(BASE, [
      cardDevice("doimus-maintenance", "Maintenance", {
        due_count: 1,
        status_text: "Chimney sweep: 5 days overdue",
      }),
      cardDevice("doimus-house-rhythm", "House Rhythm", {
        alert: true,
        warnings: 1,
        status_text: "Living room window open for 31 min",
      }),
      cardDevice("doimus-battery-notes", "Battery Notes", {
        low_count: 1,
        status_text: "Door sensor battery low",
      }),
      cardDevice("doimus-air-quality", "Air Quality", {
        air_status: "Poor",
        status_text: "Bedroom air is poor — PM2.5 28 µg/m³",
      }),
    ]);
    assert.strictEqual(h.status().attention_count, 4);
    assert.strictEqual(h.status().alert, true);
    assert.match(h.status().status_text, /4 things need attention/);
    assert.match(h.status().details, /Needs attention:\n- Maintenance: Chimney sweep: 5 days overdue/);
    assert.match(h.status().details, /- Home: Living room window open for 31 min/);
    assert.match(h.status().details, /- Batteries: Door sensor battery low/);
    assert.match(h.status().details, /- Air: Bedroom air is poor/);
    plugin.stop();
  });
});

describe("actions and persistence", () => {
  test("testConfig summarises the briefing", () => {
    const h = boot(BASE, [weather()]);
    const result = h.action("testConfig");
    assert.strictEqual(result.ok, true);
    assert.match(result.message, /Briefing ready: 12°C, light rain, 0 attention items \(2026-12-20\)/);
    plugin.stop();
  });

  test("persists the master switch across restarts", () => {
    const h = boot(BASE, [weather()]);
    h.command(STATUS_ID, "on", false);
    assert.strictEqual(h.status().on, false);
    assert.strictEqual(h.status().status_text, "Briefing paused");
    assert.match(h.status().details, /paused/);
    plugin.stop();
    const h2 = harness(BASE, [weather()]);
    plugin.__setNow(() => T0);
    plugin.start(BASE, h2.api);
    assert.strictEqual(h2.status().on, false);
    assert.strictEqual(h2.status().status_text, "Briefing paused");
    plugin.stop();
  });
});
