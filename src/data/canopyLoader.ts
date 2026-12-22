import type { BBox, CanopyGrid, LngLat, TreeFeature } from '@/types/geo';

const ORIGIN_SHIFT = 20037508.342789244;

export function lngLatTo3857(lng: number, lat: number): [number, number] {
  const x = (lng * ORIGIN_SHIFT) / 180;
  const clampedLat = Math.max(-85, Math.min(85, lat));
  const y =
    (Math.log(Math.tan(((90 + clampedLat) * Math.PI) / 360)) / (Math.PI / 180)) *
    (ORIGIN_SHIFT / 180);
  return [x, y];
}

export function merc3857ToLngLat(x: number, y: number): LngLat {
  const lng = (x / ORIGIN_SHIFT) * 180;
  const lat = (Math.atan(Math.exp((y / ORIGIN_SHIFT) * Math.PI)) * 360) / Math.PI - 90;
  return [lng, lat];
}

export function latLonToQuadkey(lat: number, lon: number, zoom = 9): string {
  const latR = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  const n = Math.pow(2, zoom);
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(((1 - Math.asinh(Math.tan(latR)) / Math.PI) / 2) * n);
  let qk = '';
  for (let i = zoom; i > 0; i--) {
    let digit = 0;
    const mask = 1 << (i - 1);
    if ((x & mask) !== 0) digit += 1;
    if ((y & mask) !== 0) digit += 2;
    qk += String(digit);
  }
  return qk;
}

const canopyCache = new Map<string, CanopyGrid | null>();

function gridCacheKey(bbox: BBox): string {
  return bbox.map((v) => v.toFixed(3)).join(',');
}

/**
 * Fetches real 1m global satellite tree canopy heights (Meta / WRI CHM Open Data COG).
 * In browser, hits the single-request `/api/canopy-grid` endpoint (~1s, ~40 KB binary payload)
 * so the browser never exhausts HTTP/1.1 connection limits on 600+ BigTIFF strip Range requests.
 * In Node/unit tests with `directS3: true`, reads directly from AWS S3 via geotiff.
 */
