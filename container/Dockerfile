# Shakedown as a container image (ADR 0076): no Node on the host. It drives
# the host's container engine through the mounted socket:
#
#   docker run --rm -it \
#     -v /var/run/docker.sock:/var/run/docker.sock \
#     -v "$PWD:/work" \
#     ghcr.io/suyashpradhan/shakedown check https://docs.example.com/
#
# Built from this repository (docker build -f container/Dockerfile .), so the
# image is exactly the commit it was built from.

FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
  && pnpm build \
  && pnpm --filter @shakedownhq/shakedown deploy --prod --legacy /opt/shakedown

# The docker command, to talk to the host's engine. Shakedown runs no engine of its own.
FROM docker:29.9.3-cli@sha256:5a7af0dcb0e46c803efe9b45371dd21cb500e5b4453250394ac6f06d49b6e6f1 AS docker

FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=build /opt/shakedown /opt/shakedown
RUN ln -s /opt/shakedown/dist/bin.js /usr/local/bin/shakedown && chmod +x /opt/shakedown/dist/bin.js
# SHAKEDOWN_IN_CONTAINER changes hints that only make sense on a host.
ENV NODE_ENV=production \
    SHAKEDOWN_IN_CONTAINER=1
LABEL org.opencontainers.image.title="Shakedown" \
      org.opencontainers.image.description="Sends coding agents through your docs, finds why they fail, and tests fixes." \
      org.opencontainers.image.source="https://github.com/suyashpradhan/shakedown" \
      org.opencontainers.image.licenses="Apache-2.0"
WORKDIR /work
ENTRYPOINT ["shakedown"]
CMD ["--help"]
