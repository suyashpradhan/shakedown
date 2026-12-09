// Checks a docs site from code with Shakedown's library (docs/api.md):
// progress as it goes, the report saved as JSON, and an exit code a CI job
// can act on.
//
//   npm install
//   node check-docs.ts https://docs.example.com
//
// It needs Docker running and OPENROUTER_API_KEY, in your shell or in a .env
// file here. Settings, all optional:
//   BUDGET_USD  the most the check may spend, in US dollars (default 2)
//   MIN_SCORE   exit 1 when the Shakedown Score is below this, 0 to 100
//
// Node runs this TypeScript file as it is (22.18 or newer): it strips the
// types, so there's nothing to compile.

import { writeFileSync } from "node:fs";
import { createShakedown, ShakedownError, type ShakedownEvent } from "@shakedownhq/shakedown";

const docsUrl = process.argv[2];
if (docsUrl === undefined) {
  console.error("Usage: node check-docs.ts <docs URL>");
  process.exit(2);
}
const budgetUsd = Number(process.env.BUDGET_USD ?? "2");
const minScore = process.env.MIN_SCORE === undefined ? undefined : Number(process.env.MIN_SCORE);

// Ctrl+C stops the check: runs in flight stop and their containers are removed.
const controller = new AbortController();
process.once("SIGINT", () => controller.abort());

function show(event: ShakedownEvent): void {
  switch (event.type) {
    case "phase":
      console.log(`→ ${event.phase}`);
      break;
    case "docs-read":
      console.log(`  read ${event.pages} docs pages`);
      break;
    case "run-finished":
      if (event.purpose === "check") {
        console.log(
          `  ${event.taskId} on ${event.model}: ${event.status} ($${event.costUsd.toFixed(3)})`,
        );
      }
      break;
    case "warning":
      console.warn(`  ! ${event.message}`);
      break;
    default:
      // New event types can arrive in a minor version: ignore the rest.
      break;
  }
}

try {
  const report = await createShakedown().check({
    target: { docsUrl },
    budgetUsd,
    signal: controller.signal,
    onEvent: show,
  });

  writeFileSync("shakedown-report.json", `${JSON.stringify(report, null, 2)}\n`);
  const score = report.shakedownScore;
  console.log(`\nShakedown Score: ${score ?? "n/a"} · cost $${report.costUsd.toFixed(2)}`);
  for (const finding of report.findings.slice(0, 3)) console.log(`- ${finding.title}`);
  console.log("Saved shakedown-report.json. See every run with: npx @shakedownhq/shakedown view");

  if (minScore !== undefined && (score === null || score < minScore)) {
    console.error(`The score is below ${minScore}.`);
    process.exitCode = 1;
  }
} catch (error) {
  if (error instanceof ShakedownError) {
    console.error(error.code === "ABORTED" ? "Stopped." : `${error.code}: ${error.message}`);
    if (error.hint !== undefined) console.error(`hint: ${error.hint}`);
    process.exitCode = error.code === "ABORTED" ? 130 : 2;
  } else {
    throw error;
  }
}
