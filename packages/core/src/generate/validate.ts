import {
  type CheckSpecInput,
  CheckSpecSchema,
  type PageMap,
  type SandboxProfile,
  SlugSchema,
  type TaskManifest,
  TaskManifestSchema,
  WorkspacePathSchema,
} from "@shakedownhq/schemas";
import { z } from "zod";
import { findPromptLeaks, namesFromWhyDocsNeeded } from "../prompt-leaks.js";
import { PROFILE_REGISTRIES } from "../sandbox-profiles.js";
import { type KeyInfo, pageNumber } from "./prompts.js";
import type { WireCheck, WireTask } from "./wire.js";

// A model's answer is a proposal. This turns it into a task Shakedown can run,
// or a list of problems specific enough to send back for a second try. Nothing
// the model says is trusted because it said it: hosts must appear in the docs
// it cites, keys must be ones the user configured, and the result must pass
// the same schema as a hand-written task.

/** The npm registry may be in hosts without the docs naming it: SDK tasks need it. */
export const NPM_REGISTRY = "registry.npmjs.org";

/** Time and step limits by difficulty, so the model doesn't have to guess them. */
export const LIMITS = {
  easy: { timeoutSec: 300, maxSteps: 40 },
  medium: { timeoutSec: 420, maxSteps: 60 },
  hard: { timeoutSec: 600, maxSteps: 80 },
} as const;

const MAX_PROMPT_CHARS = 4000;
const MAX_SOLUTION_BYTES = 200_000;

export interface SolutionFile {
  path: string;
  content: string;
}

/** A task that passed validation, ready to be written out and run. */
export interface ValidTask {
  manifest: TaskManifest;
  /** `prompt.md`. */
  prompt: string;
  /** Proof the task can be passed. Kept outside the task folder, so the agent never sees it. */
  solution: { files: SolutionFile[]; commands: string[] };
  /** What the task tests that the docs must teach. */
  whyDocsNeeded: string;
  /**
   * Code-shaped names from whyDocsNeeded that the prompt gives away (ADR 0077),
   * e.g. `showZero`. Plain words aren't counted: most are ordinary English.
   */
  promptLeaks: string[];
}

/** The identifier leaks in a prompt: names whyDocsNeeded says only the docs teach. */
export function identifierLeaks(prompt: string, whyDocsNeeded: string): string[] {
  return findPromptLeaks(prompt, namesFromWhyDocsNeeded(whyDocsNeeded))
    .filter((leak) => leak.kind === "identifier")
    .map((leak) => leak.name);
}

export type Validated = { ok: true; task: ValidTask } | { ok: false; problems: string[] };

