// Reference solution: proves the task can be passed and its checks are right.
const url = new URL("https://api.open-meteo.com/v1/forecast");
url.search = new URLSearchParams({
  latitude: "52.52",
  longitude: "13.41",
  current: "temperature_2m",
}).toString();

async function main() {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Open-Meteo returned ${response.status}`);
  const data = await response.json();
  console.log(`Berlin: ${data.current.temperature_2m} °C`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
