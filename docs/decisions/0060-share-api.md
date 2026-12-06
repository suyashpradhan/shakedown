# 0060. The share API: what `shakedown share` talks to

- Status: accepted
- Date: 2026-12-06
- Builds on: [ADR 0058](0058-share-bundle.md) (the share bundle), [ADR 0059](0059-dashboard-share-mode.md) (share pages)

## Context

At the start of Phase 5 the user chose to keep the share service (upload API, storage, index) in a private repository, `shakedown-cloud`, on Cloudflare Workers and R2. The CLI that calls it, the bundle format and the pages stay here, open source. So the contract between them is recorded here: it's what step 5.5 builds against, and what anyone reading the CLI needs to know.

## Decision

### Requests

| Request | Answer |
|---|---|
| `POST /api/shares[?listed=true]`; body: the share bundle's JSON, gzipped (the bytes `share --dry-run` writes) | `201 {schemaVersion, ok: true, id, url, deleteToken, listed, bytes, packedBytes}` |
| `DELETE /api/shares/<id>`; `Authorization: Bearer <deleteToken>` | `204` |
| `GET /s/<id>/` | The share page: this repository's dashboard, its `index.html` naming `/s/<id>/bundle.json` |
| `GET /s/<id>/bundle.json` | The bundle as uploaded, `Content-Encoding: gzip` |

Unlisted is the default. `listed=true` submits the share to the public index. It's shown there only once the maintainer approves it, and only if its check has a Shakedown Score (added 2026-12-06 with the index; the service's ADR 0003).

### Errors

`{schemaVersion: 1, ok: false, error: {code, message, hint?}}`, the CLI's own JSON error shape:

| Status | Code | When |
|---|---|---|
| 400 | `INVALID_BUNDLE` | Not gzip, not JSON, or not a share bundle the service's copy of the schema accepts |
| 403 | `WRONG_TOKEN` | Delete with a missing or wrong token |
| 404 | `NOT_FOUND` | No such share, or it was deleted |
| 413 | `TOO_LARGE` | Over 5 MiB gzipped or 16 MiB unpacked |
| 429 | `RATE_LIMITED` | Over 10 uploads a minute from one address |
| 500 | `INTERNAL` | The service's own failure; the message gives nothing away |

### What the service promises

- Share ids are 128 random bits (26 base32 characters), so an unlisted link can't be guessed. Whoever has the link can read the share.
- The delete token (`sd_del_…`, 256 bits) is shown once, in the upload's answer. Only its hash is kept: lost, it can't be recovered.
- Shares stay until deleted.
- Pages send no referrer, a strict CSP, and `noindex` for unlisted shares.
- The service validates with the schema copied from a commit of this repository; it records which.

## Consequences

- A new bundle field needs the service synced and redeployed before a CLI that sends it is released, or uploads get 400.
- The limits are the service's, measured there: validating a 4 MB bundle takes about 30 ms of CPU, so it runs on Workers Paid.
- Step 5.5 builds the client: `shakedown share` sends the dry-run bytes gzipped, prints the link and the token, and maps these codes to exit codes.