/** Ids are made unique across a batch afterwards, by `uniqueIds`. */
export function validateTask(
  wire: WireTask,
  map: PageMap,
  keys: readonly KeyInfo[],
  profile: SandboxProfile = "node",
): Validated {
  // The profile's registries are always reachable, read-only (ADR 0075).
  const registries = new Set(PROFILE_REGISTRIES[profile]);
  const problems: string[] = [];
  const docsHost = new URL(map.startUrl).hostname;

  // Pages: every id must name a page we sent.
  const pageUrls: string[] = [];
  for (const id of wire.pages) {
    const page = map.pages[pageNumber(id) ?? -1];
    if (page === undefined) problems.push(`pages: "${id}" is not one of the page ids given`);
    else if (!pageUrls.includes(page.url)) pageUrls.push(page.url);
  }
  if (wire.pages.length === 0) problems.push("pages: list at least one page the task depends on");
  const citedText = pageUrls
    .map((url) => map.pages.find((p) => p.url === url)?.markdown ?? "")
    .join("\n")
    .toLowerCase();

  // Hosts: each must be named in the cited pages (or be npm, for SDK tasks).
  // A model can't widen the sandbox's network to a host the docs never mention.
  const hosts = unique(
    wire.hosts.map((h) =>
      h
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/\/.*$/, ""),
    ),
  );
  const usesNpm = wire.solution.commands.some((cmd) => /\bnpm\b/.test(cmd));
  if (usesNpm && !hosts.includes(NPM_REGISTRY)) hosts.push(NPM_REGISTRY);
  for (const host of hosts) {
    if (
      host !== NPM_REGISTRY &&
      !registries.has(host) &&
      host !== docsHost &&
      !citedText.includes(host)
    ) {
      problems.push(`hosts: ${host} isn't mentioned in the pages the task cites`);
    }
  }
  const reachable = new Set([...hosts, docsHost]);

  // Keys: only ones the user configured.
  const allowedKeys = new Set(keys.map((k) => k.env));
  for (const name of wire.secretsUsed) {
    if (!allowedKeys.has(name)) problems.push(`secretsUsed: ${name} isn't an available key`);
  }
  const everyText = [
    wire.prompt,
    ...wire.solution.files.map((f) => f.content),
    ...wire.solution.commands,
    ...wire.checks.map((c) => c.command ?? ""),
  ].join("\n");
  for (const name of keyLikeNames(everyText)) {
    if (!allowedKeys.has(name)) {
      problems.push(`the task uses ${name}, which isn't an available key`);
    }
  }

  // Checks.
  const checks: CheckSpecInput[] = [];
  for (const [i, wireCheck] of wire.checks.entries()) {
    const converted = toCheck(wireCheck);
    if (typeof converted === "string") {
      problems.push(`checks[${i}] (${wireCheck.id}): ${converted}`);
      continue;
    }
    if ("host" in converted && !reachable.has(converted.host)) {
      problems.push(
        `checks[${i}] (${wireCheck.id}): host ${converted.host} isn't in the task's hosts`,
      );
    }
    checks.push(converted);
  }
  if (!wire.checks.some((c) => c.type === "commandSucceeds" || c.type === "commandOutputMatches")) {
    problems.push("checks: add a command check that runs the agent's program");
  }
  // A task that calls an API must prove it did; a local library has no API host.
  const apiHosts = hosts.filter((host) => host !== NPM_REGISTRY && !registries.has(host));
  if (apiHosts.length > 0 && !checks.some((c) => c.type === "httpRequestMade")) {
    problems.push("checks: add an httpRequestMade check on the API host");
  }

  // Prompt and solution.
  const prompt = wire.prompt.trim();
  if (prompt === "") problems.push("prompt: empty");
  if (prompt.length > MAX_PROMPT_CHARS)
    problems.push(`prompt: longer than ${MAX_PROMPT_CHARS} characters`);
  if (wire.solution.files.length === 0) problems.push("solution: no files");
  if (wire.solution.commands.every((c) => c.trim() === "")) {
    problems.push("solution: add the commands that run the program once");
  }
  const paths = new Set<string>();
  let solutionBytes = 0;
  for (const file of wire.solution.files) {
    const path = WorkspacePathSchema.safeParse(file.path);
    if (!path.success)
      problems.push(`solution: ${file.path} must be a relative path inside the workspace`);
    if (paths.has(file.path)) problems.push(`solution: ${file.path} appears twice`);
    paths.add(file.path);
    solutionBytes += Buffer.byteLength(file.content);
  }
  if (solutionBytes > MAX_SOLUTION_BYTES) problems.push("solution: larger than 200 KB");

  // The manifest, through the same schema as a hand-written task.
  const id = slugify(wire.id) || slugify(wire.title) || "task";
  const manifest = TaskManifestSchema.safeParse({
    id,
    title: wire.title.trim(),
    version: 1,
    target: { docsUrl: map.startUrl },
    difficulty: wire.difficulty,
    ...LIMITS[wire.difficulty],
    tags: unique(wire.tags.map(slugify).filter((t) => SlugSchema.safeParse(t).success)),
    hosts,
    docsPages: pageUrls,
    checks,
    // Recorded, so the task runs in the same image whatever the config says later.
    ...(profile === "node" ? {} : { toolchain: profile }),
  });
  if (!manifest.success) {
    for (const issue of manifest.error.issues) {
      problems.push(`${issue.path.join(".") || "task"}: ${issue.message}`);
    }
  }

  if (problems.length > 0 || !manifest.success) return { ok: false, problems: unique(problems) };
  return {
    ok: true,
    task: {
      manifest: manifest.data,
      prompt: `${prompt}\n`,
      solution: {
        files: wire.solution.files,
        commands: wire.solution.commands.map((c) => c.trim()).filter((c) => c !== ""),
      },
      whyDocsNeeded: wire.whyDocsNeeded.trim(),
      promptLeaks: identifierLeaks(prompt, wire.whyDocsNeeded),
    },
  };
}

