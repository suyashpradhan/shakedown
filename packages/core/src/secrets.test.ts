import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { format, inspect } from "node:util";
import { ShakedownConfigSchema, ShakedownError } from "@shakedownhq/schemas";
import { afterAll, describe, expect, it } from "vitest";
import {
  isPlainAddress,
  knownSecrets,
  MISSING_SECRET_HINT,
  missingSecretHint,
  readEnvFile,
  resolveSecrets,
  Secret,
} from "./secrets.js";

// Obviously fake values in the formats the code checks for.
const FAKE_OPENROUTER = "sk-or-v1-fake-for-tests";
const FAKE_STRIPE_TEST = "sk_test_fakeForTests";
const FAKE_STRIPE_LIVE = "sk_live_fakeForTests";

const config = ShakedownConfigSchema.parse({
  models: [{ provider: "openrouter", id: "anthropic/claude-sonnet-5.5" }],
  secrets: [{ env: "STRIPE_SECRET_KEY", hosts: ["api.stripe.com"] }],
});

function thrown(fn: () => unknown): ShakedownError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ShakedownError) return error;
    throw error;
  }
  throw new Error("expected a ShakedownError");
}

describe("Secret", () => {
  const secret = new Secret("STRIPE_SECRET_KEY", FAKE_STRIPE_TEST);

  it("never shows its value when printed, stringified or logged", () => {
    const renderings = [
      String(secret),
      `${secret}`,
      JSON.stringify({ key: secret }),
      inspect(secret),
      inspect({ nested: { secret } }, { depth: 5 }),
      format("%s %o %j", secret, secret, secret),
      JSON.stringify({ ...secret }),
    ];
    for (const text of renderings) {
      expect(text).not.toContain(FAKE_STRIPE_TEST);
      expect(text).toContain("STRIPE_SECRET_KEY");
    }
  });

  it("prints as a readable placeholder", () => {
    expect(`${secret}`).toBe("[secret STRIPE_SECRET_KEY]");
    expect(JSON.stringify({ key: secret })).toBe('{"key":"[secret STRIPE_SECRET_KEY]"}');
  });

  it("returns the value only when explicitly revealed", () => {
    expect(secret.reveal()).toBe(FAKE_STRIPE_TEST);
  });
});

describe("resolveSecrets", () => {
  it("returns the provider key and each configured secret with its allowed hosts", () => {
    const env = { OPENROUTER_API_KEY: FAKE_OPENROUTER, STRIPE_SECRET_KEY: FAKE_STRIPE_TEST };
    const resolved = resolveSecrets(config, env);
    expect(resolved.map((r) => [r.secret.name, r.hosts])).toEqual([
      ["OPENROUTER_API_KEY", ["openrouter.ai"]],
      ["STRIPE_SECRET_KEY", ["api.stripe.com"]],
    ]);
  });

  it("reports every missing variable at once, not one per attempt", () => {
    const error = thrown(() => resolveSecrets(config, {}));
    expect(error.code).toBe("MISSING_SECRET");
    expect(error.message).toBe("not set: OPENROUTER_API_KEY, STRIPE_SECRET_KEY");
    expect(error.hint).toContain(".env.example");
  });

  it("treats an empty value as missing (the state of a fresh .env)", () => {
    const env = { OPENROUTER_API_KEY: "", STRIPE_SECRET_KEY: FAKE_STRIPE_TEST };
    expect(thrown(() => resolveSecrets(config, env)).message).toBe("not set: OPENROUTER_API_KEY");
  });

  it("prefers the real environment over .env, and falls back to .env", () => {
    const env = { OPENROUTER_API_KEY: "from-shell" };
    const envFile = { OPENROUTER_API_KEY: "from-file", STRIPE_SECRET_KEY: FAKE_STRIPE_TEST };
    const resolved = resolveSecrets(config, env, envFile);
    expect(resolved.map((r) => r.secret.reveal())).toEqual(["from-shell", FAKE_STRIPE_TEST]);
  });

  it.each(["sk_live_", "rk_live_", "pk_live_"])("refuses a live Stripe key (%s…)", (prefix) => {
    const value = `${prefix}fakeForTests`;
    const env = { OPENROUTER_API_KEY: FAKE_OPENROUTER, STRIPE_SECRET_KEY: value };
    const error = thrown(() => resolveSecrets(config, env));
    expect(error.code).toBe("LIVE_KEY_REFUSED");
    expect(error.category).toBe("environment");
    expect(error.hint).toContain("sk_test_");
  });

  it("never puts a secret value in an error message", () => {
    const env = { OPENROUTER_API_KEY: FAKE_OPENROUTER, STRIPE_SECRET_KEY: FAKE_STRIPE_LIVE };
    const error = thrown(() => resolveSecrets(config, env));
    expect(`${error.message} ${error.hint}`).not.toContain(FAKE_STRIPE_LIVE);
    expect(error.message).toContain("STRIPE_SECRET_KEY");
  });
});

