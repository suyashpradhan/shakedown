---
"@shakedownhq/runner": minor
"@shakedownhq/core": minor
"@shakedownhq/cli": minor
---

`doctor` checks that Docker reaches every host a run needs (ADR 0071): agent models, keys' hosts, `allowHosts` and each task's docs and hosts. It runs from a container of the proxy image, so VPN and private DNS problems show up before a run is paid for. Each host that fails is a warning with a hint: the name doesn't resolve (check the spelling or connect the VPN), the port refuses, or nothing answers. Only names are looked up and connections opened: no request is sent and no key is used. The verdict line with warnings is now "Ready, with N warnings above."
