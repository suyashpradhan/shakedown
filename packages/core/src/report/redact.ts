import type { Secret } from "../secrets.js";

// The redactor (ADR 0057): what leaves this machine in a share bundle has
// passed through it. It rewrites strings, never structure, so a redacted
// report still parses with the same schemas.
//
// In order, on every string:
// 1. key values Shakedown knows (and their URL and base64 forms) → [secret NAME];
// 2. well-known token shapes → [redacted token];
// 3. email addresses → [email];
// 4. the project folder → `.`, the rest of the home folder → `~`.
// And the value of a sensitive header (authorization, cookie…) → [redacted],
// unless it's only a sandbox placeholder.

export type RedactionKind = "secret" | "token" | "header" | "email" | "path";

export interface RedactorOptions {
  /** Every key whose value must not leave: the model key and the config's secrets. */
  secrets: readonly Secret[];
  /** The user's home folder, e.g. `os.homedir()`. Rewritten to `~`. */
  homeDir?: string;
  /** The project folder (where `.shakedown/` is). Rewritten to `.`. */
  projectDir?: string;
}

export interface Redactor {
  /** `text` with everything above replaced. */
  text(text: string): string;
  /** A copy of `value` with every string redacted, object keys included. */
  value<T>(value: T): T;
  /** How many replacements of each kind so far, for the preview. */
  counts(): Record<RedactionKind, number>;
  /** Names of known secrets whose value is still in `value`: empty means clean. */
  leaks(value: unknown): string[];
}

/**
 * What the sandbox holds instead of a key (`makePlaceholder` in the runner):
 * random, so it reveals nothing, and it shows a key was used.
 */
const PLACEHOLDER = /shakedownPlaceholder[0-9a-f]{24}/;

/** A docs example's stand-in such as `YOUR_API_KEY` or `<token>`: not a secret. */
const EXAMPLE = /^[<{[(]?[A-Z][A-Z0-9_-]*[>}\])]?$/;

/**
 * Token shapes worth catching even when Shakedown doesn't know the value: an
 * older key in an old run, or one the agent found elsewhere. Each is specific
 * enough not to hit ordinary text.
 */
const TOKENS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:sk|rk|pk)_(?:test|live)_[A-Za-z0-9]{10,}/g, // Stripe
  /\bwhsec_[A-Za-z0-9]{16,}/g, // Stripe webhook secret
  /\bsk-(?:or-v1-|ant-[a-z0-9]+-|proj-)?[A-Za-z0-9_-]{20,}/g, // OpenRouter, Anthropic, OpenAI
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g, // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{40,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{35}/g, // Google API key
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
];

/** `Bearer <token>` / `Basic <credentials>`: the scheme stays, the credential goes. */
const AUTH_SCHEME = /\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{8,})/g;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;

/** Headers whose value is a credential or a session. Matched without case. */
const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "api-key",
  "x-auth-token",
]);

export function createRedactor(options: RedactorOptions): Redactor {
  const counts: Record<RedactionKind, number> = {
    secret: 0,
    token: 0,
    header: 0,
    email: 0,
    path: 0,
  };
  // Each known value, with the forms it takes in a URL or a Basic header.
  const known = options.secrets
    .map((s) => ({ name: s.name, value: s.reveal() }))
    .filter((s) => s.value !== "")
    .flatMap((s) => {
      const forms = new Set([
        s.value,
        encodeURIComponent(s.value),
        Buffer.from(s.value).toString("base64"),
      ]);
      return [...forms].map((form) => ({ name: s.name, form }));
    })
    // Longest first, so a value that contains another is replaced whole.
    .sort((a, b) => b.form.length - a.form.length);
  // The project is usually inside the home folder: replace the longer one first.
  const paths = [
    ...(options.projectDir ? [{ dir: trimSlash(options.projectDir), to: "." }] : []),
    ...(options.homeDir ? [{ dir: trimSlash(options.homeDir), to: "~" }] : []),
  ]
    .filter((p) => p.dir.length > 1)
    .sort((a, b) => b.dir.length - a.dir.length);

  const replace = (text: string, pattern: RegExp, kind: RedactionKind, to: string) =>
    text.replace(pattern, (match) => {
      if (PLACEHOLDER.test(match)) return match;
      counts[kind] += 1;
      return to;
    });

  const text = (input: string): string => {
    let out = input;
    for (const { name, form } of known) {
      const parts = out.split(form);
      if (parts.length > 1) {
        counts.secret += parts.length - 1;
        out = parts.join(`[secret ${name}]`);
      }
    }
    for (const pattern of TOKENS) out = replace(out, pattern, "token", "[redacted token]");
    out = out.replace(AUTH_SCHEME, (match, scheme: string, credential: string) => {
      if (PLACEHOLDER.test(credential) || EXAMPLE.test(credential)) return match;
      counts.token += 1;
      return `${scheme} [redacted token]`;
    });
    out = replace(out, EMAIL, "email", "[email]");
    for (const { dir, to } of paths) {
      // Only whole folder names: /Users/sam must not rewrite /Users/samuel.
      const pattern = new RegExp(`${escapeRegExp(dir)}(?=[/\\\\]|$|[^A-Za-z0-9._-])`, "g");
      out = out.replace(pattern, () => {
        counts.path += 1;
        return to;
      });
    }
    return out;
  };

  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map(walk);
    if (value !== null && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(value)) {
        out[text(key)] =
          typeof inner === "string" && SENSITIVE_HEADERS.has(key.toLowerCase())
            ? header(inner)
            : walk(inner);
      }
      return out;
    }
    return value;
  };

  const header = (value: string): string => {
    // A placeholder alone (with its scheme) stays: it shows a key was sent.
    const rest = value.replace(PLACEHOLDER, "").replace(/^\s*(Bearer|Basic|Token)\s+/i, "");
    if (PLACEHOLDER.test(value) && /^[A-Za-z0-9_-]*$/.test(rest)) return value;
    counts.header += 1;
    return "[redacted]";
  };

  return {
    text,
    value: <T>(value: T) => walk(value) as T,
    counts: () => ({ ...counts }),
    leaks: (value) => {
      const strings: string[] = [];
      collectStrings(value, strings);
      const found = known.filter((k) => strings.some((s) => s.includes(k.form)));
      return [...new Set(found.map((k) => k.name))];
    },
  };
}

/** Every string in `value`, object keys included, as it would be saved. */
function collectStrings(value: unknown, into: string[]): void {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, into);
  else if (value !== null && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      into.push(key);
      collectStrings(inner, into);
    }
  }
}

function trimSlash(dir: string): string {
  return dir.replace(/[/\\]+$/, "");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
