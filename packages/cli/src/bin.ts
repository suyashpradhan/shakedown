#!/usr/bin/env node
// Temporary entry point: proves the cli -> core -> schemas chain resolves at
// runtime. Step 0.5 replaces this with the commander-based CLI.
import { SCHEMA_VERSION, SHAKEDOWN_VERSION } from "@shakedown-dev/core";

process.stdout.write(`shakedown ${SHAKEDOWN_VERSION} (schema v${SCHEMA_VERSION})\n`);
