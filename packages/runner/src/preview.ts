import type { TextPreview } from "@shakedown-dev/schemas";

/** Default size of output kept in a trajectory step. The full output stays in the raw events. */
export const DEFAULT_PREVIEW_BYTES = 4096;

/**
 * The first `maxBytes` bytes of `text`, cut at a character boundary so the
 * preview is valid UTF-8, with the real size kept in `totalBytes`.
 */
export function textPreview(text: string, maxBytes = DEFAULT_PREVIEW_BYTES): TextPreview {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) {
    return { text, totalBytes: bytes.length, truncated: false };
  }
  // UTF-8 continuation bytes look like 0b10xxxxxx. Cutting before one would
  // split a character, so step back to the byte that starts it.
  let end = maxBytes;
  while (end > 0 && ((bytes[end] ?? 0) & 0b1100_0000) === 0b1000_0000) end--;
  return {
    text: bytes.subarray(0, end).toString("utf8"),
    totalBytes: bytes.length,
    truncated: true,
  };
}
