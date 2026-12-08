import { randomBytes } from "node:crypto";
import { AllowedMethodSchema, HostnameSchema } from "@shakedownhq/schemas";
import { z } from "zod";

// Paths and names inside the proxy image (images/proxy). Change them together.
export const PROXY_PORT = 8080;
/** The proxy's name on a run's internal network; the sandbox image's proxy variables use it. */
export const PROXY_HOSTNAME = "shakedown-proxy";
/** Where the runner copies the config before starting the container. */
export const PROXY_CONFIG_PATH = "/config/proxy.json";
/** Where the addon writes the recording; the runner copies it out. */
export const PROXY_RECORDS_PATH = "/records/http.jsonl";
/** The per-container CA certificate the sandbox must trust. Its private key never leaves the proxy. */
export const PROXY_CA_CERT_PATH = "/home/mitmproxy/.mitmproxy/mitmproxy-ca-cert.pem";
/** Printed by the addon once mitmproxy is listening. */
export const PROXY_READY_LINE = "shakedown-proxy: ready";

const PortSchema = z.int().min(1).max(65535);

/**
 * The contract between the runner and the proxy addon (`shakedown_proxy.py`),
 * which reads it from PROXY_CONFIG_PATH. It contains real key values, so it
 * is only ever written into the proxy container, never to the run folder.
 */
export const ProxyConfigSchema = z
  .strictObject({
    allow: z
      .array(
        z
          .strictObject({
            host: HostnameSchema,
            /** Default: 80 and 443. */
            ports: z.array(PortSchema).min(1).optional(),
            /**
             * The only methods this host may receive; anything else is answered
             * with 403 by the proxy and never sent (ADR 0069). Default: any.
             */
            methods: z.array(AllowedMethodSchema).min(1).optional(),
            category: z.enum(["llm", "target", "other"]),
          })
          // localhost is the user's machine (ADR 0071): only the ports named, and
          // none below 1024, which the sandbox's unprivileged tunnel can't listen on.
          .refine(
            (entry) => entry.host !== "localhost" || entry.ports?.every((port) => port >= 1024),
            { message: "localhost needs its ports listed, each 1024 or above", path: ["ports"] },
          ),
      )
      .min(1),
    secrets: z.array(
      z.strictObject({
        name: z.string().min(1),
        placeholder: z.string().min(16),
        value: z.string().min(1),
        hosts: z.array(HostnameSchema).min(1),
      }),
    ),
    /**
     * Pages the proxy answers itself instead of fetching them (ADR 0042): a
     * GET to `host` + `path` (query ignored, trailing slash ignored) gets
     * `body` with status 200. Experiments use it to serve a docs page as
     * Shakedown read it, or with a fix applied. The exchange is recorded with
     * `served.label`, so a run shows which version it saw.
     */
    serve: z
      .array(
        z.strictObject({
          host: HostnameSchema,
          path: z.string().regex(/^\//, "must start with /"),
          contentType: z.string().min(1),
          body: z.string(),
          label: z.string().min(1).max(64),
        }),
      )
      .default([]),
    bodyPreviewBytes: z
      .int()
      .min(1024)
      .max(10 * 1024 * 1024)
      .default(64 * 1024),
    recordPath: z.string().default(PROXY_RECORDS_PATH),
  })
  .superRefine((config, ctx) => {
    const allowed = new Set(config.allow.map((entry) => entry.host));
    config.secrets.forEach((secret, i) => {
      if (secret.value.includes(secret.placeholder) || secret.placeholder.includes(secret.value)) {
        ctx.addIssue({
          code: "custom",
          path: ["secrets", i, "placeholder"],
          message: "must not overlap the value",
        });
      }
      for (const host of secret.hosts) {
        if (!allowed.has(host)) {
          ctx.addIssue({
            code: "custom",
            path: ["secrets", i, "hosts"],
            message: `${host} is not in allow, so the key could never be used`,
          });
        }
      }
    });
    const routes = new Set<string>();
    config.serve.forEach((page, i) => {
      if (!allowed.has(page.host)) {
        ctx.addIssue({
          code: "custom",
          path: ["serve", i, "host"],
          message: `${page.host} is not in allow, so the page could never be requested`,
        });
      }
      const route = `${page.host}${servedPath(page.path)}`;
      if (routes.has(route)) {
        ctx.addIssue({
          code: "custom",
          path: ["serve", i, "path"],
          message: `${route} is served twice`,
        });
      }
      routes.add(route);
    });
  });
export type ProxyConfig = z.infer<typeof ProxyConfigSchema>;
export type ProxyConfigInput = z.input<typeof ProxyConfigSchema>;

/**
 * A stand-in for a key, given to the sandbox instead of the real value. It
 * keeps the real key's type prefix (`sk_test_`, `sk-or-`) because SDKs and
 * agents look at it (Stripe's SDK decides test vs live mode from it). The rest
 * is random, so the proxy can find it exactly and nothing else matches.
 */
export function makePlaceholder(value: string): string {
  const prefix = /^[A-Za-z]{1,8}[_-](?:[A-Za-z0-9]{1,8}[_-])?/.exec(value)?.[0] ?? "";
  return `${prefix}shakedownPlaceholder${randomBytes(12).toString("hex")}`;
}

/**
 * The path as the proxy matches it: no query or fragment, percent-decoding
 * undone, no trailing slash (except for `/`). `shakedown_proxy.py` does the
 * same to each request's path; change them together.
 */
export function servedPath(path: string): string {
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  let decoded: string;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    decoded = bare;
  }
  return decoded.replace(/\/+$/, "") || "/";
}

/** Where a page URL is served: its host, lower-case, and its path as the proxy matches it. */
export function servedRoute(url: string): { host: string; path: string } {
  const parsed = new URL(url);
  return { host: parsed.hostname.toLowerCase(), path: servedPath(parsed.pathname) };
}
