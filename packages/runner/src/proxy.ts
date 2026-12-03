import { randomBytes } from "node:crypto";
import { HostnameSchema } from "@shakedown-dev/schemas";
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
        z.strictObject({
          host: HostnameSchema,
          /** Default: 80 and 443. */
          ports: z.array(PortSchema).min(1).optional(),
          category: z.enum(["llm", "target", "other"]),
        }),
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
