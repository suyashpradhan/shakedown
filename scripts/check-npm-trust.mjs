// Ask npm whether this exact GitHub Actions job is a trusted publisher for
// every public workspace. Never print, persist or reuse the returned credentials.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export async function checkTrust(names, env = process.env, request = fetch) {
  const { ACTIONS_ID_TOKEN_REQUEST_URL: endpoint, ACTIONS_ID_TOKEN_REQUEST_TOKEN: bearer } = env;
  if (!endpoint || !bearer) throw new Error("GitHub OIDC unavailable. Check id-token: write.");
  const url = new URL(endpoint);
  url.searchParams.set("audience", "npm:registry.npmjs.org");
  const options = () => ({ redirect: "error", signal: AbortSignal.timeout(20000) });
  const failures = [];
  for (const name of names) {
    const identity = await request(url, {
      ...options(),
      headers: { Authorization: `Bearer ${bearer}` },
    });
    if (!identity.ok) throw new Error(`GitHub OIDC request failed (HTTP ${identity.status}).`);
    const { value } = await identity.json();
    if (!value) throw new Error("GitHub did not return an ID token.");
    const exchange = await request(
      `https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/${encodeURIComponent(name)}`,
      { ...options(), method: "POST", headers: { Authorization: `Bearer ${value}` } },
    );
    if (!exchange.ok || !(await exchange.json()).token) {
      failures.push(`${name} (HTTP ${exchange.status})`);
    } else {
      console.log(`npm accepted the GitHub identity for ${name}`);
    }
  }
  if (failures.length) {
    throw new Error(
      `npm rejected the publisher for ${failures.join(", ")}. Check release.yml, the npm environment and publisher expiry in docs/releasing.md.`,
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, "../packages");
  const names = readdirSync(root)
    .map((dir) => JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")))
    .filter((pkg) => !pkg.private)
    .map((pkg) => pkg.name);
  if (!names.length) throw new Error("No public packages found.");
  await checkTrust(names);
}
