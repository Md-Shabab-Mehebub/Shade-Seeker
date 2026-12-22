import type { BBox, LngLat, LocalPoint } from '@/types/geo';

const EARTH_RADIUS_M = 6371008.8;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function toLocalMeters(coord: LngLat, origin: LngLat): LocalPoint {
  const cosLat = Math.cos(origin[1] * DEG_TO_RAD);
  const east = (coord[0] - origin[0]) * DEG_TO_RAD * EARTH_RADIUS_M * cosLat;
  const north = (coord[1] - origin[1]) * DEG_TO_RAD * EARTH_RADIUS_M;
  return [east, north];
}

export function toLngLat(pt: LocalPoint, origin: LngLat): LngLat {
  const cosLat = Math.cos(origin[1] * DEG_TO_RAD);
  const lng = origin[0] + pt[0] / (DEG_TO_RAD * EARTH_RADIUS_M * Math.max(cosLat, 1e-6));
  const lat = origin[1] + pt[1] / (DEG_TO_RAD * EARTH_RADIUS_M);
  return [lng, lat];
}

export function haversineMeters(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * DEG_TO_RAD;
  const dLon = (b[0] - a[0]) * DEG_TO_RAD;
  const lat1 = a[1] * DEG_TO_RAD;
  const lat2 = b[1] * DEG_TO_RAD;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function localDistance(a: LocalPoint, b: LocalPoint): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

export function polylineLengthM(coords: LngLat[]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += haversineMeters(coords[i - 1], coords[i]);
  }
  return total;
}

/** Compass bearing from a to b in degrees [0, 360), where 0 = North, 90 = East */
export function bearingDegrees(a: LngLat, b: LngLat): number {
  const lat1 = a[1] * DEG_TO_RAD;
  const lat2 = b[1] * DEG_TO_RAD;
  const dLon = (b[0] - a[0]) * DEG_TO_RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
}

