# 0061. `shakedown share` uploads; `shakedown unshare` deletes

- Status: accepted
- Date: 2026-12-06
- Builds on: [ADR 0058](0058-share-bundle.md) (the bundle), [ADR 0060](0060-share-api.md) (the service's API)

## Context

`share --dry-run` writes the redacted bundle for the user to read. This step sends it to the share service and handles what comes back: a link, and a delete token that's shown once. Uploading publishes the check to anyone who gets the link, and the user must be able to take it down later.

## Decision

The user chose four things:

1. **Ask before uploading.** The bundle is written and summarized first, then `Upload it to <service>, unlisted: anyone with the link can read it? [y/N]`. Only `y` or `yes` uploads. `--yes` skips the question. With no terminal (CI, a pipe) or with `--json`, `--yes` is required: there's no one to ask, and a question would land in the JSON.
2. **The delete token is printed and saved.** It goes to `.shakedown/shares/uploads/<shareId>.json`, mode 0600 in a 0700 folder, inside `.shakedown/` (git-ignored). It's saved before anything is printed, so a crash in between can't lose it. If saving fails, the link and token are still printed, with a warning to copy the token, and the command succeeds: the share exists either way (added in the 5.7 review).
3. **The service comes from `--server` or `SHAKEDOWN_SHARE_URL`**, with no default until one is deployed (step 5.7). With neither, `share` stops before building anything.
4. **`shakedown unshare <id or link>`** deletes a share. It uses the saved token unless `--token` is given, and asks `--server`, else the service it was shared to, else the link's own site, else `SHAKEDOWN_SHARE_URL`.

My calls, within those:

- **What's uploaded is the file that was written,** gzipped from the same bytes, so the preview is exactly what's sent. Checked against a real local Worker: the bundle it serves is byte-for-byte the preview file.
- **https only, except to this machine** (`localhost`, `127.0.0.1`, `[::1]`). A bundle and a token sent in the clear could be read or changed on the way. A URL with a user name or password is refused; only the origin is kept.
- **The answer is checked.** Only `201` counts as an upload; another success means something else answered. The body must match the contract's shape, and the link must be on the service's own origin. Redirects aren't followed.
- **The service's error message is shown as data:** one line, at most 300 characters, followed by its code. Hints for its known codes come from the CLI, not from the service.
- **Every failure talking to the service is `SHARE_FAILED`** (environment, exit 3), with the service's code in the message. The user's next step is the same for all of them: check the address or connection, or read the hint.
- **A share that's already gone counts as deleted** (exit 0, "was already gone"), and its saved record is removed. The user wanted it gone, and a stale record would otherwise fail forever. A wrong token fails and keeps the record.
- **`unshare` doesn't ask.** Naming the share is the decision, and it removes only the user's own share.
- **`--public`** asks for a listed share now. The index that lists it comes in 5.6.

## Alternatives considered

- **Upload straight away.** One mistyped command would publish a check.
- **Print the token only.** Safer on a shared machine, but a lost token means a share that can never be deleted.
- **Choose a default address now.** Nothing answers there yet, and a guessed name could end up owned by someone else.
- **`share --delete <id>`.** `share`'s argument would mean a check in one mode and a share in the other.

## Consequences

- Anyone who can read `.shakedown/shares/uploads/` can delete those shares, and nothing more. A token passed with `--token` lands in shell history.
- Until 5.7, sharing needs the address set by hand.
- Tested against the Worker running locally in `wrangler dev`, not a deployed one.
