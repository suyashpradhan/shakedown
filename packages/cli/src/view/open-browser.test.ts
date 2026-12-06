import { describe, expect, it } from "vitest";
import { opener } from "./open-browser.js";

describe("opener", () => {
  const url = "http://127.0.0.1:4800/?a=1&b=2";

  it("uses the platform's own opener", () => {
    expect(opener(url, "darwin")).toEqual({ command: "open", args: [url], verbatim: false });
    expect(opener(url, "linux")).toEqual({ command: "xdg-open", args: [url], verbatim: false });
  });

  it("on Windows, sends cmd the line as written, with an empty title and & escaped", () => {
    // Without verbatim, Node would quote the "" title into "\"\"" and start would
    // take the URL as the title.
    expect(opener(url, "win32")).toEqual({
      command: "cmd",
      args: ["/c", "start", '""', "http://127.0.0.1:4800/?a=1^&b=2"],
      verbatim: true,
    });
  });
});
