/**
 * Sanitized GTFS-RT v2.0 binary protobuf wire-format fixtures for YRT / VIVA ServiceAlerts
 * (https://rtu.york.ca/gtfsrealtime/ServiceAlerts), built with zero external dependencies.
 *
 * Covers:
 *   1. Healthy binary FeedMessage with Viva Blue ("601") major delay + YRT Route 99 minor detour
 *   2. 0-entity empty flap FeedMessage (tests 90s Anti-Flap LKG cache guard)
 *   3. HTML-on-200 error trap payload
 */

const UTF8_ENCODER = new TextEncoder();

function encodeVarint(value: number): number[] {
  const bytes: number[] = [];
  let remaining = value;
  while (remaining >= 0x80) {
    bytes.push((remaining % 0x80) | 0x80);
    remaining = Math.floor(remaining / 0x80);
  }
  bytes.push(remaining & 0x7f);
  return bytes;
}

function encodeTag(fieldNumber: number, wireType: number): number[] {
  return encodeVarint(fieldNumber * 8 + wireType);
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function encodeLengthDelimited(fieldNumber: number, payload: Uint8Array): Uint8Array {
  const tag = new Uint8Array(encodeTag(fieldNumber, 2));
  const length = new Uint8Array(encodeVarint(payload.byteLength));
  return concatBytes([tag, length, payload]);
}

function encodeStringField(fieldNumber: number, value: string): Uint8Array {
  return encodeLengthDelimited(fieldNumber, UTF8_ENCODER.encode(value));
}

function encodeVarintField(fieldNumber: number, value: number): Uint8Array {
  return new Uint8Array([...encodeTag(fieldNumber, 0), ...encodeVarint(value)]);
}

function encodeTranslatedString(text: string, language = "en"): Uint8Array {
  const translation = concatBytes([encodeStringField(1, text), encodeStringField(2, language)]);
  return encodeLengthDelimited(1, translation);
}

function encodeEntitySelector(routeId: string): Uint8Array {
  return encodeStringField(2, routeId);
}

function encodeAlertEntity(params: {
  id: string;
  routes: readonly string[];
  effectCode: number;
  headline: string;
}): Uint8Array {
  const alertParts: Uint8Array[] = [
    ...params.routes.map((routeId) => encodeLengthDelimited(5, encodeEntitySelector(routeId))),
    encodeVarintField(7, params.effectCode),
    encodeLengthDelimited(10, encodeTranslatedString(params.headline, "en")),
  ];
  const alertBytes = concatBytes(alertParts);

  return concatBytes([encodeStringField(1, params.id), encodeLengthDelimited(5, alertBytes)]);
}

function encodeFeedHeader(timestampSec: number): Uint8Array {
  return concatBytes([
    encodeStringField(1, "2.0"),
    encodeVarintField(2, 0), // FULL_DATASET
    encodeVarintField(3, timestampSec),
  ]);
}

/**
 * Valid GTFS-RT v2.0 binary FeedMessage with 2 active YRT/VIVA alerts:
 * - Viva Blue (route_id "601"): SIGNIFICANT_DELAYS (effect=3 -> major, agency="VIVA")
 * - YRT Route 99 (route_id "99"): DETOUR (effect=4 -> minor, agency="YRT")
 */
export function buildYrtAlertsBinaryFixture(timestampSec: number): Uint8Array {
  const header = encodeLengthDelimited(1, encodeFeedHeader(timestampSec));
  const vivaBlueEntity = encodeLengthDelimited(
    2,
    encodeAlertEntity({
      id: "yrt-alert-viva-blue-delay",
      routes: ["601"],
      effectCode: 3, // SIGNIFICANT_DELAYS
      headline: "Viva Blue: Significant delays northbound on Yonge St near Highway 7.",
    }),
  );
  const yrt99Entity = encodeLengthDelimited(
    2,
    encodeAlertEntity({
      id: "yrt-alert-route-99-detour",
      routes: ["99"],
      effectCode: 4, // DETOUR
      headline: "Route 99 Yonge: Temporary detour via Centre St due to roadwork.",
    }),
  );

  return concatBytes([header, vivaBlueEntity, yrt99Entity]);
}

/**
 * Valid GTFS-RT v2.0 header-only 0-entity binary snapshot (tests 90s Anti-Flap LKG guard).
 */
export function buildYrtEmptyFlapBinaryFixture(timestampSec: number): Uint8Array {
  return encodeLengthDelimited(1, encodeFeedHeader(timestampSec));
}

/**
 * HTML-on-200 error trap payload encoded as raw bytes.
 */
export const YRT_HTML_TRAP_BYTES = UTF8_ENCODER.encode(
  "<!DOCTYPE html><html><head><title>YRT Maintenance</title></head><body>Feed unavailable</body></html>",
);
