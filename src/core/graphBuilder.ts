import RBush from 'rbush';
import type {
  CityDataset,
  GraphEdge,
  GraphNode,
  LngLat,
  LocalPoint,
  RoadWay,
  SideOfRoad,
} from '@/types/geo';
import {
  angleDiffDegrees,
  bearingDegrees,
  getCompassSideLabel,
  offsetPolyline,
  pointToSegmentDistM,
  polylineLengthM,
  toLocalMeters,
} from '@/core/geoMath';

export interface RoutingGraph {
  origin: LngLat;
  nodes: Map<string, GraphNode>;
  edges: Map<string, GraphEdge>;
  adj: Map<string, string[]>; // nodeId -> outgoing edgeIds
  nodeIndex: RBush<{ minX: number; minY: number; maxX: number; maxY: number; id: string }>;
  mainWalkComponent: Set<string>;
  mainBikeComponent: Set<string>;
  pairGroups: Map<string, { leftEdgeIds: string[]; rightEdgeIds: string[]; roadName: string; roadId: string; highway: string; centerCoords: LngLat[]; leftCoords: LngLat[]; rightCoords: LngLat[]; leftCompassLabel: string; rightCompassLabel: string }>;
}

interface RoadSegmentIndexItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  roadId: string;
  roadName: string;
  highway: string;
  a: LocalPoint;
  b: LocalPoint;
  bearingDeg: number;
}

const CARRIAGEWAY_TYPES = new Set([
  'trunk_link',
  'primary',
  'primary_link',
  'secondary',
  'secondary_link',
  'tertiary',
  'tertiary_link',
  'residential',
  'unclassified',
  'living_street',
  'service',
]);

