// Builds the proxy and sandbox images from inside Shakedown's image, through
// the mounted socket, as a first run would. CI only (ADR 0076).
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// pnpm puts each package's dependencies next to it: core's runner sits beside core.
const core = realpathSync("/opt/shakedown/node_modules/@shakedownhq/core");
const runner = await import(pathToFileURL(join(core, "..", "runner", "dist", "index.js")).href);
for (const spec of [runner.PROXY_IMAGE, runner.SANDBOX_IMAGE]) {
  const { ref, built } = await runner.ensureImage(spec);
  console.log(`${built ? "built" : "found"} ${ref}`);
}
