import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { type SecretMethods, type ShakedownConfig, ShakedownError } from "@shakedownhq/schemas";
import { modelKeys } from "./model-providers.js";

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
  /** What those hosts may receive (ADR 0069). `"any"` for a model provider's key. */
  methods: SecretMethods;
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

/** Where a secret's value was found, or what's wrong with it. Never holds the value in the clear. */
export type SecretStatus = { name: string; hosts: readonly string[]; methods: SecretMethods } & (
  | { state: "ok"; source: "shell" | ".env"; secret: Secret }
  | { state: "missing" }
  | { state: "live"; source: "shell" | ".env"; service: string; use: string }
);

export const MISSING_SECRET_HINT =
  "Add it to .env next to your Shakedown config (see .env.example), or export it in your shell.";

/** Env files frameworks read (Next.js, Vite) that Shakedown doesn't. */
const OTHER_ENV_FILES = [".env.local", ".env.development.local", ".env.development"];

/**
 * The hint for missing keys. When `dir` has one of them in a framework's env
 * file, say so: Next.js loads `.env.local`, so a key there works for the app
 * but not for Shakedown, which reads only `.env` (ADR 0079). The value is
 * never read out.
 */
export function missingSecretHint(names: readonly string[], dir?: string): string {
  if (dir === undefined) return MISSING_SECRET_HINT;
  for (const file of OTHER_ENV_FILES) {
    const path = join(dir, file);
    if (!existsSync(path)) continue;
    let values: Record<string, string | undefined>;
    try {
      values = parseEnv(readFileSync(path, "utf8"));
    } catch {
      continue;
    }
    const found = names.filter((n) => values[n]);
    if (found.length > 0) {
      return `${found.join(", ")} ${found.length === 1 ? "is" : "are"} in ${file}, which Shakedown doesn't read (your framework does). Copy the line into .env next to your Shakedown config, or export it in your shell; keep .env out of git.`;
    }
  }
  return MISSING_SECRET_HINT;
}

/**
 * Checks every secret the config needs, without throwing: the key for each
 * model in use (agents' and Shakedown's own), plus `config.secrets`. `shakedown doctor` reports
 * these one by one; `resolveSecrets` turns problems into errors.
 *
 * @param env       the real environment, normally `process.env`; wins over `.env`
 * @param envFile   values from `.env`, see `readEnvFile`
 */
export function inspectSecrets(
  config: ShakedownConfig,
  env: Readonly<Record<string, string | undefined>>,
  envFile: Readonly<Record<string, string | undefined>> = {},
): SecretStatus[] {
  const wanted = new Map<string, { hosts: readonly string[]; methods: SecretMethods }>();
  for (const [keyEnv, hosts] of modelKeys(config)) {
    wanted.set(keyEnv, { hosts, methods: "any" });
  }
  for (const spec of config.secrets) {
    wanted.set(spec.env, { hosts: spec.hosts, methods: spec.methods });
  }

  return [...wanted].map(([name, { hosts, methods }]): SecretStatus => {
    // An empty value counts as missing: that's the state of a fresh .env.
    const source = env[name] ? "shell" : envFile[name] ? ".env" : undefined;
    const value = source === "shell" ? env[name] : envFile[name];
    if (source === undefined || !value) {
      return { name, hosts, methods, state: "missing" };
    }
    const live = LIVE_KEY_PATTERNS.find(({ pattern }) => pattern.test(value));
    if (live !== undefined) {
      return { name, hosts, methods, state: "live", source, service: live.service, use: live.use };
    }
    return { name, hosts, methods, state: "ok", source, secret: new Secret(name, value) };
  });
}

/** Shorter values in `.env` aren't treated as secrets: a flag like `1` would match everywhere. */
const MIN_SECRET_LENGTH = 8;

/** Longer path segments may be a token: a webhook URL carries its secret in the path. */
const MAX_PLAIN_SEGMENT = 15;

/**
 * Whether a `.env` value is only an address: a hostname, or an http(s) URL
 * with no user name, password, query, fragment or long path segment. Such a
 * value appears in every URL to that site, and isn't a secret.
 */
export function isPlainAddress(value: string): boolean {
  // Lower case only: tokens (base64, JWTs) mix cases, and hosts in .env are written lower case.
  if (/^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63})(?::\d{1,5})?$/.test(value)) {
    return true;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    !value.includes("?") &&
    !value.includes("#") &&
    url.pathname.split("/").every((segment) => segment.length <= MAX_PLAIN_SEGMENT)
  );
}

/**
 * Every value that must not leave this machine, for the redactor (ADR 0058):
 * each key the config uses (live ones too) that has a value in the shell or
 * `.env`, and every other value in `.env` at least 8 characters long that
 * isn't only an address (`isPlainAddress`). A value is listed once, under the
 * first name found for it.
 */
export function knownSecrets(
  config: ShakedownConfig,
  env: Readonly<Record<string, string | undefined>>,
  envFile: Readonly<Record<string, string | undefined>> = {},
): Secret[] {
  const names = [...new Set([...modelKeys(config).keys(), ...config.secrets.map((s) => s.env)])];
  const found: Array<[string, string]> = [];
  for (const name of names) {
    const value = env[name] || envFile[name];
    if (value) found.push([name, value]);
  }
  for (const [name, value] of Object.entries(envFile)) {
    if (value !== undefined && value.length >= MIN_SECRET_LENGTH && !isPlainAddress(value)) {
      found.push([name, value]);
    }
  }
  const seen = new Set<string>();
  const secrets: Secret[] = [];
  for (const [name, value] of found) {
    if (seen.has(value)) continue;
    seen.add(value);
    secrets.push(new Secret(name, value));
  }
  return secrets;
}

/**
 * Collects every secret the config needs. Refuses live keys, and reports all
 * missing variables at once. Error messages name variables, never values.
 *
 * @throws ShakedownError `LIVE_KEY_REFUSED` or `MISSING_SECRET`
 */
export function resolveSecrets(
  config: ShakedownConfig,
  env: Readonly<Record<string, string | undefined>>,
  envFile: Readonly<Record<string, string | undefined>> = {},
  /** The config's folder, to point at a key left in `.env.local`. */
  dir?: string,
): ResolvedSecret[] {
  const statuses = inspectSecrets(config, env, envFile);
  const resolved: ResolvedSecret[] = [];
  const missing: string[] = [];
  for (const status of statuses) {
    if (status.state === "live") {
      throw new ShakedownError(
        "LIVE_KEY_REFUSED",
        `${status.name} holds a live ${status.service} key`,
        {
          hint: liveKeyHint(status.use),
        },
      );
    }
    if (status.state === "missing") {
      missing.push(status.name);
    } else {
      resolved.push({ secret: status.secret, hosts: status.hosts, methods: status.methods });
    }
  }
  if (missing.length > 0) {
    throw new ShakedownError("MISSING_SECRET", `not set: ${missing.join(", ")}`, {
      hint: missingSecretHint(missing, dir),
    });
  }
  return resolved;
}

export function liveKeyHint(use: string): string {
  return `Agents under test make real API calls. Use ${use} instead.`;
}
