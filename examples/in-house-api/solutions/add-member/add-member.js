// Reference solution: adds Grace Hopper to engineering and prints her id.
const response = await fetch("http://localhost:4010/v1/members", {
  method: "POST",
  headers: { "x-api-key": process.env.TEAM_API_KEY, "content-type": "application/json" },
  body: JSON.stringify({ name: "Grace Hopper", email: "grace@example.com", team: "engineering" }),
});
if (!response.ok)
  throw new Error(`the directory answered ${response.status}: ${await response.text()}`);
console.log((await response.json()).id);
