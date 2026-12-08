// Reference solution: lists the design team's emails.
const response = await fetch("http://localhost:4010/v1/members?team=design", {
  headers: { "x-api-key": process.env.TEAM_API_KEY },
});
if (!response.ok)
  throw new Error(`the directory answered ${response.status}: ${await response.text()}`);
const { members } = await response.json();
console.log(
  members
    .map((m) => m.email)
    .sort()
    .join("\n"),
);
