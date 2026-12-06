import { test as base, expect } from "@playwright/test";

// Shared by the smoke tests (ADR 0055).

/**
 * Every test: the real clipboard is never touched (what the page writes is
 * recorded instead), and any error in the page or its console, CSP violations
 * included, fails the test.
 */
export const test = base.extend<{ pageErrors: string[] }>({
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
