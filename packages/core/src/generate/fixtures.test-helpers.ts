import type { PageMap } from "@shakedown-dev/schemas";
import type { WireTask } from "./wire.js";

// Shared by the generator's tests: a two-page docs site and a task that
// passes validation. Tests copy and break it.

export const MAP: PageMap = {
  schemaVersion: 1,
  startUrl: "https://open-meteo.test/en/docs",
  readAt: "2026-12-04T10:00:00.000Z",
  discovery: "links",
  truncated: false,
  skipped: [],
  pages: [
    {
      url: "https://open-meteo.test/en/docs",
      title: "Weather Forecast API",
      format: "html",
      markdown:
        "# Weather Forecast API\n\n## Current weather\n\nCall `https://api.open-meteo.test/v1/forecast?latitude=52.52&longitude=13.41&current=temperature_2m`.",
      hash: "a".repeat(64),
    },
    {
      url: "https://open-meteo.test/en/docs/air-quality-api",
      title: "Air Quality API",
      format: "html",
      markdown:
        "# Air Quality API\n\n## Hourly variables\n\nUse `https://air-quality-api.open-meteo.test/v1/air-quality` with `hourly=pm2_5`.",
      hash: "b".repeat(64),
    },
  ],
};

export function goodTask(): WireTask {
  return {
    id: "current-temperature",
    title: "Print the current temperature in Berlin",
    prompt: "Write `index.js` that prints the current temperature in Berlin as `Berlin: 3.2 °C`.",
    difficulty: "easy",
    hosts: ["api.open-meteo.test"],
    tags: ["Weather", "forecast api"],
    pages: ["P1"],
    whyDocsNeeded: "The current conditions use the `current=` parameter, not the forecast arrays.",
    secretsUsed: [],
    checks: [
      {
        id: "prints-temperature",
        description: "It prints the temperature.",
        type: "commandOutputMatches",
        path: null,
        pattern: "^Berlin: -?\\d+(\\.\\d+)? °C$",
        regex: null,
        command: "node index.js",
        stream: null,
        timeoutSec: 30,
        host: null,
        method: null,
        pathPattern: null,
        status: null,
      },
      {
        id: "asked-current",
        description: "It asked for current conditions.",
        type: "httpRequestMade",
        path: null,
        pattern: null,
        regex: null,
        command: null,
        stream: null,
        timeoutSec: null,
        host: "api.open-meteo.test",
        method: "get",
        pathPattern: "^/v1/forecast\\?(?=.*current=)",
        status: 200,
      },
    ],
    solution: {
      files: [{ path: "index.js", content: "console.log('Berlin: 1 °C')" }],
      commands: ["node index.js"],
    },
  };
}
