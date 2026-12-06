import { expect } from "@playwright/test";
import { CHECK_ID, MISSING_RUN } from "../src/testing/fixtures.js";
import { test } from "./page-errors.js";

// A share page in a real browser (ADR 0059): `shakedown view --share` serves
// the bundle and an index.html that names it, as the share service will.
// Pages under a share's own folder (`/s/<id>/…`) are covered by rendering
// tests; here the bundle is at the root.

test.use({ baseURL: "http://127.0.0.1:4811" });

const CHECK = `/checks/${CHECK_ID}`;

test("opens on the shared check, says what it is, and has no picker or Compare", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page).toHaveURL(CHECK);
  await expect(page.getByText("54 / 100")).toBeVisible();
  await expect(page.getByText("Shared report", { exact: true })).toBeVisible();
  await expect(page.getByText(/Keys, tokens, emails and local paths were redacted/)).toBeVisible();
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Compare" })).toHaveCount(0);
});

test("loads the bundle once, and every page and run from it", async ({ page }) => {
  const fetched: string[] = [];
  page.on("request", (r) => {
    if (r.resourceType() === "fetch") fetched.push(new URL(r.url()).pathname);
  });
  await page.goto(`${CHECK}/findings`);
  await page.getByRole("link", { name: "run-6 at S5" }).click();
  await expect(page).toHaveURL(`${CHECK}/runs/run-6#S5`);
  await expect(page.locator("#S5")).toBeInViewport();
  await page.getByRole("link", { name: "Tasks" }).click();
  await expect(page.locator("article[data-nav]")).toHaveCount(2);
  expect(fetched).toEqual(["/bundle.json"]);
});

test("a deep link to a run reloads, and a run left out says why", async ({ page }) => {
  await page.goto(`${CHECK}/runs/run-6`);
  await expect(page.getByRole("heading", { name: "Show today's air quality index" })).toBeVisible();
  await page.goto(`${CHECK}/runs/${MISSING_RUN}`);
  await expect(page.getByText("this run wasn't included in the shared report")).toBeVisible();
});
