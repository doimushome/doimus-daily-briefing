# doimus-daily-briefing

A read-only Doimus **intelligence** that turns the hub's facts into one
plain-language daily briefing: weather, waste collection, who is home, energy
and the attention items raised by the other intelligences. It owns no hardware
and never commands a device.

## What it does

- **Headline.** A time-of-day greeting followed by the current weather, the
  waste collection due today or tomorrow, and how many things need attention —
  e.g. *"Good morning — 12°C, light rain · Organico today · 2 things need
  attention"*. Turn the greeting off in settings if you prefer it plain.
- **Weather.** Reads `weather-core` (temperature, condition) and
  `weather-core-forecast-1` (high/low, rain chance) from the hub's Weather
  service.
- **Waste collection.** Reads the Aprica sensors (`aprica-*`): what is
  collected today, tomorrow, and in the next few days.
- **Home.** Reads the hub's `people-at-home` count.
- **Energy.** Samples consumption meters locally and keeps a 7-day daily total,
  showing today, yesterday, and today's solar production from Enphase/Solarman
  cards. Production meters are not counted as consumption.
- **Needs attention.** Pulls the open warnings from the other intelligence cards
  when they are installed: Maintenance (due items), House Rhythm (alerts),
  Battery Notes (low batteries) and Air Quality (poor / needs airing).
- **Automation keys.** `alert`, `attention_count`, `weather`, `waste`, `energy_summary`,
  `energy_today`, `energy_yesterday`, `solar_today`, `people` and `details`.

## Setup

1. Install the plugin with `devices:read` and `devices:virtual` only.
2. Enable the hub's **Weather** service and install whichever companion
   intelligences you want summarised (all optional).
3. Open **Intelligence → Daily Briefing** and leave the card switch on.

## Configuration

| Setting | Default | Meaning |
|---|---|---|
| Start with a time-of-day greeting | on | Adds Good morning / afternoon / evening. |
| Refresh interval | 300 s | How often the briefing is recomputed. |
| Timezone | hub's timezone | IANA zone for the greeting and daily energy totals. |

## Limits

- Energy totals are sampled from cumulative meter counters while the plugin is
  running; a day when the hub was off is missing rather than invented. History
  is kept in `$DOIMUS_DATA/doimus-daily-briefing.json` (mode 0600) for 7 days.
- The attention list only reads the four named intelligence cards when they are
  installed; it does not analyse devices itself.
- Waste and weather sections simply omit themselves when their sources are not
  configured.
- The plugin never sends a notification by itself; use its `status_text` or
  `attention_count` in an automation to get a push.

## Development

```bash
npm test
node --check index.js
```

## License

MIT — see [LICENSE.md](LICENSE.md).