export async function fetchCanopyGrid(
  bbox: BBox,
  options: { directS3?: boolean; maxDim?: number } = {}
): Promise<CanopyGrid | null> {
  const key = gridCacheKey(bbox);
  if (canopyCache.has(key)) return canopyCache.get(key) ?? null;

  if (!options.directS3) {
    try {
      const qs = new URLSearchParams({
        south: bbox[0].toFixed(5),
        west: bbox[1].toFixed(5),
        north: bbox[2].toFixed(5),
        east: bbox[3].toFixed(5),
        maxDim: String(options.maxDim ?? 280),
        v: '2',
      });
      const resp = await fetch(`/api/canopy-grid?${qs.toString()}`, {
        signal: AbortSignal.timeout(18_000),
      });
      if (!resp.ok) {
        canopyCache.set(key, null);
        return null;
      }
      const metaRaw = resp.headers.get('X-Canopy-Meta');
      if (!metaRaw) {
        canopyCache.set(key, null);
        return null;
      }
      const meta = JSON.parse(metaRaw) as Omit<CanopyGrid, 'heights'>;
      const buf = await resp.arrayBuffer();
      const grid: CanopyGrid = {
        ...meta,
        heights: new Uint8Array(buf),
      };
      canopyCache.set(key, grid);
      return grid;
    } catch (err) {
      console.warn('Canopy grid endpoint unavailable:', err);
      canopyCache.set(key, null);
      return null;
    }
  }

  const centerLat = (bbox[0] + bbox[2]) * 0.5;
  const centerLng = (bbox[1] + bbox[3]) * 0.5;
  const qk = latLonToQuadkey(centerLat, centerLng, 9);
  const url = `https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/${qk}.tif`;

  try {
    let grid: CanopyGrid | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { fromUrl } = await import('geotiff');
        const tiff = await fromUrl(url, {
          allowFullFile: false,
          cacheSize: 128,
        } as Parameters<typeof fromUrl>[1]);
        const img = await tiff.getImage();
        const origin = img.getOrigin();
        const res = img.getResolution(); // [resX > 0, resY < 0]
        const imgW = img.getWidth();
        const imgH = img.getHeight();

        const [minX, maxY] = lngLatTo3857(bbox[1], bbox[2]);
        const [maxX, minY] = lngLatTo3857(bbox[3], bbox[0]);

        const x0 = Math.max(0, Math.floor((minX - origin[0]) / res[0]));
        const y0 = Math.max(0, Math.floor((maxY - origin[1]) / res[1]));
        const x1 = Math.min(imgW, Math.ceil((maxX - origin[0]) / res[0]));
        const y1 = Math.min(imgH, Math.ceil((minY - origin[1]) / res[1]));

        const rawW = x1 - x0;
        const rawH = y1 - y0;
        if (rawW < 4 || rawH < 4) {
          canopyCache.set(key, null);
          return null;
        }

        // Clamp very large windows for speed on stripped BigTIFF COGs
        const maxWinRows = 1200;
        const readY1 = rawH > maxWinRows ? y0 + maxWinRows : y1;
        const readH = readY1 - y0;

        const rasters = await img.readRasters({
          window: [x0, y0, x1, readY1],
        });
        const raw = rasters[0] as Float32Array | Uint8Array | Uint16Array | Int16Array;

        // Fast JS max-pool downsampling (~3-5m cells preserves every street tree crown!)
        const maxDim = options.maxDim ?? 200;
        const stride = Math.max(1, Math.ceil(Math.max(rawW, readH) / maxDim));
        const outW = Math.max(4, Math.ceil(rawW / stride));
        const outH = Math.max(4, Math.ceil(readH / stride));
        const heights = new Uint8Array(outW * outH);
        let treeCells = 0;

        for (let oy = 0; oy < outH; oy++) {
          const syStart = oy * stride;
          const syEnd = Math.min(readH, syStart + stride);
          for (let ox = 0; ox < outW; ox++) {
            const sxStart = ox * stride;
            const sxEnd = Math.min(rawW, sxStart + stride);
            let maxVal = 0;
            for (let sy = syStart; sy < syEnd; sy++) {
              const rowOff = sy * rawW;
              for (let sx = sxStart; sx < sxEnd; sx++) {
                const v = Number(raw[rowOff + sx]);
                if (Number.isFinite(v) && v >= 2.5 && v < 80 && v > maxVal) {
                  maxVal = v;
                }
              }
            }
            const h = Math.round(maxVal);
            heights[oy * outW + ox] = h;
            if (h >= 3) treeCells++;
          }
        }

        const actualMinX = origin[0] + x0 * res[0];
        const actualMaxX = origin[0] + x1 * res[0];
        const actualMaxY = origin[1] + y0 * res[1];
        const actualMinY = origin[1] + readY1 * res[1];

        const cosLat = Math.cos((centerLat * Math.PI) / 180);
        grid = {
          bbox,
          mercBounds: [actualMinX, actualMinY, actualMaxX, actualMaxY],
          width: outW,
          height: outH,
          resMetersX: ((actualMaxX - actualMinX) / outW) * cosLat,
          resMetersY: ((actualMaxY - actualMinY) / outH) * cosLat,
          heights,
          coveragePct: Math.round((treeCells / Math.max(1, heights.length)) * 1000) / 10,
          source: 'Meta/WRI 1m Canopy Height (CC BY 4.0)',
        };
        break;
      } catch (err) {
        if (attempt === 1) throw err;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    canopyCache.set(key, grid);
    return grid;
  } catch (err) {
    console.warn('Canopy height load unavailable for bbox:', key, err);
    canopyCache.set(key, null);
    return null;
  }
}

/**
 * Downsamples a CanopyGrid into crisp, run-length-merged horizontal canopy strips
 * so MapLibre renders real satellite tree cover at 60fps without thousands of tiny polygons!
 */
