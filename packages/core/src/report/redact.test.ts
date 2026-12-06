import { describe, expect, it } from "vitest";
import { Secret } from "../secrets.js";
import { createRedactor } from "./redact.js";

// Token-shaped test values are built from parts, so no string in this file
// looks like a real key to a secret scanner. None of them is real.
const fake = (...parts: string[]) => parts.join("");
const KEY = "fake_openrouter_key_for_tests_0123456789";
const STRIPE = "fake_stripe_key_value_abcdef";
const PLACEHOLDER = fake("sk-or-v1-", "shakedownPlaceholder", "0123456789abcdef01234567");

const redactor = () =>
  createRedactor({
    secrets: [new Secret("OPENROUTER_API_KEY", KEY), new Secret("STRIPE_SECRET_KEY", STRIPE)],
    homeDir: "/Users/sam",
    projectDir: "/Users/sam/work/shop",
  });

describe("createRedactor: known secrets", () => {
  it("replaces a known value wherever it appears, with the key's name", () => {
    const r = redactor();
    expect(r.text(`key=${KEY}; again ${KEY}`)).toBe(
      "key=[secret OPENROUTER_API_KEY]; again [secret OPENROUTER_API_KEY]",
    );
    expect(r.counts().secret).toBe(2);
  });

  it("catches a known value URL-encoded or in base64, as a Basic header carries it", () => {
    const r = createRedactor({ secrets: [new Secret("TOKEN", "a/b+c=d&e")] });
    expect(r.text("?token=a%2Fb%2Bc%3Dd%26e")).toBe("?token=[secret TOKEN]");
    const b64 = Buffer.from("a/b+c=d&e").toString("base64");
    expect(r.text(`x ${b64} y`)).toBe("x [secret TOKEN] y");
  });

  it("replaces a value that contains another key's value whole, not just the shorter part", () => {
    const r = createRedactor({
      secrets: [new Secret("SHORT", "abc_12345"), new Secret("LONG", "abc_12345_tail_part")],
    });
    // Shorter first would leave "_tail_part" of the longer key behind.
    expect(r.text("x abc_12345_tail_part y abc_12345")).toBe("x [secret LONG] y [secret SHORT]");
  });

  it("ignores an empty value instead of matching everywhere", () => {
    const r = createRedactor({ secrets: [new Secret("EMPTY", "")] });
    expect(r.text("nothing to hide")).toBe("nothing to hide");
  });

  it("reports a known value that is still there, and nothing when clean", () => {
    const r = redactor();
    expect(r.leaks({ a: [{ b: `x${STRIPE}y` }] })).toEqual(["STRIPE_SECRET_KEY"]);
    expect(r.leaks({ [`k ${KEY}`]: 1 })).toEqual(["OPENROUTER_API_KEY"]);
    expect(r.leaks(r.value({ a: KEY, [STRIPE]: "v" }))).toEqual([]);
    // A value with characters JSON escapes is still found.
    const quoted = createRedactor({ secrets: [new Secret("Q", 'ab"cd\\ef')] });
    expect(quoted.leaks({ s: 'ab"cd\\ef' })).toEqual(["Q"]);
  });
});

describe("createRedactor: token shapes", () => {
  it.each([
    ["Stripe", fake("sk_", "live_", "a1B2c3D4e5F6g7H8")],
    ["Stripe test", fake("rk_", "test_", "a1B2c3D4e5F6g7H8")],
    ["webhook secret", fake("whsec_", "a1B2c3D4e5F6g7H8i9J0")],
    ["OpenRouter", fake("sk-or-v1-", "0123456789abcdef0123456789abcdef")],
    ["Anthropic", fake("sk-ant-", "api03-", "aBcDeFgHiJkLmNoPqRsTuV")],
    ["OpenAI", fake("sk-proj-", "aBcDeFgHiJkLmNoPqRsTuV")],
    ["GitHub", fake("ghp_", "aBcDeFgHiJkLmNoPqRsTuVwXyZ012345")],
    ["GitHub PAT", fake("github_pat_", "11ABCDEFG0123456789_", "abcdefghijklmnopqrstuvwxyz")],
    ["AWS", fake("AKIA", "IOSFODNN7EXAMPLE")],
    ["Google", fake("AIza", "SyA-0123456789abcdefghijklmnopqrstu")],
    ["Slack", fake("xoxb-", "0123456789-abcdef")],
    [
      "JWT",
      fake(
        "eyJ",
        "hbGciOiJIUzI1NiJ9",
        ".eyJ",
        "zdWIiOiIxMjM0NTY3ODkwIn0",
        ".",
        "dozjgNryP4J3jVmNHl0w5N",
      ),
    ],
  ])("replaces a %s token it doesn't know", (_kind, token) => {
    const r = createRedactor({ secrets: [] });
    expect(r.text(`token: ${token} end`)).toBe("token: [redacted token] end");
    expect(r.counts().token).toBe(1);
  });

  it("replaces a private key block whole", () => {
    const block = fake(
      "-----BEGIN ",
      "RSA PRIVATE KEY-----\nMIIabc\ndef\n-----END ",
      "RSA PRIVATE KEY-----",
    );
    expect(createRedactor({ secrets: [] }).text(`a\n${block}\nb`)).toBe("a\n[redacted token]\nb");
  });

  it("keeps the scheme of a Bearer or Basic credential and drops the credential", () => {
    const r = createRedactor({ secrets: [] });
    expect(r.text("curl -H 'Authorization: Bearer abc.def.ghi123'")).toBe(
      "curl -H 'Authorization: Bearer [redacted token]'",
    );
    expect(r.text("Basic dXNlcjpwYXNzd29yZA==")).toBe("Basic [redacted token]");
  });

  it("leaves the sandbox's placeholders and a docs example's stand-ins alone", () => {
    const r = createRedactor({ secrets: [] });
    expect(r.text(`Bearer ${PLACEHOLDER}`)).toBe(`Bearer ${PLACEHOLDER}`);
    expect(r.text("Authorization: Bearer YOUR_API_KEY")).toBe("Authorization: Bearer YOUR_API_KEY");
    expect(r.text("Bearer <ACCESS_TOKEN>")).toBe("Bearer <ACCESS_TOKEN>");
    expect(r.counts().token).toBe(0);
  });

  it("doesn't touch ordinary text that only looks a little like a key", () => {
    const r = createRedactor({ secrets: [] });
    const text = "sk-learn is a library; use task-runner and AKIA in prose; skip_test_cases";
    expect(r.text(text)).toBe(text);
  });
});

