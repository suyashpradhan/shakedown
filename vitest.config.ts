import { defineConfig } from "vitest/config";

// One Vitest project per package, so output is grouped by package and a single
// package can be run with `pnpm test --project core`.
//
// `include` is explicit because Vitest 5 only excludes node_modules and .git by
// default: without it, the compiled copies in dist/ would run a second time.
const packages = ["schemas", "runner", "core", "cli"];

export default defineConfig({
  test: {
    projects: packages.map((name) => ({
      test: {
        name,
        include: [`packages/${name}/src/**/*.test.ts`],
      },
    })),
  },
});
