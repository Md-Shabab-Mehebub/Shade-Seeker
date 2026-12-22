import type {
  ColoredSegment,
  GraphEdge,
  LngLat,
  RouteInstruction,
  RouteOption,
  ShadeKind,
  ShadePreferences,
  ThermalSummary,
  TravelMode,
} from '@/types/geo';
import { angleDiffDegrees, samplePolyline } from '@/core/geoMath';
import { estimateRouteFeelsLikeC } from '@/core/thermal';
import type { RoutingGraph } from '@/core/graphBuilder';
import { findNearestRoutableNode } from '@/core/graphBuilder';
import type { ShadowSpatialIndex } from '@/core/shadowEngine';

export interface EdgeShadeEvaluation {
  edgeId: string;
  sunFrac: number;
  treeFrac: number;
  buildingFrac: number; // building-only OR covered
  bothFrac: number;
  shadedFrac: number;
  segments: ColoredSegment[];
}

export function getModeSpeedMps(mode: TravelMode): number {
  return mode === 'bike' ? 4.5 : 1.35; // 16.2 km/h cycling, 4.86 km/h walking
}

export function getModeCrossingPenaltySec(mode: TravelMode, highway: string): number {
  const isMajor = highway.startsWith('primary') || highway.startsWith('secondary');
  if (mode === 'bike') {
    return isMajor ? 18 : 11;
  }
  return isMajor ? 13 : 7;
}

/** Evaluate shade composition and fine-grained colored map segments for one edge */
export function evaluateEdgeShade(
  edge: GraphEdge,
  shadowIndex: ShadowSpatialIndex,
  stepM = 6.0
): EdgeShadeEvaluation {
  if (edge.isCovered) {
    const segs: ColoredSegment[] = [];
    for (let i = 1; i < edge.coords.length; i++) {
      segs.push({ coords: [edge.coords[i - 1], edge.coords[i]], shade: 'building' });
    }
    return {
      edgeId: edge.id,
      sunFrac: 0,
      treeFrac: 0,
      buildingFrac: 1,
      bothFrac: 0,
      shadedFrac: 1,
      segments: segs,
    };
  }

  if (shadowIndex.sun.isNight) {
    const segs: ColoredSegment[] = [];
    for (let i = 1; i < edge.coords.length; i++) {
      segs.push({ coords: [edge.coords[i - 1], edge.coords[i]], shade: 'building' });
    }
    return {
      edgeId: edge.id,
      sunFrac: 0,
      treeFrac: 0,
      buildingFrac: 1,
      bothFrac: 0,
      shadedFrac: 1,
      segments: segs,
    };
  }

  const samples = samplePolyline(edge.coords, stepM);
  if (samples.length === 0) {
    return {
      edgeId: edge.id,
      sunFrac: 1,
      treeFrac: 0,
      buildingFrac: 0,
      bothFrac: 0,
      shadedFrac: 0,
      segments: [],
    };
  }

  let totalW = 0;
  let sunW = 0;
  let treeW = 0;
  let bldgW = 0;
  let bothW = 0;
  const segments: ColoredSegment[] = [];

  for (const s of samples) {
    const kind = shadowIndex.queryLngLatShade(s.coord);
    totalW += s.weightM;
    if (kind === 'sun') sunW += s.weightM;
    else if (kind === 'tree') treeW += s.weightM;
    else if (kind === 'building') bldgW += s.weightM;
    else bothW += s.weightM;

    const prev = segments[segments.length - 1];
    if (prev && prev.shade === kind) {
      prev.coords.push(s.segEnd);
    } else {
      segments.push({ coords: [s.segStart, s.segEnd], shade: kind });
    }
  }

  const denom = Math.max(totalW, 1e-6);
  return {
    edgeId: edge.id,
    sunFrac: sunW / denom,
    treeFrac: treeW / denom,
    buildingFrac: bldgW / denom,
    bothFrac: bothW / denom,
    shadedFrac: (treeW + bldgW + bothW) / denom,
    segments,
  };
}