describe("createRedactor: headers", () => {
  it("replaces the value of a sensitive header, without regard to case", () => {
    const r = redactor();
    const headers = r.value({
      Authorization: "Token abc123",
      cookie: "session=s3cr3t",
      "Set-Cookie": "id=1; HttpOnly",
      "X-Api-Key": "abcd",
      accept: "application/json",
    });
    expect(headers).toEqual({
      Authorization: "[redacted]",
      cookie: "[redacted]",
      "Set-Cookie": "[redacted]",
      "X-Api-Key": "[redacted]",
      accept: "application/json",
    });
    expect(r.counts().header).toBe(4);
  });

  it("keeps an authorization header that only carries a placeholder", () => {
    const r = redactor();
    expect(r.value({ authorization: `Bearer ${PLACEHOLDER}` })).toEqual({
      authorization: `Bearer ${PLACEHOLDER}`,
    });
    // A placeholder next to something else is not just a placeholder.
    expect(r.value({ authorization: `Bearer ${PLACEHOLDER} extra` })).toEqual({
      authorization: "[redacted]",
    });
  });
});

describe("createRedactor: emails and paths", () => {
  it("replaces every email address", () => {
    const r = createRedactor({ secrets: [] });
    expect(r.text("Write to post@entur.org or a.b+c@mail.example.co.uk.")).toBe(
      "Write to [email] or [email].",
    );
    expect(r.counts().email).toBe(2);
  });

  it("leaves package versions and scoped names alone", () => {
    const r = createRedactor({ secrets: [] });
    const text = "npm i react@19.3.1 @tanstack/react-query pkg@latest";
    expect(r.text(text)).toBe(text);
  });

  it("rewrites the project folder to . and the rest of home to ~", () => {
    const r = redactor();
    expect(r.text("/Users/sam/work/shop/.shakedown/runs/run-6/meta.json")).toBe(
      "./.shakedown/runs/run-6/meta.json",
    );
    expect(r.text("cache in /Users/sam/.cache/x and /Users/sam")).toBe("cache in ~/.cache/x and ~");
    expect(r.counts().path).toBe(3);
  });

  it("only rewrites whole folder names", () => {
    const r = redactor();
    expect(r.text("/Users/samuel/x and /Users/sam/work/shopping")).toBe(
      "/Users/samuel/x and ~/work/shopping",
    );
  });

  it("handles Windows folders and a trailing slash", () => {
    const r = createRedactor({ secrets: [], homeDir: "C:\\Users\\Sam\\" });
    expect(r.text("C:\\Users\\Sam\\proj\\x.ts")).toBe("~\\proj\\x.ts");
  });
});

describe("createRedactor: value", () => {
  it("redacts every string in a nested value and keeps its shape and other types", () => {
    const r = redactor();
    const input = {
      n: 3,
      ok: true,
      none: null,
      list: [`${KEY}`, { mail: "a@b.io" }],
      "/Users/sam/notes": "x",
    };
    expect(r.value(input)).toEqual({
      n: 3,
      ok: true,
      none: null,
      list: ["[secret OPENROUTER_API_KEY]", { mail: "[email]" }],
      "~/notes": "x",
    });
    // The input is left as it was.
    expect(input.list[0]).toBe(KEY);
  });
});
