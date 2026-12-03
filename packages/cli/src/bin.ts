#!/usr/bin/env node
import { ExitCode } from "./exit-codes.js";
import { formatInternalError, run } from "./program.js";

// Set the exit code instead of calling process.exit(): Node then exits on its
// own once pending output has been written, so piped output is never cut off.
try {
  process.exitCode = await run(process.argv);
} catch (error) {
  // Anything reaching here is unexpected. Without this, Node would exit with 1,
  // which our contract reserves for "tasks failed".
  process.stderr.write(formatInternalError(error));
  process.exitCode = ExitCode.InternalError;
}
