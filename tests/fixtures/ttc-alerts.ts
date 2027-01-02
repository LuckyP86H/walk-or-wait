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

/**
 * Sanitized GTFS-RT text-format fixture mimicking https://gtfsrt.ttc.ca/trips/subway?format=text.
 * Matches live TTC coverage: active trips for Lines 1, 2, 4, and 6; Line 5 Eglinton is omitted.
 */
export function buildTtcSubwayTextFixture(timestampSec: number): string {
  return `header {
  gtfs_realtime_version: "2.0"
  incrementality: FULL_DATASET
  timestamp: ${timestampSec}
}
entity {
  id: "1|N|train-101"
  trip_update {
    trip {
      trip_id: "trip-line1-101"
      route_id: "1"
    }
    vehicle {
      id: "veh-101"
    }
    stop_time_update {
      stop_sequence: 1
      arrival {
        time: ${timestampSec + 120}
      }
      stop_id: "14411"
    }
    stop_time_update {
      stop_sequence: 2
      arrival {
        time: ${timestampSec + 240}
      }
      stop_id: "14412"
    }
  }
}
entity {
  id: "2|E|train-202"
  trip_update {
    trip {
      trip_id: "trip-line2-202"
      route_id: "2"
    }
    vehicle {
      id: "veh-202"
    }
    stop_time_update {
      stop_sequence: 4
      arrival {
        time: ${timestampSec + 180}
      }
      stop_id: "14445"
    }
  }
}
entity {
  id: "4|W|train-404"
  trip_update {
    trip {
      trip_id: "trip-line4-404"
      route_id: "4"
    }
    stop_time_update {
      stop_sequence: 2
      arrival {
        time: ${timestampSec + 210}
      }
      stop_id: "14502"
    }
  }
}
entity {
  id: "6|E|train-606"
  trip_update {
    trip {
      trip_id: "trip-line6-606"
      route_id: "6"
    }
    stop_time_update {
      stop_sequence: 3
      arrival {
        time: ${timestampSec + 300}
      }
      stop_id: "14603"
    }
  }
}
`;
}
