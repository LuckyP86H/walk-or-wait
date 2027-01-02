/**
 * Shared guards for keyless GTFS-RT feeds: a bloated or compromised upstream
 * must not blow Worker memory, and a poisoned header timestamp must not
 * crash Date handling or wedge the monotonic LKG cache forever.
 */

/** Hard cap for any single feed body (TTC textproto / YRT protobuf). */
export const MAX_FEED_BODY_BYTES = 2 * 1024 * 1024;

/** Feed header timestamps further than this into the future are rejected. */
export const MAX_FEED_FUTURE_SKEW_SEC = 120;
/** Feed header timestamps older than this are treated as absent/stale-poison. */
export const MAX_FEED_AGE_SEC = 24 * 60 * 60;

/**
 * Returns the timestamp when it is plausible relative to `nowSec`,
 * otherwise null (caller falls back to fetch time / rejects snapshot).
 */
export function plausibleFeedTimestampSec(
  tsSec: number | null | undefined,
  nowSec: number,
): number | null {
  if (tsSec === null || tsSec === undefined || !Number.isFinite(tsSec) || tsSec <= 0) {
    return null;
  }
  if (tsSec > nowSec + MAX_FEED_FUTURE_SKEW_SEC) {
    return null;
  }
  if (tsSec < nowSec - MAX_FEED_AGE_SEC) {
    return null;
  }
  return Math.floor(tsSec);
}

/** Safe ISO string for a feed timestamp; never throws on absurd values. */
export function feedTimestampIso(tsSec: number, nowSec: number): string {
  const plausible = plausibleFeedTimestampSec(tsSec, nowSec) ?? nowSec;
  return new Date(plausible * 1000).toISOString();
}

/**
 * Reads a response body with a hard byte cap. Returns null when the body
 * exceeds the cap (caller treats it as INVALID_RESPONSE / LKG fallback).
 */
export async function readBodyCapped(
  response: Response,
  maxBytes: number = MAX_FEED_BODY_BYTES,
): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return null;
  }
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    return buf.byteLength > maxBytes ? null : buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function readTextCapped(
  response: Response,
  maxBytes: number = MAX_FEED_BODY_BYTES,
): Promise<string | null> {
  const bytes = await readBodyCapped(response, maxBytes);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}
