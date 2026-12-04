// A small robots.txt reader: enough to be a polite crawler of one docs site.
//
// - Groups: the group naming our user agent wins over `*` (RFC 9309 §2.2.1).
// - Rules: the longest matching path wins; on a tie, Allow wins (§2.2.2).
//   `*` matches any characters and a trailing `$` anchors the end.
// - `Sitemap:` lines are collected wherever they appear.
// - `Content-Signal:` (https://contentsignals.org) states what the site allows
//   its content to be used for. Reading docs to generate tasks is `ai-input`.

/** The product token Shakedown matches against `User-agent:` lines. */
export const ROBOTS_AGENT = "shakedown";

interface Rule {
  allow: boolean;
  path: string;
  pattern: RegExp;
}

interface Group {
  agents: string[];
  rules: Rule[];
  signals: Record<string, string>;
}

export interface Robots {
  /** True if the path (with its query) may be fetched. */
  allows(pathAndQuery: string): boolean;
  /** `Sitemap:` URLs, absolute as written. */
  sitemaps: string[];
  /** Content signals of the group that applies, e.g. `{ "ai-input": "no" }`. */
  signals: Record<string, string>;
}

/** Robots that allow everything: for a site without a robots.txt. */
export const ALLOW_ALL: Robots = { allows: () => true, sitemaps: [], signals: {} };

export function parseRobots(text: string): Robots {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | undefined;
  // A run of User-agent lines opens one group; a rule after them closes the run.
  let collectingAgents = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (field === "sitemap") {
      if (value) sitemaps.push(value);
      continue;
    }
    if (field === "user-agent") {
      if (!collectingAgents || current === undefined) {
        current = { agents: [], rules: [], signals: {} };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      collectingAgents = true;
      continue;
    }
    collectingAgents = false;
    if (current === undefined) continue;
    if (field === "allow" || field === "disallow") {
      // An empty Disallow means "nothing is disallowed": no rule.
      if (value === "") continue;
      current.rules.push({ allow: field === "allow", path: value, pattern: pathPattern(value) });
    } else if (field === "content-signal") {
      for (const pair of value.split(",")) {
        const [name, setting] = pair.split("=").map((s) => s.trim().toLowerCase());
        if (name && setting) current.signals[name] = setting;
      }
    }
  }

  const ours = groups.filter((g) => g.agents.some((a) => a === ROBOTS_AGENT));
  const chosen = ours.length > 0 ? ours : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);
  const signals = Object.assign({}, ...chosen.map((g) => g.signals)) as Record<string, string>;

  return {
    sitemaps,
    signals,
    allows(pathAndQuery: string): boolean {
      let best: Rule | undefined;
      for (const rule of rules) {
        if (!rule.pattern.test(pathAndQuery)) continue;
        if (
          best === undefined ||
          rule.path.length > best.path.length ||
          (rule.path.length === best.path.length && rule.allow)
        ) {
          best = rule;
        }
      }
      return best?.allow ?? true;
    },
  };
}

/** `/docs/*.md$` → a regex anchored at the start. */
function pathPattern(path: string): RegExp {
  const anchored = path.endsWith("$");
  const body = (anchored ? path.slice(0, -1) : path)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}
