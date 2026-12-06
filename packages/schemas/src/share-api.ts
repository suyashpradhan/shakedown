import { z } from "zod";

// The share service's answers (ADR 0060). Objects aren't strict: a newer
// service may add fields, and an older CLI must still read the ones it knows.

/** A share id: 128 random bits as 26 lower-case base32 characters. */
export const SHARE_ID_PATTERN = /^[a-z2-7]{26}$/;

/** What every delete token starts with. */
export const DELETE_TOKEN_PREFIX = "sd_del_";

/** `201` from `POST /api/shares`. */
export const ShareUploadResponseSchema = z.object({
  schemaVersion: z.literal(1),
  ok: z.literal(true),
  id: z.string().regex(SHARE_ID_PATTERN),
  url: z.url({ protocol: /^https?$/ }),
  deleteToken: z
    .string()
    .startsWith(DELETE_TOKEN_PREFIX)
    .min(DELETE_TOKEN_PREFIX.length + 32),
  listed: z.boolean(),
  /** The bundle's size unpacked. */
  bytes: z.number().int().nonnegative(),
  /** The size that was sent, gzipped. */
  packedBytes: z.number().int().nonnegative(),
});
export type ShareUploadResponse = z.infer<typeof ShareUploadResponseSchema>;

/** Any failure from the share service. */
export const ShareApiErrorSchema = z.object({
  schemaVersion: z.literal(1),
  ok: z.literal(false),
  error: z.object({
    code: z.string(),
    message: z.string(),
    hint: z.string().optional(),
  }),
});
export type ShareApiError = z.infer<typeof ShareApiErrorSchema>;
