# Shakedown's go profile (ADR 0075): the base sandbox plus Go. Everything that
# keeps a run safe (the proxy settings, the CA trust, OpenCode, the
# unprivileged user) comes from the base, passed in by tag.
ARG SHAKEDOWN_BASE

# Go from the official image, pinned by digest (a multi-arch index: amd64 and
# arm64). Copied rather than downloaded: the base trusts only the run's proxy
# CA, which doesn't exist at build time.
FROM golang:1.27.4-bookworm@sha256:ce59b41415e2524ae99926fe1f37ce48ba8c194dcbd2a56a65436cdcefa2bd34 AS go

FROM ${SHAKEDOWN_BASE}
COPY --from=go /usr/local/go /usr/local/go

# Modules come from proxy.golang.org and are checked against sum.golang.org,
# the profile's two allowed hosts (read-only). GOTOOLCHAIN=local stops Go from
# downloading a different toolchain when a go.mod asks for one. Go reads the
# proxy variables, and trusts /etc/ssl/certs/ca-certificates.crt, which is the
# run's proxy CA.
ENV PATH=/usr/local/go/bin:/home/node/go/bin:$PATH \
    GOTOOLCHAIN=local \
    GOFLAGS=-modcacherw \
    CGO_ENABLED=0