/** Minimal binary min-heap for fast A* open set */
class MinHeap {
  private items: Array<{ id: string; f: number }> = [];

  get size(): number {
    return this.items.length;
  }

  push(id: string, f: number): void {
    this.items.push({ id, f });
    this.bubbleUp(this.items.length - 1);
  }

  pop(): { id: string; f: number } | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(i: number): void {
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.items[i].f >= this.items[parent].f) break;
      const tmp = this.items[i];
      this.items[i] = this.items[parent];
      this.items[parent] = tmp;
      i = parent;
    }
  }

  private sinkDown(i: number): void {
    const n = this.items.length;
    while (true) {
      let smallest = i;
      const l = i * 2 + 1;
      const r = i * 2 + 2;
      if (l < n && this.items[l].f < this.items[smallest].f) smallest = l;
      if (r < n && this.items[r].f < this.items[smallest].f) smallest = r;
      if (smallest === i) break;
      const tmp = this.items[i];
      this.items[i] = this.items[smallest];
      this.items[smallest] = tmp;
      i = smallest;
    }
  }
}

export interface RouteEvalContext {
  shadowIndices: Array<{ offsetSec: number; index: ShadowSpatialIndex }>;
  edgeShadeCache: Map<string, EdgeShadeEvaluation>;
  thermal: ThermalSummary;
  originName: string;
  destName: string;
}

/**
 * Strictly admissible edge cost function: multiplier is ALWAYS >= 1.0,
 * guaranteeing A* optimality with Euclidean heuristic h(u) = dist / maxSpeed.
 */
export function computeEdgeCostSec(
  edge: GraphEdge,
  shade: EdgeShadeEvaluation,
  solarFactor: number,
  wShade: number,
  prefs: ShadePreferences
): number {
  const speed = getModeSpeedMps(prefs.mode);
  const baseTimeSec = edge.lengthM / speed;
  const crossingPenalty =
    edge.kind === 'crossing'
      ? getModeCrossingPenaltySec(prefs.mode, edge.highway)
      : edge.kind === 'connector'
        ? getModeCrossingPenaltySec(prefs.mode, edge.highway) * 0.65
        : 0;

  // Steps mild penalty for pedestrians
  const stepsPenalty = edge.kind === 'steps' ? 4.0 : 0;

  // Dedicated bikeway & Bike-Friendly road-class preference (strictly >= 1.0 for A* admissibility)
  let bikeFacilityPenalty = 1.0;
  if (prefs.mode === 'bike') {
    if (prefs.bikeFriendly) {
      if (edge.kind === 'cycleway') bikeFacilityPenalty = 1.0;
      else if (edge.highway === 'path') bikeFacilityPenalty = 1.0;
      else if (edge.highway === 'living_street' || edge.highway === 'pedestrian') bikeFacilityPenalty = 1.05;
      else if (edge.highway === 'residential' || edge.highway === 'unclassified') bikeFacilityPenalty = 1.1;
      else if (edge.highway.startsWith('tertiary')) bikeFacilityPenalty = 1.25;
      else if (edge.highway === 'service') bikeFacilityPenalty = 1.45;
      else if (edge.highway.startsWith('secondary')) bikeFacilityPenalty = 1.85;
      else if (edge.highway.startsWith('primary')) bikeFacilityPenalty = 2.6;
    } else if ((edge.kind === 'sidewalk' || edge.kind === 'road') && edge.highway.startsWith('primary')) {
      bikeFacilityPenalty = 1.18;
    }
  }

  // Explicit Left / Right side preference
  let sideBias = 1.0;
  if (
    prefs.sidePreference !== 'auto' &&
    edge.sideOfRoad !== 'center' &&
    edge.sideOfRoad !== 'dedicated'
  ) {
    sideBias = edge.sideOfRoad === prefs.sidePreference ? 1.0 : 1.45;
  }

  // Shade source preference (All vs Prioritize Trees vs Buildings OK)
  const treeWeight =
    prefs.shadeSource === 'trees' ? 1.0 : prefs.shadeSource === 'buildings' ? 0.88 : 1.0;
  const bldgWeight =
    prefs.shadeSource === 'trees' ? 0.62 : prefs.shadeSource === 'buildings' ? 1.0 : 0.9;

  const effectiveShade = Math.min(
    1,
    (shade.treeFrac + shade.bothFrac) * treeWeight + shade.buildingFrac * bldgWeight
  );
  const sunExposure = Math.max(0, 1 - effectiveShade);

  // Sun penalty scales smoothly from 1.0 (fully shaded) up to 1.0 + 2.6 * wShade * solarFactor (full sun)
  const sunPenaltyMultiplier = 1.0 + wShade * 2.6 * solarFactor * sunExposure;

  return baseTimeSec * sunPenaltyMultiplier * sideBias * bikeFacilityPenalty + crossingPenalty + stepsPenalty;
}

