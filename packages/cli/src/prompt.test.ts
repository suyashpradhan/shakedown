import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { openTerminalPrompt } from "./prompt.js";

describe("openTerminalPrompt", () => {
  it("answers each question with the next line, even when they all arrive at once", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const prompt = openTerminalPrompt(input, output);
    // Everything is piped in before the first question, as `printf … | shakedown label` does.
    input.end("m\n\nn\nlooks fine\n");
    const answers = [];
    for (let i = 0; i < 5; i++) answers.push(await prompt.ask(`q${i}? `));
    expect(answers).toEqual(["m", "", "n", "looks fine", undefined]);
    prompt.close();
  });

  it("waits for a line typed later, and ends when input ends", async () => {
    const input = new PassThrough();
    const prompt = openTerminalPrompt(input, new PassThrough());
    const first = prompt.ask("first? ");
    input.write("yes\n");
    expect(await first).toBe("yes");
    const second = prompt.ask("second? ");
    input.end();
    expect(await second).toBeUndefined();
    expect(await prompt.ask("third? ")).toBeUndefined();
  });
});
