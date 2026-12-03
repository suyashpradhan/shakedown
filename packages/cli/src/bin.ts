#!/usr/bin/env node
import { run } from "./program.js";

// Set the exit code instead of calling process.exit(): Node then exits on its
// own once pending output has been written, so piped output is never cut off.
process.exitCode = await run(process.argv);
