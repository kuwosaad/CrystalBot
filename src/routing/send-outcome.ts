/**
 * Whether a failed `threads.send` is known not to have been accepted.
 *
 * Only a received HTTP 4xx answer proves BB refused the message before taking
 * it (408 is a timeout, so it doesn't count). A lost connection, a 5xx, a
 * timeout or an error without a status could have happened after BB accepted
 * the message, so callers must treat those as "delivery unconfirmed" and never
 * resend automatically. The SDK has no idempotent send or receipt lookup
 * (BB-CORE-REQUESTS.md), so this errs toward not duplicating work.
 */
export function rejectedBeforeAcceptance(error: unknown): boolean {
  const status = statusOf(error);
  return status !== null && status >= 400 && status < 500 && status !== 408;
}

function statusOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  for (const field of ["status", "statusCode"] as const) {
    const value = (error as Record<string, unknown>)[field];
    if (typeof value === "number") return value;
  }
  const match = /\bHTTP (\d{3})\b/.exec(error instanceof Error ? error.message : "");
  return match ? Number(match[1]) : null;
}