export function buildCanopyVisualFeatures(grid: CanopyGrid, step = 2): TreeFeature[] {
  const [minX, minY, maxX, maxY] = grid.mercBounds;
  const cellMercX = (maxX - minX) / grid.width;
  const cellMercY = (maxY - minY) / grid.height;

  const features: TreeFeature[] = [];
  let idCounter = 0;
  const maxFeatures = 3800;

  for (let r = 0; r < grid.height && features.length < maxFeatures; r += step) {
    let runStart = -1;
    let runHeightSum = 0;
    let runCount = 0;

    const flushRun = (endCol: number) => {
      if (runStart < 0) return;
      const avgH = Math.max(4, Math.min(28, runHeightSum / Math.max(1, runCount)));
      const xA = minX + runStart * cellMercX;
      const xB = minX + endCol * cellMercX;
      const yTop = maxY - r * cellMercY;
      const yBot = maxY - Math.min(grid.height, r + step) * cellMercY;

      const nw = merc3857ToLngLat(xA, yTop);
      const ne = merc3857ToLngLat(xB, yTop);
      const se = merc3857ToLngLat(xB, yBot);
      const sw = merc3857ToLngLat(xA, yBot);

      features.push({
        id: `chm:${idCounter++}`,
        kind: 'wood',
        coords: [nw, ne, se, sw, nw],
        crownRadiusM: 0,
        heightM: Math.round(avgH * 10) / 10,
        trunkHeightM: Math.min(2.5, avgH * 0.3),
        transmittance: 0.18,
        heightSource: 'measured',
      });
      runStart = -1;
      runHeightSum = 0;
      runCount = 0;
    };

    for (let c = 0; c < grid.width; c += step) {
      // Max height across the (step x step) block
      let hMax = 0;
      for (let dr = 0; dr < step && r + dr < grid.height; dr++) {
        for (let dc = 0; dc < step && c + dc < grid.width; dc++) {
          const val = grid.heights[(r + dr) * grid.width + (c + dc)];
          if (val > hMax) hMax = val;
        }
      }
      if (hMax >= 3) {
        if (runStart < 0) runStart = c;
        runHeightSum += hMax;
        runCount++;
      } else if (runStart >= 0) {
        flushRun(c);
      }
    }
    if (runStart >= 0) flushRun(grid.width);
  }

  return features;
}

/** Query canopy height (meters) directly at a WGS84 point from CanopyGrid */
export function sampleCanopyHeightM(grid: CanopyGrid, coord: LngLat): number {
  const [mx, my] = lngLatTo3857(coord[0], coord[1]);
  const [minX, minY, maxX, maxY] = grid.mercBounds;
  if (mx < minX || mx > maxX || my < minY || my > maxY) return 0;
  const col = Math.floor(((mx - minX) / (maxX - minX)) * grid.width);
  const row = Math.floor(((maxY - my) / (maxY - minY)) * grid.height);
  if (col < 0 || col >= grid.width || row < 0 || row >= grid.height) return 0;
  return grid.heights[row * grid.width + col];
}

export interface CanopyRasterOverlay {
  url: string;
  coordinates: [LngLat, LngLat, LngLat, LngLat]; // [topLeft, topRight, bottomRight, bottomLeft]
}

/**
 * Computes the exact WGS84 corner coordinates for a MapLibre `image` source matching `grid.mercBounds`.
 */
export function getCanopyCornerCoords(grid: CanopyGrid): [LngLat, LngLat, LngLat, LngLat] {
  const [minX, minY, maxX, maxY] = grid.mercBounds;
  return [
    merc3857ToLngLat(minX, maxY), // top-left (NW)
    merc3857ToLngLat(maxX, maxY), // top-right (NE)
    merc3857ToLngLat(maxX, minY), // bottom-right (SE)
    merc3857ToLngLat(minX, minY), // bottom-left (SW)
  ];
}

/**
 * Renders a CanopyGrid into a smooth translucent emerald RGBA PNG data URL for MapLibre's
 * `image` raster layer — completely eliminates horizontal strip seams and renders at 60 fps!
 */
export function renderCanopyToDataUrl(grid: CanopyGrid): CanopyRasterOverlay | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = grid.width;
  canvas.height = grid.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const imgData = ctx.createImageData(grid.width, grid.height);
  const data = imgData.data;
  const heights = grid.heights;

  for (let i = 0; i < heights.length; i++) {
    const h = heights[i];
    if (h < 3) continue;
    const p = i * 4;
    // Height-scaled emerald gradient: low trees softer green, mature 15m+ trees richer deep emerald
    const t = Math.min(1, (h - 2.5) / 14);
    data[p] = Math.round(34 - t * 24); // R: 34 -> 10
    data[p + 1] = Math.round(197 - t * 65); // G: 197 -> 132
    data[p + 2] = Math.round(94 - t * 18); // B: 94 -> 76
    data[p + 3] = Math.round(125 + t * 95); // A: ~0.49 -> ~0.86 (scaled by raster-opacity)
  }

  ctx.putImageData(imgData, 0, 0);
  return {
    url: canvas.toDataURL('image/png'),
    coordinates: getCanopyCornerCoords(grid),
  };
}
