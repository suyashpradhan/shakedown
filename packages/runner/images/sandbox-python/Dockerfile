# Shakedown's python profile (ADR 0075): the base sandbox plus Python 3, pip
# and uv. Everything that keeps a run safe (the proxy settings, the CA trust,
# OpenCode, the unprivileged user) comes from the base, passed in by tag.
ARG SHAKEDOWN_BASE
FROM ${SHAKEDOWN_BASE}

USER root

# Debian 12's Python 3.11. The proxy variables are cleared because the proxy
# doesn't exist at build time.
RUN HTTP_PROXY= HTTPS_PROXY= http_proxy= https_proxy= apt-get update \
 && HTTP_PROXY= HTTPS_PROXY= http_proxy= https_proxy= \
    apt-get install --yes --no-install-recommends python3 python3-pip python3-venv \
 && rm -rf /var/lib/apt/lists/*

# uv, pinned. pip brings its own CA bundle for this one download: the base
# trusts only the run's proxy CA, which doesn't exist yet.
RUN HTTP_PROXY= HTTPS_PROXY= http_proxy= https_proxy= \
    pip install --break-system-packages --no-cache-dir uv==0.13.13

# At run time, every HTTPS connection goes through the proxy and is signed by
# its CA, so Python's tools must trust that file instead of their own bundles:
#   SSL_CERT_FILE       Python's ssl module, httpx, uv
#   REQUESTS_CA_BUNDLE  requests (it uses certifi otherwise)
#   PIP_CERT            pip
# `pip install` works as the unprivileged user: Debian marks the system Python
# as managed by apt, so pip would refuse, and installs go to ~/.local instead.
ENV SSL_CERT_FILE=/opt/shakedown/proxy-ca.pem \
    REQUESTS_CA_BUNDLE=/opt/shakedown/proxy-ca.pem \
    PIP_CERT=/opt/shakedown/proxy-ca.pem \
    PIP_BREAK_SYSTEM_PACKAGES=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    UV_SYSTEM_CERTS=1 \
    PATH=/home/node/.local/bin:$PATH

USER node