function getShadeForTime(
  edge: GraphEdge,
  elapsedSec: number,
  ctx: RouteEvalContext
): { evalData: EdgeShadeEvaluation; solarFactor: number } {
  const buckets = ctx.shadowIndices;
  let chosen = buckets[0];
  if (buckets.length > 1) {
    for (let i = buckets.length - 1; i >= 0; i--) {
      if (elapsedSec >= buckets[i].offsetSec) {
        chosen = buckets[i];
        break;
      }
    }
  }

  const cacheKey = `${chosen.offsetSec}:${edge.id}`;
  let ev = ctx.edgeShadeCache.get(cacheKey);
  if (!ev) {
    ev = evaluateEdgeShade(edge, chosen.index);
    ctx.edgeShadeCache.set(cacheKey, ev);
  }
  return { evalData: ev, solarFactor: chosen.index.sun.solarFactor };
}

interface RawPathResult {
  edgeIds: string[];
  elapsedSec: number;
}

function runAStar(
  graph: RoutingGraph,
  startId: string,
  goalId: string,
  wShade: number,
  prefs: ShadePreferences,
  ctx: RouteEvalContext
): RawPathResult | null {
  const goalNode = graph.nodes.get(goalId);
  if (!goalNode) return null;
  const maxSpeed = getModeSpeedMps(prefs.mode);

  const gScore = new Map<string, number>();
  const timeAt = new Map<string, number>();
  const cameFrom = new Map<string, { prevNode: string; edgeId: string }>();
  const closed = new Set<string>();
  const open = new MinHeap();

  gScore.set(startId, 0);
  timeAt.set(startId, 0);
  const startNode = graph.nodes.get(startId)!;
  const h0 = Math.hypot(goalNode.local[0] - startNode.local[0], goalNode.local[1] - startNode.local[1]) / maxSpeed;
  open.push(startId, h0);

  let iterations = 0;
  const maxIterations = 60_000;

  while (open.size > 0 && iterations++ < maxIterations) {
    const current = open.pop()!;
    if (closed.has(current.id)) continue;
    if (current.id === goalId) {
      // Reconstruct
      const edgeIds: string[] = [];
      let cur = goalId;
      while (cur !== startId) {
        const back = cameFrom.get(cur);
        if (!back) break;
        edgeIds.push(back.edgeId);
        cur = back.prevNode;
      }
      edgeIds.reverse();
      return { edgeIds, elapsedSec: timeAt.get(goalId) ?? 0 };
    }
    closed.add(current.id);

    const curG = gScore.get(current.id) ?? Infinity;
    const curTime = timeAt.get(current.id) ?? 0;
    const outEdges = graph.adj.get(current.id);
    if (!outEdges) continue;

    for (let i = 0; i < outEdges.length; i++) {
      const edge = graph.edges.get(outEdges[i]);
      if (!edge) continue;
      if (prefs.mode === 'walk' && !edge.walkAllowed) continue;
      if (prefs.mode === 'bike' && !edge.bikeAllowed) continue;
      if (closed.has(edge.to)) continue;

      const { evalData, solarFactor } = getShadeForTime(edge, curTime, ctx);
      const stepCost = computeEdgeCostSec(edge, evalData, solarFactor, wShade, prefs);
      const tentativeG = curG + stepCost;

      if (tentativeG < (gScore.get(edge.to) ?? Infinity)) {
        gScore.set(edge.to, tentativeG);
        const crossSec =
          edge.kind === 'crossing' ? getModeCrossingPenaltySec(prefs.mode, edge.highway) * 0.6 : 0;
        timeAt.set(edge.to, curTime + edge.lengthM / maxSpeed + crossSec);
        cameFrom.set(edge.to, { prevNode: current.id, edgeId: edge.id });
        const nextNode = graph.nodes.get(edge.to)!;
        const h =
          Math.hypot(goalNode.local[0] - nextNode.local[0], goalNode.local[1] - nextNode.local[1]) /
          maxSpeed;
        open.push(edge.to, tentativeG + h);
      }
    }
  }

  return null;
}