export function buildDualEdgeGraph(dataset: CityDataset): RoutingGraph {
  const origin = dataset.origin;
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const adj = new Map<string, string[]>();
  const pairGroups: RoutingGraph['pairGroups'] = new Map();

  const ensureNode = (id: string, coord: LngLat, isCrossing = false): GraphNode => {
    const existing = nodes.get(id);
    if (existing) {
      if (isCrossing) existing.isCrossing = true;
      return existing;
    }
    const node: GraphNode = {
      id,
      coord,
      local: toLocalMeters(coord, origin),
      isCrossing,
    };
    nodes.set(id, node);
    adj.set(id, []);
    return node;
  };

  const addEdge = (edge: GraphEdge) => {
    edges.set(edge.id, edge);
    let list = adj.get(edge.from);
    if (!list) {
      list = [];
      adj.set(edge.from, list);
    }
    list.push(edge.id);
  };

  const addBidirectional = (
    baseId: string,
    fromId: string,
    toId: string,
    coords: LngLat[],
    meta: Omit<GraphEdge, 'id' | 'from' | 'to' | 'coords' | 'bearingDeg' | 'bikeOnewayDir'>,
    allowReverseBike = true
  ) => {
    const fwdBearing = bearingDegrees(coords[0], coords[coords.length - 1]);
    const revBearing = (fwdBearing + 180) % 360;
    const revCoords = coords.slice().reverse();

    addEdge({
      ...meta,
      id: `${baseId}:f`,
      from: fromId,
      to: toId,
      coords,
      bearingDeg: fwdBearing,
      bikeOnewayDir: false,
    });
    addEdge({
      ...meta,
      id: `${baseId}:r`,
      from: toId,
      to: fromId,
      coords: revCoords,
      bearingDeg: revBearing,
      bikeAllowed: meta.bikeAllowed && allowReverseBike,
      bikeOnewayDir: !allowReverseBike,
    });
  };

  // Count how many roads share each OSM node to identify intersections
  const nodeDegree = new Map<string, number>();
  for (const r of dataset.roads) {
    for (const nid of r.nodeIds) {
      nodeDegree.set(nid, (nodeDegree.get(nid) ?? 0) + 1);
    }
  }
  const crossingNodeIds = new Set(dataset.crossings.map((c) => c.id));

  // Build spatial index of named carriageway segments so explicit OSM sidewalks can be mapped to Left/Right side of parent street!
  const segIndex = new RBush<RoadSegmentIndexItem>();
  const segItems: RoadSegmentIndexItem[] = [];
  for (const r of dataset.roads) {
    if (!CARRIAGEWAY_TYPES.has(r.highway) || r.name === 'Unnamed street') continue;
    for (let i = 1; i < r.coords.length; i++) {
      const a = toLocalMeters(r.coords[i - 1], origin);
      const b = toLocalMeters(r.coords[i], origin);
      segItems.push({
        minX: Math.min(a[0], b[0]),
        minY: Math.min(a[1], b[1]),
        maxX: Math.max(a[0], b[0]),
        maxY: Math.max(a[1], b[1]),
        roadId: r.id,
        roadName: r.name,
        highway: r.highway,
        a,
        b,
        bearingDeg: bearingDegrees(r.coords[i - 1], r.coords[i]),
      });
    }
  }
  segIndex.load(segItems);

  // Helper to match an explicit sidewalk/cycleway edge to its nearest parallel named street
  const matchParentStreet = (coords: LngLat[]): {
    roadName: string;
    sideOfRoad: SideOfRoad;
    compassSide: string;
    parentRoadId: string;
  } | null => {
    if (coords.length < 2) return null;
    const mid: LngLat = [
      (coords[0][0] + coords[coords.length - 1][0]) * 0.5,
      (coords[0][1] + coords[coords.length - 1][1]) * 0.5,
    ];
    const midLocal = toLocalMeters(mid, origin);
    const edgeBearing = bearingDegrees(coords[0], coords[coords.length - 1]);
    const candidates = segIndex.search({
      minX: midLocal[0] - 22,
      minY: midLocal[1] - 22,
      maxX: midLocal[0] + 22,
      maxY: midLocal[1] + 22,
    });

    let best: { item: RoadSegmentIndexItem; dist: number; side: 'left' | 'right' } | null = null;
    for (const item of candidates) {
      const dist = pointToSegmentDistM(midLocal, item.a, item.b);
      if (dist > 20 || dist < 1.5) continue;
      const angle = Math.abs(angleDiffDegrees(edgeBearing, item.bearingDeg));
      const isParallel = angle < 28 || angle > 152;
      if (!isParallel) continue;

      // Cross product (roadVec x toMid) > 0 => mid is LEFT of canonical road direction
      const rx = item.b[0] - item.a[0];
      const ry = item.b[1] - item.a[1];
      const mx = midLocal[0] - item.a[0];
      const my = midLocal[1] - item.a[1];
      const cross = rx * my - ry * mx;
      const side: 'left' | 'right' = cross >= 0 ? 'left' : 'right';

      if (!best || dist < best.dist) {
        best = { item, dist, side };
      }
    }

    if (!best) return null;
    return {
      roadName: best.item.roadName,
      parentRoadId: best.item.roadId,
      sideOfRoad: best.side,
      compassSide: getCompassSideLabel(best.item.bearingDeg, best.side),
    };
  };

  // Track left/right side nodes generated per OSM intersection node so we connect crossings cleanly
  const intersectionSideNodes = new Map<string, string[]>();
  const registerSideNode = (osmNodeId: string, graphNodeId: string) => {
    let arr = intersectionSideNodes.get(osmNodeId);
    if (!arr) {
      arr = [];
      intersectionSideNodes.set(osmNodeId, arr);
    }
    if (!arr.includes(graphNodeId)) arr.push(graphNodeId);
  };

  for (const r of dataset.roads) {
    if (r.coords.length < 2) continue;

    // Split road into logical sub-segments at shared intersection nodes & crossing nodes
    const splitIndices: number[] = [0];
    for (let i = 1; i < r.coords.length - 1; i++) {
      const nid = r.nodeIds[i];
      if ((nodeDegree.get(nid) ?? 0) >= 2 || crossingNodeIds.has(nid)) {
        splitIndices.push(i);
      }
    }
    splitIndices.push(r.coords.length - 1);

    const isCarriageway = CARRIAGEWAY_TYPES.has(r.highway);
    const hasSeparateWalkTag = r.sidewalkTag === 'separate';
    const shouldGenerateDualSides =
      isCarriageway && r.highway !== 'service' && (!hasSeparateWalkTag || r.bikeAllowed);

    if (shouldGenerateDualSides) {
      buildDualCarriagewaySegments(r, splitIndices, hasSeparateWalkTag);
    } else {
      buildDirectSegments(r, splitIndices);
    }
  }

  function buildDualCarriagewaySegments(
    r: RoadWay,
    splitIndices: number[],
    hasSeparateWalkTag: boolean
  ) {
    const offsetM = r.offsetM;
    const walkOnSyntheticLeft =
      r.walkAllowed && !hasSeparateWalkTag && r.sidewalkTag !== 'right' && r.sidewalkTag !== 'no';
    const walkOnSyntheticRight =
      r.walkAllowed && !hasSeparateWalkTag && r.sidewalkTag !== 'left' && r.sidewalkTag !== 'no';

    for (let s = 0; s < splitIndices.length - 1; s++) {
      const i0 = splitIndices[s];
      const i1 = splitIndices[s + 1];
      const segCoords = r.coords.slice(i0, i1 + 1);
      if (segCoords.length < 2) continue;
      const segLen = polylineLengthM(segCoords);
      if (segLen < 0.8) continue;

      const startOsm = r.nodeIds[i0];
      const endOsm = r.nodeIds[i1];
      const canonicalBearing = bearingDegrees(segCoords[0], segCoords[segCoords.length - 1]);
      const leftCoords = offsetPolyline(segCoords, -offsetM, origin);
      const rightCoords = offsetPolyline(segCoords, +offsetM, origin);

      const leftStartId = `${r.id}:s${s}:L:0`;
      const leftEndId = `${r.id}:s${s}:L:1`;
      const rightStartId = `${r.id}:s${s}:R:0`;
      const rightEndId = `${r.id}:s${s}:R:1`;

      // Also keep exact centerline junction anchor so intersecting streets stay tightly joined
      const centerStart = ensureNode(startOsm, segCoords[0], true);
      const centerEnd = ensureNode(endOsm, segCoords[segCoords.length - 1], true);

      ensureNode(leftStartId, leftCoords[0], false);
      ensureNode(leftEndId, leftCoords[leftCoords.length - 1], false);
      ensureNode(rightStartId, rightCoords[0], false);
      ensureNode(rightEndId, rightCoords[rightCoords.length - 1], false);

      registerSideNode(startOsm, leftStartId);
      registerSideNode(startOsm, rightStartId);
      registerSideNode(endOsm, leftEndId);
      registerSideNode(endOsm, rightEndId);

      // Connect side nodes to the shared intersection anchor with light crosswalk/corner connector
      const connectorLen = Math.max(1.5, offsetM);
      addBidirectional(
        `${r.id}:s${s}:jL0`,
        centerStart.id,
        leftStartId,
        [centerStart.coord, leftCoords[0]],
        {
          roadId: r.id,
          roadName: r.name,
          highway: r.highway,
          kind: 'connector',
          sideOfRoad: 'center',
          compassSide: 'Intersection',
          lengthM: connectorLen,
          walkAllowed: walkOnSyntheticLeft || r.walkAllowed,
          bikeAllowed: r.bikeAllowed,
          isCovered: false,
        }
      );
      addBidirectional(
        `${r.id}:s${s}:jR0`,
        centerStart.id,
        rightStartId,
        [centerStart.coord, rightCoords[0]],
        {
          roadId: r.id,
          roadName: r.name,
          highway: r.highway,
          kind: 'connector',
          sideOfRoad: 'center',
          compassSide: 'Intersection',
          lengthM: connectorLen,
          walkAllowed: walkOnSyntheticRight || r.walkAllowed,
          bikeAllowed: r.bikeAllowed,
          isCovered: false,
        }
      );
      addBidirectional(
        `${r.id}:s${s}:jL1`,
        centerEnd.id,
        leftEndId,
        [centerEnd.coord, leftCoords[leftCoords.length - 1]],
        {
          roadId: r.id,
          roadName: r.name,
          highway: r.highway,
          kind: 'connector',
          sideOfRoad: 'center',
          compassSide: 'Intersection',
          lengthM: connectorLen,
          walkAllowed: walkOnSyntheticLeft || r.walkAllowed,
          bikeAllowed: r.bikeAllowed,
          isCovered: false,
        }
      );
      addBidirectional(
        `${r.id}:s${s}:jR1`,
        centerEnd.id,
        rightEndId,
        [centerEnd.coord, rightCoords[rightCoords.length - 1]],
        {
          roadId: r.id,
          roadName: r.name,
          highway: r.highway,
          kind: 'connector',
          sideOfRoad: 'center',
          compassSide: 'Intersection',
          lengthM: connectorLen,
          walkAllowed: walkOnSyntheticRight || r.walkAllowed,
          bikeAllowed: r.bikeAllowed,
          isCovered: false,
        }
      );

      // Direct crosswalk edges linking Left <-> Right at both ends of the block
      const crossLen = Math.max(3, offsetM * 2);
      addBidirectional(
        `${r.id}:s${s}:x0`,
        leftStartId,
        rightStartId,
        [leftCoords[0], rightCoords[0]],
        {
          roadId: r.id,
          roadName: r.name,
          highway: r.highway,
          kind: 'crossing',
          sideOfRoad: 'center',
          compassSide: 'Crosswalk',
          lengthM: crossLen,
          walkAllowed: r.walkAllowed,
          bikeAllowed: r.bikeAllowed,
          isCovered: false,
        }
      );
      addBidirectional(
        `${r.id}:s${s}:x1`,
        leftEndId,
        rightEndId,
        [leftCoords[leftCoords.length - 1], rightCoords[rightCoords.length - 1]],
        {
          roadId: r.id,
          roadName: r.name,
          highway: r.highway,
          kind: 'crossing',
          sideOfRoad: 'center',
          compassSide: 'Crosswalk',
          lengthM: crossLen,
          walkAllowed: r.walkAllowed,
          bikeAllowed: r.bikeAllowed,
          isCovered: false,
        }
      );

      const leftCompass = getCompassSideLabel(canonicalBearing, 'left');
      const rightCompass = getCompassSideLabel(canonicalBearing, 'right');
      const pairGroupKey = `${r.id}:s${s}`;

      // Respect bike one-way direction along road way
      const bikeFwdAllowed = r.bikeAllowed && r.oneway !== 'reverse';
      const bikeRevAllowed = r.bikeAllowed && (!r.onewayBicycle || r.oneway === 'reverse');

      const leftFwdId = `${r.id}:s${s}:L:f`;
      const rightFwdId = `${r.id}:s${s}:R:f`;

      // Left side edge
      addEdge({
        id: leftFwdId,
        from: leftStartId,
        to: leftEndId,
        roadId: r.id,
        roadName: r.name,
        highway: r.highway,
        kind: 'sidewalk',
        sideOfRoad: 'left',
        compassSide: leftCompass,
        oppositeEdgeId: rightFwdId,
        pairGroupKey,
        bearingDeg: canonicalBearing,
        lengthM: polylineLengthM(leftCoords),
        coords: leftCoords,
        walkAllowed: walkOnSyntheticLeft,
        bikeAllowed: bikeFwdAllowed,
        isCovered: r.isCovered || r.isTunnel,
        bikeOnewayDir: r.oneway === 'yes' && r.onewayBicycle,
      });
      addEdge({
        id: `${r.id}:s${s}:L:r`,
        from: leftEndId,
        to: leftStartId,
        roadId: r.id,
        roadName: r.name,
        highway: r.highway,
        kind: 'sidewalk',
        sideOfRoad: 'left',
        compassSide: leftCompass,
        oppositeEdgeId: `${r.id}:s${s}:R:r`,
        pairGroupKey,
        bearingDeg: (canonicalBearing + 180) % 360,
        lengthM: polylineLengthM(leftCoords),
        coords: leftCoords.slice().reverse(),
        walkAllowed: walkOnSyntheticLeft,
        bikeAllowed: bikeRevAllowed,
        isCovered: r.isCovered || r.isTunnel,
        bikeOnewayDir: r.oneway === 'reverse' && r.onewayBicycle,
      });

      // Right side edge
      addEdge({
        id: rightFwdId,
        from: rightStartId,
        to: rightEndId,
        roadId: r.id,
        roadName: r.name,
        highway: r.highway,
        kind: 'sidewalk',
        sideOfRoad: 'right',
        compassSide: rightCompass,
        oppositeEdgeId: leftFwdId,
        pairGroupKey,
        bearingDeg: canonicalBearing,
        lengthM: polylineLengthM(rightCoords),
        coords: rightCoords,
        walkAllowed: walkOnSyntheticRight,
        bikeAllowed: bikeFwdAllowed,
        isCovered: r.isCovered || r.isTunnel,
        bikeOnewayDir: r.oneway === 'yes' && r.onewayBicycle,
      });
      addEdge({
        id: `${r.id}:s${s}:R:r`,
        from: rightEndId,
        to: rightStartId,
        roadId: r.id,
        roadName: r.name,
        highway: r.highway,
        kind: 'sidewalk',
        sideOfRoad: 'right',
        compassSide: rightCompass,
        oppositeEdgeId: `${r.id}:s${s}:L:r`,
        pairGroupKey,
        bearingDeg: (canonicalBearing + 180) % 360,
        lengthM: polylineLengthM(rightCoords),
        coords: rightCoords.slice().reverse(),
        walkAllowed: walkOnSyntheticRight,
        bikeAllowed: bikeRevAllowed,
        isCovered: r.isCovered || r.isTunnel,
        bikeOnewayDir: r.oneway === 'reverse' && r.onewayBicycle,
      });

      pairGroups.set(pairGroupKey, {
        leftEdgeIds: [leftFwdId],
        rightEdgeIds: [rightFwdId],
        roadName: r.name,
        roadId: r.id,
        highway: r.highway,
        centerCoords: segCoords,
        leftCoords,
        rightCoords,
        leftCompassLabel: leftCompass,
        rightCompassLabel: rightCompass,
      });
    }
  }

  function buildDirectSegments(r: RoadWay, splitIndices: number[]) {
    for (let s = 0; s < splitIndices.length - 1; s++) {
      const i0 = splitIndices[s];
      const i1 = splitIndices[s + 1];
      const segCoords = r.coords.slice(i0, i1 + 1);
      if (segCoords.length < 2) continue;
      const segLen = polylineLengthM(segCoords);
      if (segLen < 0.5) continue;

      const startId = r.nodeIds[i0];
      const endId = r.nodeIds[i1];
      ensureNode(startId, segCoords[0], r.isCrossing || crossingNodeIds.has(startId));
      ensureNode(endId, segCoords[segCoords.length - 1], r.isCrossing || crossingNodeIds.has(endId));

      let roadName = r.name;
      let sideOfRoad: SideOfRoad = 'dedicated';
      let compassSide = r.isExplicitCycleway ? 'Bike path' : r.isCrossing ? 'Crosswalk' : 'Path';

      if (r.isExplicitSidewalk || (r.isExplicitCycleway && r.name === 'Bike path')) {
        const match = matchParentStreet(segCoords);
        if (match) {
          if (r.name === 'Sidewalk' || r.name === 'Bike path' || r.name === 'Unnamed street') {
            roadName = match.roadName;
          }
          sideOfRoad = match.sideOfRoad;
          compassSide = match.compassSide;
        }
      }

      const kind: GraphEdge['kind'] = r.isCrossing
        ? 'crossing'
        : r.isSteps
          ? 'steps'
          : r.isExplicitCycleway
            ? 'cycleway'
            : r.isExplicitSidewalk
              ? 'sidewalk'
              : 'road';

      const allowRevBike = r.bikeAllowed && (!r.onewayBicycle || r.oneway === 'reverse');
      addBidirectional(
        `${r.id}:s${s}`,
        startId,
        endId,
        segCoords,
        {
          roadId: r.id,
          roadName,
          highway: r.highway,
          kind,
          sideOfRoad,
          compassSide,
          lengthM: segLen,
          walkAllowed: r.walkAllowed,
          bikeAllowed: r.bikeAllowed && r.oneway !== 'reverse',
          isCovered: r.isCovered || r.isTunnel,
        },
        allowRevBike
      );
    }
  }

  // Spatial index over all graph nodes for nearest-node snapping & connecting nearby isolated sidewalks
  const nodeIndex = new RBush<{ minX: number; minY: number; maxX: number; maxY: number; id: string }>();
  const indexItems: Array<{ minX: number; minY: number; maxX: number; maxY: number; id: string }> = [];
  for (const node of nodes.values()) {
    indexItems.push({
      minX: node.local[0],
      minY: node.local[1],
      maxX: node.local[0],
      maxY: node.local[1],
      id: node.id,
    });
  }
  nodeIndex.load(indexItems);

  // Lightly bridge dangling explicit sidewalk endpoints to the closest nearby node (<= 9 m)
  // so OSM sidewalk networks and synthetic crosswalks connect smoothly without jumping across buildings
  let bridgeCounter = 0;
  for (const node of nodes.values()) {
    const outEdges = adj.get(node.id) ?? [];
    if (outEdges.length > 2) continue;
    // Only bridge endpoints of explicit sidewalks / crosswalks / cycleways
    const hasExplicitOnly =
      outEdges.length > 0 &&
      outEdges.every((eid) => {
        const e = edges.get(eid);
        return e && (e.kind === 'sidewalk' || e.kind === 'crossing' || e.kind === 'cycleway');
      });
    if (!hasExplicitOnly) continue;

    const nearby = nodeIndex.search({
      minX: node.local[0] - 8.5,
      minY: node.local[1] - 8.5,
      maxX: node.local[0] + 8.5,
      maxY: node.local[1] + 8.5,
    });
    for (const cand of nearby) {
      if (cand.id === node.id) continue;
      // Skip if already directly connected
      const alreadyLinked = outEdges.some((eid) => edges.get(eid)?.to === cand.id);
      if (alreadyLinked) continue;
      const other = nodes.get(cand.id);
      if (!other) continue;
      const d = Math.hypot(other.local[0] - node.local[0], other.local[1] - node.local[1]);
      if (d > 8.5) continue;
      addBidirectional(
        `br:${bridgeCounter++}`,
        node.id,
        other.id,
        [node.coord, other.coord],
        {
          roadId: `br:${bridgeCounter}`,
          roadName: 'Crosswalk',
          highway: 'footway',
          kind: 'connector',
          sideOfRoad: 'center',
          compassSide: 'Connection',
          lengthM: Math.max(1, d),
          walkAllowed: true,
          bikeAllowed: true,
          isCovered: false,
        }
      );
      break;
    }
  }

  const computeLargestComponent = (mode: 'walk' | 'bike'): Set<string> => {
    const visited = new Set<string>();
    let best = new Set<string>();
    for (const startId of nodes.keys()) {
      if (visited.has(startId)) continue;
      const comp = new Set<string>();
      const queue: string[] = [startId];
      visited.add(startId);
      comp.add(startId);
      let head = 0;
      while (head < queue.length) {
        const cur = queue[head++];
        const outIds = adj.get(cur);
        if (!outIds) continue;
        for (let i = 0; i < outIds.length; i++) {
          const e = edges.get(outIds[i]);
          if (!e) continue;
          if (mode === 'walk' ? !e.walkAllowed : !e.bikeAllowed) continue;
          if (!visited.has(e.to)) {
            visited.add(e.to);
            comp.add(e.to);
            queue.push(e.to);
          }
        }
      }
      if (comp.size > best.size) best = comp;
    }
    return best;
  };

  const mainWalkComponent = computeLargestComponent('walk');
  const mainBikeComponent = computeLargestComponent('bike');

  return {
    origin,
    nodes,
    edges,
    adj,
    nodeIndex,
    mainWalkComponent,
    mainBikeComponent,
    pairGroups,
  };
}

