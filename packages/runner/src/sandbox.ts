import { PROXY_HOSTNAME, PROXY_PORT } from "./proxy.js";

// Facts about the sandbox image (images/sandbox/Dockerfile). A test runs the
// image and checks each one, so the two can't drift apart.

/** The OpenCode version installed in the image. Recorded with each run. */
export const OPENCODE_VERSION = "1.19.6";

/** The unprivileged user the agent runs as (the base image's `node`). */
export const SANDBOX_USER = { name: "node", uid: 1000, gid: 1000 } as const;

/** The agent's working directory, owned by SANDBOX_USER. Task files go here. */
export const SANDBOX_WORKDIR = "/workspace";

/**
 * Where the runner copies the run's proxy CA certificate before starting the
 * sandbox. It is the only CA the sandbox trusts; without it, no HTTPS
 * connection verifies.
 */
export const SANDBOX_CA_CERT_PATH = "/opt/shakedown/proxy-ca.pem";

/** The proxy URL the image's HTTP(S)_PROXY variables point to. */
export const SANDBOX_PROXY_URL = `http://${PROXY_HOSTNAME}:${PROXY_PORT}`;
