# Security policy

Shakedown runs untrusted code on purpose: coding agents following instructions from docs it doesn't control. It also handles your keys. So these count as security problems:

- a real key reaching the sandbox, a run record, a log, the dashboard or a share;
- the recording proxy sending a key to a host it isn't allowed for, or over plain HTTP;
- code in the sandbox reaching your machine, your files, or a network it shouldn't;
- a share that keeps something the redactor should have removed;
- anything that lets one user's share be changed or deleted by someone else.

## Reporting

**Please don't open a public issue.** Report it privately on GitHub: [Report a vulnerability](https://github.com/suyashpradhan/shakedown/security/advisories/new), from the repository's **Security** tab.

Include what you did, what happened, and the version (`shakedown --version`). Use made-up keys in anything you send; never a real one.

The maintainer aims to reply within 7 days, and to agree with you on when the problem is made public once a fix is out. Reporters are credited in the advisory unless they'd rather not be.

## Supported versions

Before 1.0, only the latest release gets fixes. Upgrade with:

```bash
npx @shakedownhq/shakedown@latest --version
```

How keys are kept out of the sandbox and the records is described in [ADR 0016](docs/decisions/0016-handling-secrets.md), and how shares are redacted in [ADR 0057](docs/decisions/0057-redactor.md).
