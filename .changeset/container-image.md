---
"@shakedownhq/shakedown": minor
"@shakedownhq/runner": minor
---

A container image, `ghcr.io/suyashpradhan/shakedown`, runs Shakedown with only Docker on the host, through the mounted Docker socket. It's released with each version. Inside the image, an unreachable Docker engine now says to mount the socket.
