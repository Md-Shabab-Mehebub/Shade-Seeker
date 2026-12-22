import type { BBox, LngLat } from '@/types/geo';

export interface ElevationGrid {
  bbox: BBox;
  width: number;
  height: number;
  /** Row-major (north -> south) elevation in meters */
  elevations: Float32Array;
  minM: number;
  maxM: number;
  source: string;
}

const lidarCache = new Map<string, ElevationGrid | null>();

function cacheKey(bbox: BBox): string {
  return bbox.map((v) => v.toFixed(3)).join(',');
}

/**
 * Fetches USGS 3DEP LiDAR elevation data for a US bounding box via `/api/lidar-grid`
 * and decodes the GeoTIFF into a fast Float32Array grid for terrain/slope-aware shading.
 */
export async function fetchLidarElevationGrid(
  bbox: BBox,
  size = 128
): Promise<ElevationGrid | null> {
  const key = cacheKey(bbox);
  if (lidarCache.has(key)) return lidarCache.get(key) ?? null;

  try {
    const qs = new URLSearchParams({
      south: bbox[0].toFixed(5),
      west: bbox[1].toFixed(5),
      north: bbox[2].toFixed(5),
      east: bbox[3].toFixed(5),
      size: String(size),
    });
    const resp = await fetch(`/api/lidar-grid?${qs.toString()}`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) {
      lidarCache.set(key, null);
      return null;
    }

    const buf = await resp.arrayBuffer();
    const { fromArrayBuffer } = await import('geotiff');
    const tiff = await fromArrayBuffer(buf);
    const img = await tiff.getImage();
    const rasters = await img.readRasters();
    const raw = rasters[0] as Float32Array | Uint16Array | Int16Array;
    const width = img.getWidth();
    const height = img.getHeight();
    const elevations = new Float32Array(raw.length);

    let minM = Infinity;
    let maxM = -Infinity;
    for (let i = 0; i < raw.length; i++) {
      const v = Number(raw[i]);
      if (Number.isFinite(v) && v > -500 && v < 9000) {
        elevations[i] = v;
        if (v < minM) minM = v;
        if (v > maxM) maxM = v;
      } else {
        elevations[i] = NaN;
      }
    }

    if (!Number.isFinite(minM)) {
      lidarCache.set(key, null);
      return null;
    }

    const grid: ElevationGrid = {
      bbox,
      width,
      height,
      elevations,
      minM,
      maxM,
      source: 'USGS 3DEP 1m LiDAR (Public Domain)',
    };
    lidarCache.set(key, grid);
    return grid;
  } catch {
    lidarCache.set(key, null);
    return null;
  }
}

/** Sample elevation in meters at any [lng, lat] inside the grid */
export function sampleElevationM(grid: ElevationGrid, coord: LngLat): number | null {
  const [south, west, north, east] = grid.bbox;
  if (coord[1] < south || coord[1] > north || coord[0] < west || coord[0] > east) {
    return null;
  }
  const u = (coord[0] - west) / Math.max(1e-9, east - west);
  const v = (north - coord[1]) / Math.max(1e-9, north - south);
  const x = Math.max(0, Math.min(grid.width - 1, Math.floor(u * grid.width)));
  const y = Math.max(0, Math.min(grid.height - 1, Math.floor(v * grid.height)));
  const val = grid.elevations[y * grid.width + x];
  return Number.isFinite(val) ? val : null;
}

/**
 * Simple optical greenness index (Excess Green: 2G - R - B) for Esri RGB imagery pixels.
 * Helps distinguish vegetated/shaded surfaces from hot bare asphalt/roofs.
 */
export function computeExcessGreenIndex(r: number, g: number, b: number): number {
  const sum = r + g + b;
  if (sum <= 0) return 0;
  return (2 * g - r - b) / sum;
}
