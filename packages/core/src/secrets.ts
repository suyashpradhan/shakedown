import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { type ModelProvider, type ShakedownConfig, ShakedownError } from "@shakedown-dev/schemas";

/**
 * A secret value that refuses to be printed. Only an explicit `reveal()`
 * returns the value, so leaking a key into a log, an error message or an
 * artifact is a visible act instead of an accident.
 *
 * The protection is the `#value` private field: `JSON.stringify`,
 * `console.log` and object spread can't see private fields. `toString` and
 * `toJSON` only make the placeholder readable (`[secret NAME]`).
 */
export class Secret {
  readonly name: string;
  readonly #value: string;

  constructor(name: string, value: string) {
    this.name = name;
    this.#value = value;
  }

  /** The real value. Only the proxy's key swap should need this. */
  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return `[secret ${this.name}]`;
  }

  toJSON(): string {
    return this.toString();
  }
}

/** Where each model provider's key comes from, and the hosts it may be sent to. */
export const MODEL_PROVIDERS = {
  openrouter: { keyEnv: "OPENROUTER_API_KEY", hosts: ["openrouter.ai"] },
} as const satisfies Record<ModelProvider, { keyEnv: string; hosts: readonly string[] }>;

/**
 * Key formats that mean "real money or real customers". Agents under test make
 * real API calls, so Shakedown only accepts test-mode keys.
 */
const LIVE_KEY_PATTERNS: ReadonlyArray<{ pattern: RegExp; service: string; use: string }> = [
  { pattern: /^(sk|rk|pk)_live_/, service: "Stripe", use: "a test-mode key (sk_test_…)" },
];

export interface ResolvedSecret {
  secret: Secret;
  /** The only hosts the proxy will send the real value to. */
  hosts: readonly string[];
}

/**
 * Reads `<dir>/.env` without touching `process.env`. Returns `{}` if there is
 * no file. Values already set in the real environment take precedence (see
 * `resolveSecrets`).
 */
export function readEnvFile(dir: string): Record<string, string | undefined> {
  const path = join(dir, ".env");
  return existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
}

/**
 * Collects every secret the config needs: the key for each model provider in
 * use, plus `config.secrets`. Reports all missing variables at once, and
 * refuses live keys. Error messages name variables, never their values.
 *
 * @param env       the real environment, normally `process.env`; wins over `.env`
 * @param envFile   values from `.env`, see `readEnvFile`
 * @throws ShakedownError `MISSING_SECRET` or `LIVE_KEY_REFUSED`
 */
export function resolveSecrets(
  config: ShakedownConfig,
  env: Readonly<Record<string, string | undefined>>,
  envFile: Readonly<Record<string, string | undefined>> = {},
): ResolvedSecret[] {
  const wanted = new Map<string, readonly string[]>();
  for (const model of config.models) {
    const provider = MODEL_PROVIDERS[model.provider];
    wanted.set(provider.keyEnv, provider.hosts);
  }
  for (const spec of config.secrets) {
    wanted.set(spec.env, spec.hosts);
  }

  const resolved: ResolvedSecret[] = [];
  const missing: string[] = [];
  for (const [name, hosts] of wanted) {
    const value = env[name] || envFile[name];
    if (!value) {
      missing.push(name);
      continue;
    }
    refuseLiveKey(name, value);
    resolved.push({ secret: new Secret(name, value), hosts });
  }

  if (missing.length > 0) {
    throw new ShakedownError("MISSING_SECRET", `not set: ${missing.join(", ")}`, {
      hint: "Add them to .env next to shakedown.config.ts (see .env.example), or export them in your shell.",
    });
  }
  return resolved;
}

function refuseLiveKey(name: string, value: string): void {
  for (const { pattern, service, use } of LIVE_KEY_PATTERNS) {
    if (pattern.test(value)) {
      throw new ShakedownError("LIVE_KEY_REFUSED", `${name} holds a live ${service} key`, {
        hint: `Agents under test make real API calls. Use ${use} instead.`,
      });
    }
  }
}
