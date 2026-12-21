import { expect } from "@playwright/test";
import { test } from "./page-errors.js";

test.use({ baseURL: "http://127.0.0.1:4812" });

for (const width of [375, 1280]) {
  test(`the recorded demo switches the prop and badge locally at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const origins = new Set<string>();
    page.on("request", (r) => origins.add(new URL(r.url()).origin));
    await page.goto("/");
    await expect(page.locator("#prop")).toHaveText("variant");
    await expect(page.locator("#attr")).toHaveText('data-tone="neutral"');
    const apply = page.getByRole("button", { name: "Apply fix" });
    await apply.click();
    await expect(apply).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#prop")).toHaveText("tone");
    await expect(page.locator("#attr")).toHaveText('data-tone="danger"');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.getByRole("button", { name: "Original docs" }).click();
    await expect(page.locator("#prop")).toHaveText("variant");
    expect([...origins]).toEqual(["http://127.0.0.1:4812"]);
  });
}