export function angleDiffDegrees(fromDeg: number, toDeg: number): number {
  let diff = ((toDeg - fromDeg + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

const COMPASS_8 = ['North', 'Northeast', 'East', 'Southeast', 'South', 'Southwest', 'West', 'Northwest'] as const;

export function bearingToCompass8(deg: number): string {
  const norm = ((deg % 360) + 360) % 360;
  const idx = Math.round(norm / 45) % 8;
  return COMPASS_8[idx];
}

/**
 * Given the forward direction of a road segment (`bearingDeg`) and a side (`left` | `right`),
 * returns the compass side label of the sidewalk (e.g. heading North: left = "West side", right = "East side").
 */
export function getCompassSideLabel(bearingDeg: number, side: 'left' | 'right'): string {
  const perp = side === 'left' ? bearingDeg - 90 : bearingDeg + 90;
  return `${bearingToCompass8(perp)} side`;
}

/**
 * Offsets a polyline laterally in local meter coordinates with miter clamping so sharp bends never spike.
 * Positive `offsetM` offsets to the RIGHT of travel direction; negative offsets to the LEFT.
 */
export function offsetPolyline(coords: LngLat[], offsetM: number, origin: LngLat): LngLat[] {
  if (coords.length < 2 || Math.abs(offsetM) < 1e-6) return coords.map((c) => [c[0], c[1]]);

  const pts = coords.map((c) => toLocalMeters(c, origin));
  const out: LocalPoint[] = [];
  const maxMiter = Math.abs(offsetM) * 2.0;

  // Compute unit right-hand normals for each segment: for direction (dx, dy), right normal = (dy, -dx)
  const normals: LocalPoint[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0];
    const dy = pts[i + 1][1] - pts[i][1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) {
      normals.push(normals.length > 0 ? normals[normals.length - 1] : [1, 0]);
    } else {
      normals.push([dy / len, -dx / len]);
    }
  }

  for (let i = 0; i < pts.length; i++) {
    let nx = 0;
    let ny = 0;
    if (i === 0) {
      nx = normals[0][0];
      ny = normals[0][1];
      out.push([pts[i][0] + nx * offsetM, pts[i][1] + ny * offsetM]);
    } else if (i === pts.length - 1) {
      nx = normals[normals.length - 1][0];
      ny = normals[normals.length - 1][1];
      out.push([pts[i][0] + nx * offsetM, pts[i][1] + ny * offsetM]);
    } else {
      const n1 = normals[i - 1];
      const n2 = normals[i];
      const bx = n1[0] + n2[0];
      const by = n1[1] + n2[1];
      const bLen = Math.hypot(bx, by);
      if (bLen < 1e-4) {
        // 180-degree reversal: clamp using incoming normal
        out.push([pts[i][0] + n1[0] * offsetM, pts[i][1] + n1[1] * offsetM]);
      } else {
        const ux = bx / bLen;
        const uy = by / bLen;
        const dot = ux * n1[0] + uy * n1[1];
        const rawScale = dot > 0.25 ? offsetM / dot : Math.sign(offsetM) * maxMiter;
        const clamped = Math.max(-maxMiter, Math.min(maxMiter, rawScale));
        out.push([pts[i][0] + ux * clamped, pts[i][1] + uy * clamped]);
      }
    }
  }

  return out.map((p) => toLngLat(p, origin));
}

/** Andrew's monotone chain 2D convex hull */
export function convexHull(points: LocalPoint[]): LocalPoint[] {
  if (points.length <= 3) return points.slice();
  const sorted = points.slice().sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross = (o: LocalPoint, a: LocalPoint, b: LocalPoint) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: LocalPoint[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: LocalPoint[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** Ray-casting point-in-polygon check (supports closed or open ring) */
export function pointInPolygon(pt: LocalPoint, ring: LocalPoint[]): boolean {
  const x = pt[0];
  const y = pt[1];
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function pointInEllipse(
  pt: LocalPoint,
  cx: number,
  cy: number,
  rx: number,
  ry: number
): boolean {
  const dx = (pt[0] - cx) / Math.max(rx, 1e-3);
  const dy = (pt[1] - cy) / Math.max(ry, 1e-3);
  return dx * dx + dy * dy <= 1.0;
}

/** Compute tight bounding box in local meters */
export function getLocalBBox(ring: LocalPoint[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of ring) {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  return { minX, minY, maxX, maxY };
}

/** Generate a circle approximation ring in local meters */
export function makeCircleRing(cx: number, cy: number, radiusM: number, segments = 12): LocalPoint[] {
  const ring: LocalPoint[] = [];
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    ring.push([cx + Math.cos(theta) * radiusM, cy + Math.sin(theta) * radiusM]);
  }
  return ring;
}

/** Build a closed polygon ring representing a capsule/buffer around a polyline in local meters */
export function bufferPolylineToHullOrQuad(a: LocalPoint, b: LocalPoint, halfWidthM: number): LocalPoint[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-3) {
    return makeCircleRing(a[0], a[1], halfWidthM, 8);
  }
  const nx = (-dy / len) * halfWidthM;
  const ny = (dx / len) * halfWidthM;
  const tx = (dx / len) * halfWidthM * 0.5;
  const ty = (dy / len) * halfWidthM * 0.5;
  return [
    [a[0] - tx + nx, a[1] - ty + ny],
    [b[0] + tx + nx, b[1] + ty + ny],
    [b[0] + tx - nx, b[1] + ty - ny],
    [a[0] - tx - nx, a[1] - ty - ny],
  ];
}

/** Compute centroid of a ring in WGS84 */
export function getRingCentroid(coords: LngLat[]): LngLat {
  if (coords.length === 0) return [0, 0];
  let sumLng = 0;
  let sumLat = 0;
  const n =
    coords.length > 1 && coords[0][0] === coords[coords.length - 1][0] && coords[0][1] === coords[coords.length - 1][1]
      ? coords.length - 1
      : coords.length;
  for (let i = 0; i < n; i++) {
    sumLng += coords[i][0];
    sumLat += coords[i][1];
  }
  return [sumLng / Math.max(n, 1), sumLat / Math.max(n, 1)];
}

/** Sample midpoint points along polyline segments at spacing `stepM` */
export function samplePolyline(
  coords: LngLat[],
  stepM = 5.5
): Array<{ coord: LngLat; segStart: LngLat; segEnd: LngLat; weightM: number }> {
  const samples: Array<{ coord: LngLat; segStart: LngLat; segEnd: LngLat; weightM: number }> = [];
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const segLen = haversineMeters(a, b);
    if (segLen < 0.1) continue;
    const count = Math.max(1, Math.ceil(segLen / stepM));
    const pieceLen = segLen / count;
    for (let k = 0; k < count; k++) {
      const t0 = k / count;
      const t1 = (k + 1) / count;
      const tm = (t0 + t1) * 0.5;
      samples.push({
        coord: [a[0] + (b[0] - a[0]) * tm, a[1] + (b[1] - a[1]) * tm],
        segStart: [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0],
        segEnd: [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1],
        weightM: pieceLen,
      });
    }
  }
  return samples;
}

export function closeRing<T extends [number, number]>(ring: T[]): T[] {
  if (ring.length === 0) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) return ring;
  return [...ring, [first[0], first[1]] as T];
}

export function expandBBox(bbox: BBox, padMeters: number): BBox {
  const midLat = (bbox[0] + bbox[2]) * 0.5;
  const dLat = padMeters / 111320;
  const dLng = padMeters / (111320 * Math.max(Math.cos(midLat * DEG_TO_RAD), 0.1));
  return [bbox[0] - dLat, bbox[1] - dLng, bbox[2] + dLat, bbox[3] + dLng];
}

export function bboxContains(outer: BBox, inner: LngLat): boolean {
  return inner[1] >= outer[0] && inner[1] <= outer[2] && inner[0] >= outer[1] && inner[0] <= outer[3];
}

export function bboxContainsBBox(outer: BBox, inner: BBox): boolean {
  return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

export function bboxForPoints(points: LngLat[], padMeters = 280): BBox {
  let south = Infinity;
  let west = Infinity;
  let north = -Infinity;
  let east = -Infinity;
  for (const [lng, lat] of points) {
    if (lat < south) south = lat;
    if (lat > north) north = lat;
    if (lng < west) west = lng;
    if (lng > east) east = lng;
  }
  return expandBBox([south, west, north, east], padMeters);
}

/** Distance from point p to segment ab in local meters */
export function pointToSegmentDistM(p: LocalPoint, a: LocalPoint, b: LocalPoint): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