export function findNearestRoutableNode(
  graph: RoutingGraph,
  coord: LngLat,
  mode: 'walk' | 'bike'
): GraphNode | null {
  const local = toLocalMeters(coord, graph.origin);
  const mainComp = mode === 'walk' ? graph.mainWalkComponent : graph.mainBikeComponent;
  const requireMain = mainComp.size >= 10;

  const searchWithComp = (filterMain: boolean): GraphNode | null => {
    for (const radius of [35, 90, 200, 450]) {
      const cands = graph.nodeIndex.search({
        minX: local[0] - radius,
        minY: local[1] - radius,
        maxX: local[0] + radius,
        maxY: local[1] + radius,
      });
      let bestNode: GraphNode | null = null;
      let bestDist = Infinity;
      for (const c of cands) {
        if (filterMain && !mainComp.has(c.id)) continue;
        const node = graph.nodes.get(c.id);
        if (!node) continue;
        const outIds = graph.adj.get(node.id) ?? [];
        const legal = outIds.some((eid) => {
          const e = graph.edges.get(eid);
          return e && (mode === 'walk' ? e.walkAllowed : e.bikeAllowed);
        });
        if (!legal) continue;
        const d = Math.hypot(node.local[0] - local[0], node.local[1] - local[1]);
        if (d < bestDist) {
          bestDist = d;
          bestNode = node;
        }
      }
      if (bestNode) return bestNode;
    }
    return null;
  };

  return (requireMain ? searchWithComp(true) : null) ?? searchWithComp(false);
}

export function findNearestPairGroup(
  graph: RoutingGraph,
  coord: LngLat
): { pairGroupKey: string; distM: number } | null {
  const local = toLocalMeters(coord, graph.origin);
  let bestKey: string | null = null;
  let bestDist = Infinity;

  for (const [key, pg] of graph.pairGroups.entries()) {
    for (let i = 1; i < pg.centerCoords.length; i++) {
      const a = toLocalMeters(pg.centerCoords[i - 1], graph.origin);
      const b = toLocalMeters(pg.centerCoords[i], graph.origin);
      const d = pointToSegmentDistM(local, a, b);
      if (d < bestDist) {
        bestDist = d;
        bestKey = key;
      }
    }
  }
  if (!bestKey || bestDist > 60) return null;
  return { pairGroupKey: bestKey, distM: bestDist };
}