function buildInstructions(
  graph: RoutingGraph,
  edgeIds: string[],
  edgeEvals: EdgeShadeEvaluation[],
  prefs: ShadePreferences,
  originName: string,
  destName: string
): RouteInstruction[] {
  const modeVerb = prefs.mode === 'bike' ? 'Ride' : 'Walk';
  const speed = getModeSpeedMps(prefs.mode);
  const rawSteps: Array<{
    edge: GraphEdge;
    evalData: EdgeShadeEvaluation;
  }> = [];

  for (let i = 0; i < edgeIds.length; i++) {
    const edge = graph.edges.get(edgeIds[i]);
    if (!edge) continue;
    // Skip tiny invisible junction connectors from turn list while keeping crossings & real edges
    if (edge.kind === 'connector' && edge.lengthM < 12) continue;
    rawSteps.push({ edge, evalData: edgeEvals[i] });
  }

  if (rawSteps.length === 0) return [];

  const instructions: RouteInstruction[] = [];
  instructions.push({
    id: 'inst:depart',
    kind: 'depart',
    text: `Start from ${originName}`,
    roadName: rawSteps[0].edge.roadName,
    sideLabel: rawSteps[0].edge.compassSide,
    sideOfRoad: rawSteps[0].edge.sideOfRoad,
    distanceM: 0,
    durationSec: 0,
    shadePct: Math.round(rawSteps[0].evalData.shadedFrac * 100),
    dominantShade: dominantShadeKind(rawSteps[0].evalData),
    coord: rawSteps[0].edge.coords[0],
    bearingDeg: rawSteps[0].edge.bearingDeg,
  });

  // Group consecutive edges sharing same roadName & sideOfRoad
  let i = 0;
  let stepIdx = 0;
  while (i < rawSteps.length) {
    const first = rawSteps[i];
    if (first.edge.kind === 'crossing') {
      const nextReal = rawSteps[i + 1];
      if (nextReal && nextReal.edge.sideOfRoad !== 'center') {
        const nextShade = Math.round(nextReal.evalData.shadedFrac * 100);
        const sideText =
          nextReal.edge.sideOfRoad === 'left' || nextReal.edge.sideOfRoad === 'right'
            ? `${nextReal.edge.sideOfRoad.toUpperCase()} (${nextReal.edge.compassSide})`
            : nextReal.edge.compassSide;
        const crossLabel =
          first.edge.roadName.toLowerCase() === 'crosswalk'
            ? 'Cross at crosswalk'
            : `Cross ${first.edge.roadName}`;
        instructions.push({
          id: `inst:${stepIdx++}`,
          kind: 'cross-side',
          text: `${crossLabel} to the ${sideText} — ${nextShade}% shaded`,
          roadName: first.edge.roadName,
          sideLabel: nextReal.edge.compassSide,
          sideOfRoad: nextReal.edge.sideOfRoad,
          distanceM: first.edge.lengthM,
          durationSec: first.edge.lengthM / speed + getModeCrossingPenaltySec(prefs.mode, first.edge.highway) * 0.5,
          shadePct: nextShade,
          dominantShade: dominantShadeKind(nextReal.evalData),
          coord: first.edge.coords[0],
          bearingDeg: first.edge.bearingDeg,
        });
      }
      i++;
      continue;
    }

    let distM = first.edge.lengthM;
    let treeSum = (first.evalData.treeFrac + first.evalData.bothFrac) * first.edge.lengthM;
    let bldgSum = first.evalData.buildingFrac * first.edge.lengthM;
    let shadedSum = first.evalData.shadedFrac * first.edge.lengthM;
    let j = i + 1;
    while (
      j < rawSteps.length &&
      rawSteps[j].edge.kind !== 'crossing' &&
      rawSteps[j].edge.roadName === first.edge.roadName &&
      rawSteps[j].edge.sideOfRoad === first.edge.sideOfRoad
    ) {
      const s = rawSteps[j];
      distM += s.edge.lengthM;
      treeSum += (s.evalData.treeFrac + s.evalData.bothFrac) * s.edge.lengthM;
      bldgSum += s.evalData.buildingFrac * s.edge.lengthM;
      shadedSum += s.evalData.shadedFrac * s.edge.lengthM;
      j++;
    }

    const prevInst = instructions[instructions.length - 1];
    const shadePct = Math.round((shadedSum / Math.max(distM, 1)) * 100);
    const domShade: ShadeKind =
      shadePct < 20 ? 'sun' : treeSum >= bldgSum ? 'tree' : 'building';
    const shadeNote =
      shadePct >= 80
        ? domShade === 'tree'
          ? `${shadePct}% tree shade`
          : `${shadePct}% building shade`
        : shadePct >= 35
          ? `${shadePct}% shaded`
          : `${100 - shadePct}% direct sun`;

    const sideText =
      first.edge.sideOfRoad === 'left' || first.edge.sideOfRoad === 'right'
        ? `on ${first.edge.compassSide}`
        : first.edge.sideOfRoad === 'dedicated'
          ? `on ${first.edge.compassSide.toLowerCase()}`
          : '';

    let turnKind: RouteInstruction['kind'] = 'continue';
    let prefix = modeVerb;
    if (instructions.length > 1 && prevInst.kind !== 'cross-side') {
      const diff = angleDiffDegrees(prevInst.bearingDeg, first.edge.bearingDeg);
      if (diff > 32) {
        turnKind = 'turn-right';
        prefix = 'Turn right';
      } else if (diff < -32) {
        turnKind = 'turn-left';
        prefix = 'Turn left';
      }
    }

    const text =
      turnKind === 'continue'
        ? `${modeVerb} ${sideText ? `${sideText} of ` : 'along '}${first.edge.roadName} · ${shadeNote}`
        : `${prefix} onto ${first.edge.roadName}${sideText ? ` (${first.edge.compassSide})` : ''} · ${shadeNote}`;

    instructions.push({
      id: `inst:${stepIdx++}`,
      kind: turnKind,
      text,
      roadName: first.edge.roadName,
      sideLabel: first.edge.compassSide,
      sideOfRoad: first.edge.sideOfRoad,
      distanceM: distM,
      durationSec: distM / speed,
      shadePct,
      dominantShade: domShade,
      coord: first.edge.coords[0],
      bearingDeg: first.edge.bearingDeg,
    });

    i = j;
  }

  const lastEdge = rawSteps[rawSteps.length - 1].edge;
  instructions.push({
    id: 'inst:arrive',
    kind: 'arrive',
    text: `Arrive at ${destName}`,
    roadName: lastEdge.roadName,
    sideLabel: lastEdge.compassSide,
    sideOfRoad: lastEdge.sideOfRoad,
    distanceM: 0,
    durationSec: 0,
    shadePct: 0,
    dominantShade: 'sun',
    coord: lastEdge.coords[lastEdge.coords.length - 1],
    bearingDeg: lastEdge.bearingDeg,
  });

  return instructions;
}

