import type {
  GraphEdge,
  LngLat,
  ParkingFinderOptions,
  ParkingShadeSlot,
  ParkingSpot,
  ShadeKind,
} from '@/types/geo';
import { haversineMeters, samplePolyline } from '@/core/geoMath';
import { buildShadowIndex, type PrecomputedObstacles } from '@/core/shadowEngine';
import type { RoutingGraph } from '@/core/graphBuilder';

const LEGAL_PARKING_HIGHWAYS = new Set([
  'residential',
  'tertiary',
  'tertiary_link',
  'secondary',
  'secondary_link',
  'living_street',
  'unclassified',
]);

function isShadedKind(kind: ShadeKind): boolean {
  return kind !== 'sun';
}

function buildRestOfDayMinutes(startDate: Date): number {
  const localHour = startDate.getHours() + startDate.getMinutes() / 60;
  // Assume practical daylight end around 20:00 (8 PM) local time, minimum 60 min
  const remaining = Math.round((20 - localHour) * 60);
  return Math.max(60, Math.min(remaining, 8 * 60));
}

function formatParkingLabel(
  currentShaded: boolean,
  futureShadePct: number,
  minutesUntilShade: number | null,
  staysShadedAfter: boolean
): { label: string; badgeKind: ParkingSpot['badgeKind'] } {
  if (currentShaded && staysShadedAfter) {
    return {
      label: 'Shaded now & stays shaded',
      badgeKind: 'now-and-stays',
    };
  }
  if (!currentShaded && minutesUntilShade !== null && staysShadedAfter) {
    return {
      label: `Sunny now → Shade in ${minutesUntilShade} min`,
      badgeKind: 'soon-and-stays',
    };
  }
  if (futureShadePct >= 65) {
    return {
      label: `Mostly shaded (${Math.round(futureShadePct)}%)`,
      badgeKind: 'mostly-shaded',
    };
  }
  if (minutesUntilShade !== null && !currentShaded) {
    return {
      label: `Shade starts in ${minutesUntilShade} min (${Math.round(futureShadePct)}%)`,
      badgeKind: 'partial',
    };
  }
  return {
    label: `Partial shade (${Math.round(futureShadePct)}%)`,
    badgeKind: 'partial',
  };
}

/**
 * Pure scoring helper for unit tests and ranking: evaluates a spot's timeline
 * of shade states and returns metrics, label, and ranking score.
 */
export function scoreParkingTimeline(
  timeline: ParkingShadeSlot[],
  walkDistM: number
): Pick<
  ParkingSpot,
  | 'currentShaded'
  | 'futureShadePct'
  | 'minutesUntilShade'
  | 'staysShadedAfter'
  | 'label'
  | 'badgeKind'
  | 'score'
> {
  if (timeline.length === 0) {
    return {
      currentShaded: false,
      futureShadePct: 0,
      minutesUntilShade: null,
      staysShadedAfter: false,
      label: 'No shade data',
      badgeKind: 'partial',
      score: 0,
    };
  }

  const currentShaded = timeline[0].isShaded;
  const shadedCount = timeline.filter((s) => s.isShaded).length;
  const futureShadePct = (shadedCount / timeline.length) * 100;

  let firstShadeIdx = -1;
  for (let i = 0; i < timeline.length; i++) {
    if (timeline[i].isShaded) {
      firstShadeIdx = i;
      break;
    }
  }
  const minutesUntilShade = firstShadeIdx >= 0 ? timeline[firstShadeIdx].offsetMin : null;

  const staysShadedAfter =
    firstShadeIdx >= 0 && timeline.slice(firstShadeIdx).every((s) => s.isShaded);

  const { label, badgeKind } = formatParkingLabel(
    currentShaded,
    futureShadePct,
    minutesUntilShade,
    staysShadedAfter
  );

  // Heavy weight on future cumulative shade, strong bonus for staying shaded,
  // mild penalty for walking distance.
  const stayBonus = staysShadedAfter ? 18 : 0;
  const walkPenalty = Math.min(28, walkDistM * 0.06);
  const score = futureShadePct + stayBonus - walkPenalty;

  return {
    currentShaded,
    futureShadePct,
    minutesUntilShade,
    staysShadedAfter,
    label,
    badgeKind,
    score,
  };
}

/**
 * Finds candidate on-street parking spots near `destination` and simulates
 * shade across the upcoming stay duration window.
 */
export function findShadedParkingSpots(
  graph: RoutingGraph,
  obstacles: PrecomputedObstacles,
  destination: LngLat,
  startDate: Date,
  cloudCoverPct: number,
  options: ParkingFinderOptions
): ParkingSpot[] {
  const radiusM = options.radiusM || 250;
  const stepMin = options.stepMin || 15;
  const maxResults = options.maxResults || 10;
  const totalMin = options.durationMin > 0 ? options.durationMin : buildRestOfDayMinutes(startDate);

  const timeSlots: Array<{ offsetMin: number; date: Date; index: ReturnType<typeof buildShadowIndex>['index'] }> = [];
  for (let offsetMin = 0; offsetMin <= totalMin; offsetMin += stepMin) {
    const d = new Date(startDate.getTime() + offsetMin * 60_000);
    const { index } = buildShadowIndex(obstacles, d, cloudCoverPct);
    timeSlots.push({ offsetMin, date: d, index });
  }

  // Gather legal on-street parking edges within radius (deduplicate :f/:r pairs)
  const seenKeys = new Set<string>();
  const candidates: Array<{
    id: string;
    edge: GraphEdge;
    coord: LngLat;
    segmentCoords: LngLat[];
    walkDistM: number;
  }> = [];

  for (const edge of graph.edges.values()) {
    if (edge.kind === 'crossing' || edge.kind === 'connector' || edge.kind === 'steps' || edge.kind === 'cycleway') {
      continue;
    }
    if (!LEGAL_PARKING_HIGHWAYS.has(edge.highway)) continue;
    // Deduplicate bidirectional duplicates (:f vs :r)
    const baseKey = edge.id.replace(/:[fr]$/, '');
    if (seenKeys.has(baseKey)) continue;
    seenKeys.add(baseKey);

    const samples = samplePolyline(edge.coords, 28);
    if (samples.length === 0) continue;

    // Pick sample(s) within radiusM, at most 2 per edge to ensure variety
    let pickedForEdge = 0;
    for (let i = 0; i < samples.length && pickedForEdge < 2; i++) {
      const s = samples[i];
      const dist = haversineMeters(s.coord, destination);
      if (dist <= radiusM) {
        candidates.push({
          id: `park:${baseKey}:${i}`,
          edge,
          coord: s.coord,
          segmentCoords: [s.segStart, s.segEnd],
          walkDistM: dist,
        });
        pickedForEdge++;
      }
    }
  }

  const results: ParkingSpot[] = candidates.map((c) => {
    const timeline: ParkingShadeSlot[] = timeSlots.map((slot) => {
      const shade = slot.index.queryLngLatShade(c.coord);
      return {
        offsetMin: slot.offsetMin,
        isoTime: slot.date.toISOString(),
        shade,
        isShaded: isShadedKind(shade),
      };
    });

    const scored = scoreParkingTimeline(timeline, c.walkDistM);
    return {
      id: c.id,
      roadName: c.edge.roadName || 'Neighborhood street',
      highway: c.edge.highway,
      sideOfRoad: c.edge.sideOfRoad,
      compassSide: c.edge.compassSide,
      coord: c.coord,
      segmentCoords: c.segmentCoords,
      walkDistM: c.walkDistM,
      ...scored,
      timeline,
    };
  });

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, maxResults);
}
