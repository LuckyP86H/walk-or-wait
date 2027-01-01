/**
 * Sanitized GTFS-RT text-format fixtures mimicking https://gtfsrt.ttc.ca/alerts/all?format=text
 * plus known real-world GTA fault modes verified in docs/research/02-apis-and-data.md:
 *   1. Healthy multi-alert feed (subway Line 1 shuttle/severe + 504 surface delay + minor advisory)
 *   2. 0-entity flapping empty snapshot (observed ~17% live flap on gtfsrt.ttc.ca)
 *   3. HTML-on-200 error trap (observed on bustime.ttc.ca/gtfsrt/tripupdates)
 */

export function buildTtcAlertsTextFixture(timestampSec: number): string {
  return `header {
  gtfs_realtime_version: "2.0"
  incrementality: FULL_DATASET
  timestamp: ${timestampSec}
}
entity {
  id: "ttc-alert-line1-shuttle"
  alert {
    informed_entity {
      route_id: "1"
    }
    cause: TECHNICAL_PROBLEM
    effect: NO_SERVICE
    header_text {
      translation {
        text: "Line 1 Yonge-University: No subway service between St George and St Andrew; shuttle buses operating."
        language: "en"
      }
    }
  }
}
entity {
  id: "ttc-alert-504-delay"
  alert {
    informed_entity {
      route_id: "504"
    }
    cause: CONSTRUCTION
    effect: SIGNIFICANT_DELAYS
    header_text {
      translation {
        text: "504 King: Significant delays eastbound near Spadina Ave due to streetcar congestion."
        language: "en"
      }
    }
  }
}
entity {
  id: "ttc-alert-501-detour"
  alert {
    informed_entity {
      route_id: "501"
    }
    cause: CONSTRUCTION
    effect: DETOUR
    header_text {
      translation {
        text: "501 Queen: Detour via King St W between Spadina Ave and Church St."
        language: "en"
      }
    }
  }
}
entity {
  id: "ttc-alert-info-elevator"
  alert {
    informed_entity {
      route_id: "2"
    }
    cause: MAINTENANCE
    effect: ACCESSIBILITY_ISSUE
    header_text {
      translation {
        text: "Line 2 Bloor-Danforth: Elevator maintenance at Broadview Station."
        language: "en"
      }
    }
  }
}
`;
}

/**
 * 0-entity empty snapshot (header only — tests Anti-Flap LKG cache guard).
 */
export function buildTtcEmptyFlapFixture(timestampSec: number): string {
  return `header {
  gtfs_realtime_version: "2.0"
  incrementality: FULL_DATASET
  timestamp: ${timestampSec}
}
`;
}

/**
 * HTML-on-200 error trap mimicking misconfigured or degraded municipal proxy endpoints.
 */
export const TTC_HTML_TRAP_FIXTURE = `<!DOCTYPE html>
<html lang="en">
<head><title>Service Temporarily Unavailable</title></head>
<body><h1>TTC Real-Time Feed</h1><p>Endpoint not found or temporarily unavailable.</p></body>
</html>`;