describe("missingSecretHint", () => {
  const dir = mkdtempSync(join(tmpdir(), "shakedown-envlocal-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("says when a missing key is in a framework's .env.local, without its value (ADR 0079)", () => {
    expect(missingSecretHint(["STRIPE_SECRET_KEY"], dir)).toBe(MISSING_SECRET_HINT);
    writeFileSync(join(dir, ".env.local"), `STRIPE_SECRET_KEY=${FAKE_STRIPE_TEST}\nOTHER=\n`);
    const hint = missingSecretHint(["OPENROUTER_API_KEY", "STRIPE_SECRET_KEY", "OTHER"], dir);
    expect(hint).toBe(
      "STRIPE_SECRET_KEY is in .env.local, which Shakedown doesn't read (your framework does). Copy the line into .env next to your Shakedown config, or export it in your shell; keep .env out of git.",
    );
    expect(hint).not.toContain(FAKE_STRIPE_TEST);
    expect(missingSecretHint(["STRIPE_SECRET_KEY"])).toBe(MISSING_SECRET_HINT);
    const error = thrown(() => resolveSecrets(config, {}, {}, dir));
    expect(error.hint).toContain("STRIPE_SECRET_KEY is in .env.local");
    expect(`${error.message} ${error.hint}`).not.toContain(FAKE_STRIPE_TEST);
  });
});

describe("readEnvFile", () => {
  const dir = mkdtempSync(join(tmpdir(), "shakedown-env-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("returns {} when there is no .env", () => {
    expect(readEnvFile(dir)).toEqual({});
  });

  it("parses comments, quotes and empty values without touching process.env", () => {
    writeFileSync(
      join(dir, ".env"),
      ["# keys", "OPENROUTER_API_KEY=", 'QUOTED="a b"', "SHAKEDOWN_TEST_ONLY=1", ""].join("\n"),
    );
    expect(readEnvFile(dir)).toEqual({
      OPENROUTER_API_KEY: "",
      QUOTED: "a b",
      SHAKEDOWN_TEST_ONLY: "1",
    });
    expect(process.env.SHAKEDOWN_TEST_ONLY).toBeUndefined();
  });
});

describe("knownSecrets", () => {
  const values = (secrets: Secret[]) => secrets.map((s) => [s.name, s.reveal()]);

  it("lists the config's keys from the shell or .env, the shell first", () => {
    const env = { OPENROUTER_API_KEY: FAKE_OPENROUTER };
    const file = {
      OPENROUTER_API_KEY: "sk-or-v1-older-value-in-env",
      STRIPE_SECRET_KEY: FAKE_STRIPE_TEST,
    };
    expect(values(knownSecrets(config, env, file))).toEqual([
      ["OPENROUTER_API_KEY", FAKE_OPENROUTER],
      ["STRIPE_SECRET_KEY", FAKE_STRIPE_TEST],
      // Every .env value is kept from leaving, even one the shell overrides.
      ["OPENROUTER_API_KEY", "sk-or-v1-older-value-in-env"],
    ]);
  });

  it("includes a live key: refusing to run with it doesn't make it safe to upload", () => {
    expect(values(knownSecrets(config, { STRIPE_SECRET_KEY: FAKE_STRIPE_LIVE }))).toEqual([
      ["STRIPE_SECRET_KEY", FAKE_STRIPE_LIVE],
    ]);
  });

  it("adds every other .env value of 8 characters or more, once each", () => {
    const file = {
      GITHUB_TOKEN: "fake_github_token_value",
      DEBUG: "1",
      SHORT: "abc1234",
      SAME: "fake_github_token_value",
    };
    expect(values(knownSecrets(config, {}, file))).toEqual([
      ["GITHUB_TOKEN", "fake_github_token_value"],
    ]);
  });

  it("leaves out a .env value that's only an address: it's in every URL to that site", () => {
    const file = {
      BASE_URL: "https://api.example.test/v1",
      HOST: "api.example.test:8443",
      WEBHOOK: "https://hooks.example.test/services/T0000000/B0000000/abcdefghijklmnopqrstuvwx",
    };
    expect(values(knownSecrets(config, {}, file))).toEqual([["WEBHOOK", file.WEBHOOK]]);
  });

  it("still lists a config key whose value looks like an address", () => {
    expect(values(knownSecrets(config, { OPENROUTER_API_KEY: "localhost:8080" }))).toEqual([
      ["OPENROUTER_API_KEY", "localhost:8080"],
    ]);
  });
});

describe("isPlainAddress", () => {
  it("is true for a hostname, or an http(s) URL with nothing that could hide a token", () => {
    for (const value of [
      "localhost",
      "api.example.test",
      "api.example.test:8443",
      "https://api.example.test",
      "http://localhost:3000/",
      "https://api.example.test/v1/graphql",
    ]) {
      expect(isPlainAddress(value), value).toBe(true);
    }
  });

  it("is false for anything that could carry a secret", () => {
    for (const value of [
      "fake_github_token_value",
      "https://user:pass@api.example.test",
      "https://api.example.test/?key=abcdefgh",
      "https://api.example.test/?",
      "https://api.example.test/#token",
      "https://hooks.example.test/services/T0000000/B0000000/abcdefghijklmnopqrstuvwx",
      "postgres://db.example.test/app",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefgh",
      "Abc123Def.ghiJkl.mnop",
    ]) {
      expect(isPlainAddress(value), value).toBe(false);
    }
  });
});
