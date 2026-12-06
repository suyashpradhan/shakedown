import { describe, expect, it } from "vitest";
import { type KeyPress, keyAction, matchesFilter, TABS } from "./keys.js";

const press = (key: string, more: Partial<KeyPress> = {}): KeyPress => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  targetTag: "BODY",
  targetEditable: false,
  ...more,
});

describe("keyAction", () => {
  it("maps each shortcut", () => {
    expect(keyAction(press("j"))).toEqual({ kind: "next" });
    expect(keyAction(press("k"))).toEqual({ kind: "previous" });
    expect(keyAction(press("Enter", { targetTag: "ARTICLE" }))).toEqual({ kind: "open" });
    expect(keyAction(press("/"))).toEqual({ kind: "filter" });
    expect(keyAction(press("?"))).toEqual({ kind: "help" });
    expect(keyAction(press("Escape"))).toEqual({ kind: "close" });
    expect(keyAction(press("1"))).toEqual({ kind: "tab", index: 0 });
    expect(keyAction(press("5"))).toEqual({ kind: "tab", index: 4 });
    expect(TABS[2]?.label).toBe("Findings");
  });

  it("leaves other keys to the browser", () => {
    for (const key of ["6", "0", "x", "J", "ArrowDown", " "])
      expect(keyAction(press(key))).toBeNull();
  });

  it("never takes a key typed into a field", () => {
    for (const targetTag of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(keyAction(press("j", { targetTag }))).toBeNull();
      expect(keyAction(press("/", { targetTag }))).toBeNull();
    }
    expect(keyAction(press("k", { targetTag: "DIV", targetEditable: true }))).toBeNull();
  });

  it("never takes the browser's own shortcuts", () => {
    expect(keyAction(press("k", { metaKey: true }))).toBeNull();
    expect(keyAction(press("1", { ctrlKey: true }))).toBeNull();
    expect(keyAction(press("j", { altKey: true }))).toBeNull();
  });

  it("leaves Enter on a link or button alone: it already follows or presses it", () => {
    expect(keyAction(press("Enter", { targetTag: "A" }))).toBeNull();
    expect(keyAction(press("Enter", { targetTag: "BUTTON" }))).toBeNull();
  });
});

describe("matchesFilter", () => {
  it("needs every word, in any order and case", () => {
    expect(matchesFilter("", "anything")).toBe(true);
    expect(matchesFilter("  ", "anything")).toBe(true);
    expect(matchesFilter("AIR berlin", "Show today's air quality", "for Berlin")).toBe(true);
    expect(matchesFilter("air paris", "Show today's air quality", "for Berlin")).toBe(false);
    expect(matchesFilter("x", undefined, "")).toBe(false);
  });
});
