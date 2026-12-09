# Shakedown's sandbox: where the coding agent runs (ADR 0019).
# Node 22 on Debian 12, pinned by digest (a multi-arch index: amd64 and arm64).
FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

# curl and git, because agents reach for them. ripgrep, because OpenCode's
# search tools need it and would otherwise try to download it from GitHub.
# Deliberately no ca-certificates package: see the trust store below.
RUN apt-get update \
 && apt-get install --yes --no-install-recommends curl git ripgrep \
 && rm -rf /var/lib/apt/lists/*

# OpenCode, pinned. npm versions are immutable, and the wrapper pins its
# per-platform binary packages to the same version. Keep in step with
# OPENCODE_VERSION in src/sandbox.ts (a test checks).
RUN npm install --global opencode-ai@1.19.6 \
 && npm cache clean --force

# Trust exactly one CA: the run's proxy CA, which the runner copies to
# /opt/shakedown/proxy-ca.pem before the container starts. Every HTTPS
# connection goes through the proxy, which signs every certificate with that
# CA, so public CAs would never be used. Until the file is there, nothing
# verifies, which fails closed.
#   /etc/ssl/certs/ca-certificates.crt  OpenSSL-based tools: curl, git
#   NODE_EXTRA_CA_CERTS                  Node and Bun (OpenCode is a Bun binary)
RUN mkdir -p /opt/shakedown /etc/ssl/certs /workspace \
 && ln -s /opt/shakedown/proxy-ca.pem /etc/ssl/certs/ca-certificates.crt \
 && chown node:node /workspace

# Sends agents that libraries create for themselves (Stripe's SDK, for one)
# through the proxy too; see the file. Owned by root, so the agent can't edit it.
COPY env-proxy.cjs /opt/shakedown/env-proxy.cjs
# Tunnels localhost:<port> to the proxy for the ports a run allows on the
# user's machine (ADR 0071). Started by the runner only when there are any.
COPY local-forward.cjs /opt/shakedown/local-forward.cjs

# The proxy is reachable as shakedown-proxy on the run's internal network.
# These variables make tools use it; the network is what enforces it (there
# is no other way out), so a tool that ignores them fails, it doesn't leak.
# Node's own fetch ignores proxy variables unless NODE_USE_ENV_PROXY is set,
# and agents a library creates ignore them even then: env-proxy.cjs covers those.
# curl reads only the lowercase http_proxy, hence both spellings.
# npm's audit, funding and update checks are turned off: the package registry
# is read-only (ADR 0075), and their POSTs would only add refused requests.
ENV NODE_EXTRA_CA_CERTS=/opt/shakedown/proxy-ca.pem \
    NODE_USE_ENV_PROXY=1 \
    NODE_OPTIONS="--require /opt/shakedown/env-proxy.cjs" \
    HTTP_PROXY=http://shakedown-proxy:8080 \
    HTTPS_PROXY=http://shakedown-proxy:8080 \
    http_proxy=http://shakedown-proxy:8080 \
    https_proxy=http://shakedown-proxy:8080 \
    NO_PROXY=localhost,127.0.0.1,::1 \
    no_proxy=localhost,127.0.0.1,::1 \
    npm_config_audit=false \
    npm_config_fund=false \
    npm_config_update_notifier=false \
    OPENCODE_DISABLE_AUTOUPDATE=1 \
    OPENCODE_DISABLE_LSP_DOWNLOAD=1 \
    OPENCODE_DISABLE_MODELS_FETCH=1 \
    OPENCODE_DISABLE_DEFAULT_PLUGINS=1

# The agent never runs as root.
USER node
WORKDIR /workspace

# OpenCode installs @opencode-ai/plugin into its config folder on every run,
# from npm. Already installed at the matching version, it doesn't reach the
# network: runs contact only the model provider (ADR 0021). The proxy
# variables are cleared because the proxy doesn't exist at build time.
RUN mkdir -p /home/node/.config/opencode \
 && cd /home/node/.config/opencode \
 && HTTP_PROXY= HTTPS_PROXY= http_proxy= https_proxy= NODE_EXTRA_CA_CERTS= \
    npm install --no-fund --no-audit @opencode-ai/plugin@1.19.6 \
 && npm cache clean --force
