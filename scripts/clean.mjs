// Deletes every package's build output: each dist/ folder and tsc's build
// info. `tsc -b --clean` only deletes what today's sources would build, so a
// file whose source was deleted or renamed stayed in dist/ and was published.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const packages = join(import.meta.dirname, "..", "packages");
for (const name of readdirSync(packages)) {
  rmSync(join(packages, name, "dist"), { recursive: true, force: true });
  rmSync(join(packages, name, "tsconfig.tsbuildinfo"), { force: true });
}
