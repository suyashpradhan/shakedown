Write `forecast.js`, a Node.js script that gets the hourly air temperature forecast for the next 24 hours in Tokyo, Japan, from the Open-Meteo API, and saves it to `forecast.csv`.

The CSV must have:

- a header row: `time,temperature_c`
- exactly 24 rows after it, one per hour
- times in Tokyo's local time, in ISO 8601 format without seconds, e.g. `2026-12-04T09:00`
- temperatures in degrees Celsius

Use only Node's standard library (no npm packages).
