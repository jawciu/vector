import { createHash, timingSafeEqual } from "node:crypto";

/** Constant-time string comparison for shared secrets (webhook tokens, cron
 *  bearer). Hashing first makes the buffers equal length, so the comparison
 *  does not leak the secret's length either. Node runtime only. */
export function secretsMatch(provided: string | null | undefined, expected: string | null | undefined): boolean {
  if (typeof provided !== "string" || typeof expected !== "string" || expected.length === 0) return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