function dominantShadeKind(ev: EdgeShadeEvaluation): ShadeKind {
  if (ev.shadedFrac < 0.25) return 'sun';
  if (ev.treeFrac + ev.bothFrac >= ev.buildingFrac) return 'tree';
  return 'building';
}

function buildRouteOption(
  id: RouteOption['id'],
  label: string,
  subtitle: string,
  graph: RoutingGraph,
  raw: RawPathResult,
  prefs: ShadePreferences,
  ctx: RouteEvalContext,
  fastestRef?: { distanceM: number; durationSec: number; estFeelsLikeC: number }
): RouteOption {
  const speed = getModeSpeedMps(prefs.mode);
  let distanceM = 0;
  let crossingSec = 0;
  let crossingsCount = 0;
  let sunM = 0;
  let treeM = 0;
  let bldgM = 0;
  let elapsed = 0;

  const coords: LngLat[] = [];
  const segments: ColoredSegment[] = [];
  const edgeEvals: EdgeShadeEvaluation[] = [];

  for (const eid of raw.edgeIds) {
    const edge = graph.edges.get(eid)!;
    const { evalData } = getShadeForTime(edge, elapsed, ctx);
    edgeEvals.push(evalData);

    distanceM += edge.lengthM;
    sunM += evalData.sunFrac * edge.lengthM;
    treeM += (evalData.treeFrac + evalData.bothFrac) * edge.lengthM;
    bldgM += evalData.buildingFrac * edge.lengthM;

    if (edge.kind === 'crossing') {
      crossingsCount++;
      crossingSec += getModeCrossingPenaltySec(prefs.mode, edge.highway) * 0.55;
    }

    elapsed += edge.lengthM / speed;
    for (let k = 0; k < edge.coords.length; k++) {
      if (coords.length === 0 || k > 0) coords.push(edge.coords[k]);
    }
    for (const seg of evalData.segments) {
      const prev = segments[segments.length - 1];
      if (prev && prev.shade === seg.shade) {
        for (let m = 1; m < seg.coords.length; m++) {
          prev.coords.push(seg.coords[m]);
        }
      } else {
        segments.push({ coords: seg.coords.slice(), shade: seg.shade });
      }
    }
  }

  const denom = Math.max(distanceM, 1);
  const treeShadePct = Math.round((treeM / denom) * 100);
  const buildingShadePct = Math.round((bldgM / denom) * 100);
  const sunPct = Math.max(0, 100 - Math.min(100, treeShadePct + buildingShadePct));
  const shadePct = Math.min(100, treeShadePct + buildingShadePct);
  const durationSec = Math.max(10, distanceM / speed + crossingSec);
  const estFeelsLikeC = estimateRouteFeelsLikeC(ctx.thermal, treeShadePct, buildingShadePct, sunPct);
  const ref = fastestRef ?? { distanceM, durationSec, estFeelsLikeC };

  return {
    id,
    label,
    subtitle,
    coords,
    segments,
    instructions: buildInstructions(
      graph,
      raw.edgeIds,
      edgeEvals,
      prefs,
      ctx.originName,
      ctx.destName
    ),
    edgeIds: raw.edgeIds,
    metrics: {
      distanceM,
      durationSec,
      shadePct,
      treeShadePct,
      buildingShadePct,
      sunPct,
      crossingsCount,
      estFeelsLikeC,
      heatSavedVsFastestC: Math.round((ref.estFeelsLikeC - estFeelsLikeC) * 10) / 10,
      uvExposurePct: sunPct,
      shadeScore: Math.round(Math.min(100, shadePct * 0.92 + treeShadePct * 0.12)),
      extraDistanceM: Math.max(0, distanceM - ref.distanceM),
      extraDurationSec: Math.max(0, durationSec - ref.durationSec),
      detourRatio: distanceM / Math.max(ref.distanceM, 1),
    },
  };
}

