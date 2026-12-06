import { describe, expect, it } from "vitest";
import { fragmentId } from "./router.js";

describe("fragmentId", () => {
  it("decodes the fragment a link carries", () => {
    expect(fragmentId("S5")).toBe("S5");
    expect(fragmentId("caf%C3%A9")).toBe("café");
  });

  it("takes a fragment that isn't valid encoding as written, rather than throwing", () => {
    expect(fragmentId("50%")).toBe("50%");
    expect(fragmentId("%E0%A4%A")).toBe("%E0%A4%A");
  });
});
