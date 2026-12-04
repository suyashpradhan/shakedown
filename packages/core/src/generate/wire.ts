import { z } from "zod";

// The shapes the model answers in. They're deliberately looser and flatter
// than the real task schema: providers enforce them with strict JSON schema,
// which wants every field present (so `nullable`, never `optional`) and copes
// badly with large unions. validate.ts turns a WireTask into a real task, or
// into a list of problems.

export const PlanSchema = z.object({
  ideas: z.array(
    z.object({
      title: z.string().describe("One line, e.g. 'Print the current temperature in Berlin'"),
      summary: z.string().describe("What the developer asks for, and what the docs must teach"),
      pages: z
        .array(z.string())
        .describe("Ids of the pages the task depends on, e.g. ['P3', 'P7']"),
    }),
  ),
});
export type Plan = z.infer<typeof PlanSchema>;

export const WireCheckSchema = z.object({
  id: z.string().describe("Lowercase words joined by hyphens, unique in the task"),
  description: z.string().describe("One sentence a person reads in a report"),
  type: z.enum([
    "fileExists",
    "fileContains",
    "commandSucceeds",
    "commandOutputMatches",
    "httpRequestMade",
    // Not noHttpErrorsFrom: it fails an agent for a wrong guess on the way (ADR 0030).
  ]),
  path: z.string().nullable().describe("fileExists, fileContains: path relative to the workspace"),
  pattern: z
    .string()
    .nullable()
    .describe(
      "fileContains: substring (or regex if regex=true); commandOutputMatches: JavaScript regex",
    ),
  regex: z.boolean().nullable().describe("fileContains only"),
  command: z
    .string()
    .nullable()
    .describe("commandSucceeds, commandOutputMatches: run with sh -c in the workspace"),
  stream: z.enum(["stdout", "stderr", "both"]).nullable().describe("commandOutputMatches only"),
  timeoutSec: z.number().nullable().describe("command checks: 1-600"),
  host: z.string().nullable().describe("httpRequestMade: bare hostname"),
  method: z.string().nullable().describe("httpRequestMade: uppercase HTTP method"),
  pathPattern: z
    .string()
    .nullable()
    .describe("httpRequestMade: regex matched against path and query"),
  status: z.number().nullable().describe("httpRequestMade: required response status"),
});
export type WireCheck = z.infer<typeof WireCheckSchema>;

export const WireTaskSchema = z.object({
  id: z.string().describe("Lowercase words joined by hyphens, at most 64 characters"),
  title: z.string(),
  prompt: z
    .string()
    .describe("The message the agent receives, written as a developer would write it"),
  difficulty: z.enum(["easy", "medium", "hard"]),
  hosts: z.array(z.string()).describe("API hosts the agent may call, as bare hostnames"),
  tags: z.array(z.string()),
  pages: z.array(z.string()).describe("Ids of the pages a developer needs for this task"),
  whyDocsNeeded: z
    .string()
    .describe(
      "The specific fact from the docs the task hinges on, that a model may not know from training",
    ),
  secretsUsed: z
    .array(z.string())
    .describe("Environment variable names of keys the task uses; [] if none"),
  checks: z.array(WireCheckSchema),
  solution: z.object({
    files: z.array(z.object({ path: z.string(), content: z.string() })),
    commands: z
      .array(z.string())
      .describe(
        "What the developer runs after writing the files, in order: install anything needed, then run the program once, e.g. ['npm install stripe', 'node index.js']",
      ),
  }),
});
export type WireTask = z.infer<typeof WireTaskSchema>;