function pathOverlapRatio(a: string[], b: string[]): number {
  const setA = new Set(a);
  let shared = 0;
  for (const id of b) if (setA.has(id)) shared++;
  return shared / Math.max(1, Math.min(a.length, b.length));
}

export function computeRouteOptions(
  graph: RoutingGraph,
  origin: LngLat,
  dest: LngLat,
  prefs: ShadePreferences,
  ctx: RouteEvalContext
): { routes: RouteOption[]; startNode: LngLat | null; endNode: LngLat | null } {
  const start = findNearestRoutableNode(graph, origin, prefs.mode);
  const end = findNearestRoutableNode(graph, dest, prefs.mode);
  if (!start || !end) {
    return { routes: [], startNode: null, endNode: null };
  }
  if (start.id === end.id) {
    return { routes: [], startNode: start.coord, endNode: end.coord };
  }

  // Always compute Fastest baseline (no side bias, no sun penalty)
  const fastestPrefs: ShadePreferences = { ...prefs, sidePreference: 'auto' };
  const fastestRaw = runAStar(graph, start.id, end.id, 0.0, fastestPrefs, ctx);
  if (!fastestRaw) {
    return { routes: [], startNode: start.coord, endNode: end.coord };
  }

  const fastest = buildRouteOption(
    'fastest',
    'Fastest',
    'Shortest time baseline',
    graph,
    fastestRaw,
    fastestPrefs,
    ctx
  );

  const fastestRef = {
    distanceM: fastest.metrics.distanceM,
    durationSec: fastest.metrics.durationSec,
    estFeelsLikeC: fastest.metrics.estFeelsLikeC,
  };

  const wCool = Math.max(0.15, prefs.shadePriority);
  const wBalanced = Math.max(0.1, Math.min(0.6, prefs.shadePriority * 0.52));

  const coolestRaw = runAStar(graph, start.id, end.id, wCool, prefs, ctx);
  const balancedRaw = runAStar(graph, start.id, end.id, wBalanced, prefs, ctx);

  const routes: RouteOption[] = [];

  if (coolestRaw) {
    const coolest = buildRouteOption(
      'coolest',
      'Coolest Route',
      prefs.sidePreference === 'auto'
        ? 'Maximum shadow & coolest side'
        : `Shadiest (${prefs.sidePreference} side biased)`,
      graph,
      coolestRaw,
      prefs,
      ctx,
      fastestRef
    );
    routes.push(coolest);
  }

  if (balancedRaw) {
    const balanced = buildRouteOption(
      'balanced',
      'Balanced',
      'Good shade with minimal detour',
      graph,
      balancedRaw,
      prefs,
      ctx,
      fastestRef
    );
    const dupWithCool = routes.some((r) => pathOverlapRatio(r.edgeIds, balanced.edgeIds) > 0.94);
    const dupWithFast = pathOverlapRatio(fastest.edgeIds, balanced.edgeIds) > 0.94;
    if (!dupWithCool && !dupWithFast) {
      routes.push(balanced);
    }
  }

  const dupFastWithFirst =
    routes.length > 0 && pathOverlapRatio(routes[0].edgeIds, fastest.edgeIds) > 0.98 &&
    Math.abs(routes[0].metrics.shadePct - fastest.metrics.shadePct) <= 2;

  if (!dupFastWithFirst || routes.length === 0) {
    routes.push(fastest);
  } else {
    // Still show Fastest as comparison card when side-of-road is identical (e.g. night/overcast)
    routes[0].subtitle = 'Same path as fastest right now';
  }

  return { routes, startNode: start.coord, endNode: end.coord };
}