/** The real check for a flat wire check, or what's missing. */
export function toCheck(wire: WireCheck): CheckSpecInput | string {
  const base = { id: slugify(wire.id), description: wire.description.trim() };
  const need = <K extends keyof WireCheck>(...fields: K[]): string | undefined => {
    const missing = fields.filter((f) => wire[f] === null || wire[f] === "");
    return missing.length ? `${wire.type} needs ${missing.join(", ")}` : undefined;
  };
  const timeout = wire.timeoutSec ?? undefined;
  let check: CheckSpecInput;
  switch (wire.type) {
    case "fileExists":
      check = { ...base, type: "fileExists", path: wire.path ?? "" };
      return need("path") ?? parsed(check);
    case "fileContains":
      check = {
        ...base,
        type: "fileContains",
        path: wire.path ?? "",
        pattern: wire.pattern ?? "",
        regex: wire.regex ?? false,
      };
      return need("path", "pattern") ?? parsed(check);
    case "commandSucceeds":
      check = {
        ...base,
        type: "commandSucceeds",
        command: wire.command ?? "",
        ...(timeout ? { timeoutSec: timeout } : {}),
      };
      return need("command") ?? parsed(check);
    case "commandOutputMatches":
      check = {
        ...base,
        type: "commandOutputMatches",
        command: wire.command ?? "",
        pattern: wire.pattern ?? "",
        stream: wire.stream ?? "stdout",
        ...(timeout ? { timeoutSec: timeout } : {}),
      };
      return need("command", "pattern") ?? parsed(check);
    case "httpRequestMade":
      check = {
        ...base,
        type: "httpRequestMade",
        host: (wire.host ?? "").toLowerCase(),
        ...(wire.method ? { method: wire.method.toUpperCase() } : {}),
        ...(wire.pathPattern ? { pathPattern: wire.pathPattern } : {}),
        ...(wire.status !== null ? { status: wire.status } : {}),
      };
      return need("host") ?? parsed(check);
  }
}

/** The check if it passes the real schema, else the schema's complaint. */
function parsed(check: CheckSpecInput): CheckSpecInput | string {
  const result = CheckSpecSchema.safeParse(check);
  return result.success ? check : z.prettifyError(result.error).replace(/\s*\n\s*/g, " ");
}

/**
 * Environment variable names that look like credentials, as code or shell
 * refers to them: `process.env.X`, `$X`, `${X}`, or `X` named in prose.
 */
export function keyLikeNames(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(
    /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:KEY|TOKEN|SECRET|PASSWORD))\b/g,
  )) {
    if (match[1]) names.add(match[1]);
  }
  return [...names];
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .replace(/[_\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64)
    .replace(/-$/, "");
}

/**
 * Gives later tasks with a clashing id a suffix: `send-email`, `send-email-2`.
 * Ids in `taken` (tasks already on disk) count as clashes too.
 */
export function uniqueIds<T extends { manifest: TaskManifest }>(
  tasks: readonly T[],
  taken: Iterable<string> = [],
): T[] {
  const used = new Set(taken);
  return tasks.map((task) => {
    const base = task.manifest.id;
    let id = base;
    for (let n = 2; used.has(id); n++) {
      const suffix = `-${n}`;
      id = `${base.slice(0, 64 - suffix.length).replace(/-$/, "")}${suffix}`;
    }
    used.add(id);
    return id === base ? task : { ...task, manifest: { ...task.manifest, id } };
  });
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}
