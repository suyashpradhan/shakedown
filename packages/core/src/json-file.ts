import { readFileSync } from "node:fs";
import { ShakedownError } from "@shakedown-dev/schemas";

/** What to do about a record Shakedown wrote that no longer parses. */
export const DAMAGED_FILE_HINT =
  "The file was edited or cut short. Restore it (from git or a backup), or run the command that wrote it again.";

/**
 * Reads a JSON file Shakedown wrote.
 *
 * @throws ShakedownError `RUN_UNREADABLE` when it isn't valid JSON; as readFileSync does otherwise
 */
export function readJsonFile(path: string): unknown {
  const text = readFileSync(path, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ShakedownError("RUN_UNREADABLE", `${path} is not valid JSON`, {
      cause: error,
      hint: DAMAGED_FILE_HINT,
    });
  }
}
