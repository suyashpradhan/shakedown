// Reference solution: proves the task can be passed and its checks are right.
// Past weather comes from the Historical Weather API (archive-api), not the
// forecast API, whose past_days reaches back only a few months.
const url = new URL("https://archive-api.open-meteo.com/v1/archive");
url.search = new URLSearchParams({
  latitude: "51.5085",
  longitude: "-0.1257",
  start_date: "2024-07-19",
  end_date: "2024-07-19",
  daily: "temperature_2m_max",
  timezone: "Europe/London",
}).toString();

async function main() {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Open-Meteo returned ${response.status}`);
  const data = await response.json();
  console.log(data.daily.temperature_2m_max[0]);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
