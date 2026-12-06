import { test as base, expect, type Page } from "@playwright/test";
import { CHECK_ID, LATER_ID } from "../src/testing/fixtures.js";

// The smoke test (ADR 0055): what only a browser shows. The pages' content is
// tested by rendering to HTML (src/pages/pages.test.tsx); this checks that
// the real server serves them, and that the parts that need a browser work.

const CHECK = `/checks/${CHECK_ID}`;

/**
 * Every test: the real clipboard is never touched (what the page writes is
 * recorded instead), and any error in the page or its console, CSP violations
 * included, fails the test.
 */
const test = base.extend<{ pageErrors: string[] }>({
  pageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(m.text());
      });
      await page.addInitScript(() => {
        const copied: string[] = [];
        Object.defineProperty(window, "__copied", { value: copied });
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: async (text: string) => void copied.push(text) },
        });
      });
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

/** Presses a key on the page itself, as if nothing had focus. */
async function press(page: Page, key: string) {
  await page.keyboard.press(key);
}

test("opens on the newest check, and a deep link loads its page", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(`/checks/${LATER_ID}`);
  await expect(page.getByText("90 / 100")).toBeVisible();

  await page.goto(`${CHECK}/findings`);
  await expect(page.getByRole("heading", { name: /served from its own host/ })).toBeVisible();
});

test("a link to a step on another page lands on it, and Back returns", async ({ page }) => {
  await page.goto(`${CHECK}/findings`);
  await page.getByRole("link", { name: "run-6 at S5" }).click();
  await expect(page).toHaveURL(`${CHECK}/runs/run-6#S5`);
  const step = page.locator("#S5");
  await expect(step).toBeInViewport();
  expect(await step.evaluate((el) => el.matches(":target"))).toBe(true);

  await page.goBack();
  await expect(page).toHaveURL(`${CHECK}/findings`);
});

test("copies a fix as a patch and as a GitHub issue", async ({ page }) => {
  await page.goto(`${CHECK}/fixes`);
  await page.getByRole("button", { name: "Copy patch" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  await page.getByRole("button", { name: "Copy as GitHub issue" }).click();

  const copied = await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);
  expect(copied).toHaveLength(2);
  expect(copied[0]).toContain("+Air quality is served from `air-quality-api.open-meteo.com`.");
  expect(copied[1]?.split("\n")[0]).toBe("Say that air quality has its own host.");
});

test("moves through a page with the keys", async ({ page }) => {
  await page.goto(`${CHECK}/tasks`);
  const cards = page.locator("article[data-nav]");
  await expect(cards).toHaveCount(2);

  await press(page, "j");
  await expect(cards.nth(0)).toBeFocused();
  await press(page, "j");
  await expect(cards.nth(1)).toBeFocused();
  await press(page, "k");
  await expect(cards.nth(0)).toBeFocused();

  // `/` focuses the filter; what's typed there is a query, not a shortcut.
  await press(page, "/");
  const filter = page.getByRole("searchbox", { name: "Filter tasks" });
  await expect(filter).toBeFocused();
  await page.keyboard.type("mjs berlin"); // "j" here is text, not "next"
  await expect(cards).toHaveCount(1);
  await expect(page.getByText("1 of 2 tasks")).toBeVisible();
  await press(page, "Escape");
  await expect(filter).toHaveValue("");
  await expect(filter).not.toBeFocused(); // the keys work again
  await expect(cards).toHaveCount(2);

  // Enter opens the selected task's first run.
  await press(page, "j");
  await press(page, "Enter");
  await expect(page).toHaveURL(/\/runs\/run-\d+$/);
});

test("? shows the shortcuts, and the digits switch tabs", async ({ page }) => {
  await page.goto(CHECK);
  await expect(page.getByText("54 / 100")).toBeVisible();

  await press(page, "?");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toBeFocused();
  await press(page, "3"); // ignored while the shortcuts are open
  await expect(page).toHaveURL(CHECK);
  await press(page, "Escape");
  await expect(dialog).toBeHidden();

  for (const [key, path] of [
    ["2", "/tasks"],
    ["3", "/findings"],
    ["4", "/fixes"],
    ["5", "/experiments"],
    ["1", ""],
  ] as const) {
    await press(page, key);
    await expect(page).toHaveURL(`${CHECK}${path}`);
  }
});

test("Compare opens on the newest check and the one of the same site before it", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Compare" }).click();
  await expect(page).toHaveURL(`/compare?a=${CHECK_ID}&b=${LATER_ID}`);
  await expect(page.getByRole("row", { name: /Shakedown Score 54 90 \+36 pts/ })).toBeVisible();

  await page.getByRole("link", { name: "Swap" }).click();
  await expect(page).toHaveURL(`/compare?a=${LATER_ID}&b=${CHECK_ID}`);
  await expect(page.getByRole("row", { name: /Shakedown Score 90 54 −36 pts/ })).toBeVisible();
});
