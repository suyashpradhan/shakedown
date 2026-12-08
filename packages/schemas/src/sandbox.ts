import { z } from "zod";

/**
 * The sandbox images a run can use (ADR 0075). Every one is built on the base
 * image, which holds what keeps a run safe: OpenCode, the proxy settings and
 * the CA trust. `node` is the base itself; `python` and `go` add a toolchain;
 * `custom` is a Dockerfile in the user's repository, `FROM` the base.
 */
export const SANDBOX_PROFILES = ["node", "python", "go", "custom"] as const;
export const SandboxProfileSchema = z.enum(SANDBOX_PROFILES);
export type SandboxProfile = z.infer<typeof SandboxProfileSchema>;

/** The config's `sandbox` section. Absent means `{ profile: "node" }`. */
export const SandboxConfigSchema = z
  .strictObject({
    /** The profile tasks use unless they name their own `toolchain`. */
    profile: SandboxProfileSchema.default("node"),
    /**
     * The `custom` profile's Dockerfile, relative to the config file. It must
     * build `FROM ${SHAKEDOWN_BASE}`, a build argument Shakedown passes.
     */
    dockerfile: z.string().min(1).optional(),
  })
  .refine((sandbox) => sandbox.profile !== "custom" || sandbox.dockerfile !== undefined, {
    message: 'the custom profile needs a dockerfile, e.g. dockerfile: "sandbox/Dockerfile"',
    path: ["dockerfile"],
  });
export type SandboxConfig = z.infer<typeof SandboxConfigSchema>;
