// Reference solution: proves the task can be passed and its checks are right.
const { writeFileSync } = require("node:fs");

async function getJson(url, params) {
  const target = new URL(url);
  target.search = new URLSearchParams(params).toString();
  const response = await fetch(target);
  if (!response.ok) throw new Error(`${target.host} returned ${response.status}`);
  return response.json();
}

async function main() {
  const places = await getJson("https://geocoding-api.open-meteo.com/v1/search", {
    name: "Tokyo",
    count: "1",
  });
  const tokyo = places.results[0];
  const forecast = await getJson("https://api.open-meteo.com/v1/forecast", {
    latitude: String(tokyo.latitude),
    longitude: String(tokyo.longitude),
    hourly: "temperature_2m",
    timezone: tokyo.timezone,
    forecast_hours: "24",
  });
  const { time, temperature_2m } = forecast.hourly;
  const rows = time.map((t, i) => `${t},${temperature_2m[i]}`);
  const lines = ["time,temperature_c", ...rows];
  writeFileSync("forecast.csv", `${lines.join("\n")}\n`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
