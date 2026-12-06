import { existsSync, readdirSync } from "node:fs";
import { defineConfig } from "vitest/config";

// One Vitest project per package that has source code, so output is grouped by
// package and a single package can be run with `pnpm test --project core`.
// Discovered from the folder rather than listed by hand, so a new package's
// tests can't silently be left out.
//
// `include` is explicit because Vitest 5 only excludes node_modules and .git by
// default: without it, the compiled copies in dist/ would run a second time.
const packages = readdirSync("packages").filter((name) => existsSync(`packages/${name}/src`));

export default defineConfig({
  test: {
    projects: packages.map((name) => ({
      test: {
        name,
        include: [`packages/${name}/src/**/*.test.{ts,tsx}`],
      },
    })),
  },
});
