#!/usr/bin/env node
// Records the README's demo GIF (ADR 0067): a short tour of a real check's
// redacted share page, driven in Chromium by Playwright, turned into a GIF by
// ffmpeg. It only records share pages, so what ends up public has been through
// the redactor (ADR 0057) and shows no local paths or command hints.
//
//   pnpm build
//   shakedown share <checkId> --dry-run            # writes the redacted bundle
//   node scripts/record-demo.mjs <bundle.json> [--out docs/assets/demo.gif]
//
// The tour expects a check with a finding that has a fix and a measured lift.
// Needs ffmpeg on the PATH and Playwright's Chromium (`pnpm exec playwright
// install chromium`).

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "packages", "cli", "dist", "bin.js");
const PORT = 4813;
const SIZE = { width: 1200, height: 760 };
/** GIF frame rate and width: smooth enough to follow, small enough for a README. */
const FPS = 10;
const GIF_WIDTH = 960;

function fail(message) {
  console.error(`record-demo: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const out = resolve(
  outIndex === -1 ? join(ROOT, "docs", "assets", "demo.gif") : (args[outIndex + 1] ?? ""),
);
const bundle = args.find(
  (arg, i) => !arg.startsWith("--") && (outIndex === -1 || i !== outIndex + 1),
);
if (bundle === undefined) {
  fail(
    "give the share bundle to record: node scripts/record-demo.mjs <bundle.json> (write one with `shakedown share --dry-run`)",
  );
}
if (!existsSync(bundle)) fail(`no such file: ${bundle}`);
if (!existsSync(BIN)) fail("build first: pnpm build");
if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status !== 0) {
  fail("ffmpeg isn't on the PATH (brew install ffmpeg, or your package manager)");
}

/** `shakedown view --share`, resolved once it prints its address. */
function startView() {
  const child = spawn(
    process.execPath,
    [BIN, "view", "--share", resolve(bundle), "--no-open", "--port", String(PORT)],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  return new Promise((resolveStart, rejectStart) => {
    let output = "";
    const onData = (chunk) => {
      output += chunk;
      if (output.includes(`http://127.0.0.1:${PORT}/`)) resolveStart(child);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => rejectStart(new Error(`view exited with ${code}:\n${output}`)));
    setTimeout(
      () => rejectStart(new Error(`view didn't start in 15 s:\n${output}`)),
      15_000,
    ).unref();
  });
}

// A visible pointer: Playwright's clicks don't draw one, and without it the
// pages seem to change by themselves. Set through the DOM, which the page's
// CSP allows (it forbids inline style attributes in markup, not CSSOM).
function installPointer() {
  const make = () => {
    if (document.getElementById("demo-pointer")) return;
    const dot = document.createElement("div");
    dot.id = "demo-pointer";
    Object.assign(dot.style, {
      position: "fixed",
      left: "0px",
      top: "0px",
      width: "18px",
      height: "18px",
      marginLeft: "-9px",
      marginTop: "-9px",
      borderRadius: "50%",
      background: "rgba(255,255,255,0.85)",
      boxShadow: "0 0 0 2px rgba(0,0,0,0.6)",
      pointerEvents: "none",
      zIndex: "2147483647",
      transition: "left 0.5s ease, top 0.5s ease, transform 0.15s ease",
    });
    document.body.append(dot);
    const last = sessionStorage.getItem("demo-pointer");
    if (last) {
      const [x, y] = last.split(",");
      dot.style.left = `${x}px`;
      dot.style.top = `${y}px`;
    }
  };
  if (document.body) make();
  else document.addEventListener("DOMContentLoaded", make);
}

async function moveTo(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`not visible: ${locator}`);
  const x = Math.round(box.x + Math.min(box.width / 2, 120));
  const y = Math.round(box.y + box.height / 2);
  await page.evaluate(
    ([px, py]) => {
      const dot = document.getElementById("demo-pointer");
      if (dot) {
        dot.style.left = `${px}px`;
        dot.style.top = `${py}px`;
      }
      sessionStorage.setItem("demo-pointer", `${px},${py}`);
    },
    [x, y],
  );
  await page.waitForTimeout(650);
  return { x, y };
}

async function click(page, locator) {
  const { x, y } = await moveTo(page, locator);
  await page.evaluate(() => {
    const dot = document.getElementById("demo-pointer");
    if (dot) dot.style.transform = "scale(0.7)";
  });
  await page.waitForTimeout(150);
  await page.mouse.click(x, y);
}

async function scrollBy(page, pixels) {
  await page.evaluate((dy) => window.scrollBy({ top: dy, behavior: "smooth" }), pixels);
  await page.waitForTimeout(900);
}

const videoDir = mkdtempSync(join(tmpdir(), "shakedown-demo-"));
const view = await startView().catch((error) => fail(error.message));
const browser = await chromium.launch();
let startedAt = 0;
try {
  const context = await browser.newContext({
    viewport: SIZE,
    colorScheme: "dark",
    recordVideo: { dir: videoDir, size: SIZE },
  });
  const recordingFrom = Date.now();
  await context.addInitScript(installPointer);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);

  // 1. The Overview: the score, what it found, the best measured fix.
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.getByRole("heading", { name: "Shakedown Score" }).waitFor();
  if (!(await page.getByText("Shared report").isVisible())) fail("not a share page");
  startedAt = (Date.now() - recordingFrom) / 1000;
  await page.waitForTimeout(3000);

  // 2. The finding that has a measured fix. Its id is the experiment's finding.
  const measured = page.locator("a[href*='/findings#']").filter({ hasText: "wrong host" }).first();
  await click(page, measured);
  await page.waitForURL(/\/findings#/);
  await page.waitForTimeout(2500);

  // 3. A run step that shows the mistake.
  const findingId = decodeURIComponent(new URL(page.url()).hash.slice(1));
  const finding = page.locator(`[id="${findingId}"]`);
  const step = finding
    .locator("a[href*='/runs/']")
    .filter({ hasText: /^S\d+$/ })
    .nth(2);
  await click(page, step);
  await page.waitForURL(/\/runs\//);
  await page.waitForTimeout(3500);

  // 4. Back to the finding, then its fix.
  await page.goBack();
  await page.waitForURL(/\/findings#/);
  await page.waitForTimeout(800);
  await click(page, finding.locator("a[href*='/fixes#']").first());
  await page.waitForURL(/\/fixes#/);
  await page.waitForTimeout(1500);
  await scrollBy(page, 260);
  await page.waitForTimeout(1800);

  // 5. The experiment: the lift, measured by running the agents again.
  await click(page, page.getByRole("link", { name: "Experiments", exact: true }));
  await page.waitForURL(/\/experiments/);
  await page.waitForTimeout(4000);

  await context.close();
} finally {
  await browser.close();
  view.kill();
}

const video = readdirSync(videoDir).find((name) => name.endsWith(".webm"));
if (video === undefined) fail("Playwright wrote no video");
mkdirSync(dirname(out), { recursive: true });
const filters = `fps=${FPS},scale=${GIF_WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`;
const ffmpeg = spawnSync(
  "ffmpeg",
  [
    "-y",
    "-loglevel",
    "error",
    "-ss",
    startedAt.toFixed(2),
    "-i",
    join(videoDir, video),
    "-filter_complex",
    filters,
    "-loop",
    "0",
    out,
  ],
  { stdio: "inherit" },
);
rmSync(videoDir, { recursive: true, force: true });
if (ffmpeg.status !== 0) fail("ffmpeg failed");
console.log(`Wrote ${out} (${(statSync(out).size / 1024 / 1024).toFixed(1)} MB)`);
