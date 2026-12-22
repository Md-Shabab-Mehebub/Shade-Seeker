import { fromUrl } from 'geotiff';
import type { Plugin } from 'vite';

const ORIGIN_SHIFT = 20037508.342789244;

function lngLatTo3857(lng: number, lat: number): [number, number] {
  const x = (lng * ORIGIN_SHIFT) / 180;
  const clampedLat = Math.max(-85, Math.min(85, lat));
  const y =
    (Math.log(Math.tan(((90 + clampedLat) * Math.PI) / 360)) / (Math.PI / 180)) *
    (ORIGIN_SHIFT / 180);
  return [x, y];
}

function latLonToQuadkey(lat: number, lon: number, zoom = 9): string {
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

const serverGridCache = new Map<
  string,
  { buf: Buffer; headers: Record<string, string> }
>();

const tiffPromiseCache = new Map<string, ReturnType<typeof fromUrl>>();

async function handleCanopyGridRequest(urlStr: string): Promise<{
  status: number;
  buf: Buffer;
  headers: Record<string, string>;
}> {
  const url = new URL(urlStr, 'http://localhost');
  const south = parseFloat(url.searchParams.get('south') ?? '');
  const west = parseFloat(url.searchParams.get('west') ?? '');
  const north = parseFloat(url.searchParams.get('north') ?? '');
  const east = parseFloat(url.searchParams.get('east') ?? '');
  const maxDim = Math.min(360, Math.max(64, parseInt(url.searchParams.get('maxDim') ?? '280', 10) || 280));

  if (![south, west, north, east].every(Number.isFinite) || north <= south || east <= west) {
    return {
      status: 400,
      buf: Buffer.from(JSON.stringify({ error: 'Invalid bbox params' })),
      headers: { 'Content-Type': 'application/json' },
    };
  }

  const key = `${south.toFixed(3)},${west.toFixed(3)},${north.toFixed(3)},${east.toFixed(3)},${maxDim}`;
  const cached = serverGridCache.get(key);
  if (cached) {
    return { status: 200, buf: cached.buf, headers: cached.headers };
  }

  const centerLat = (south + north) * 0.5;
  const centerLng = (west + east) * 0.5;
  const qk = latLonToQuadkey(centerLat, centerLng, 9);
  const s3Url = `https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/${qk}.tif`;

  let tiffP = tiffPromiseCache.get(qk);
  if (!tiffP) {
    tiffP = fromUrl(s3Url, { allowFullFile: false, cacheSize: 128 } as Parameters<typeof fromUrl>[1]);
    tiffPromiseCache.set(qk, tiffP);
  }

  let tiff;
  try {
    tiff = await tiffP;
  } catch (err) {
    tiffPromiseCache.delete(qk);
    throw err;
  }

  const img = await tiff.getImage();
  const origin = img.getOrigin();
  const res = img.getResolution();
  const imgW = img.getWidth();
  const imgH = img.getHeight();

  const [minX, maxY] = lngLatTo3857(west, north);
  const [maxX, minY] = lngLatTo3857(east, south);

  const x0 = Math.max(0, Math.floor((minX - origin[0]) / res[0]));
  const y0 = Math.max(0, Math.floor((maxY - origin[1]) / res[1]));
  const x1 = Math.min(imgW, Math.ceil((maxX - origin[0]) / res[0]));
  const y1 = Math.min(imgH, Math.ceil((minY - origin[1]) / res[1]));

  const rawW = x1 - x0;
  const rawH = y1 - y0;
  if (rawW < 4 || rawH < 4) {
    return { status: 404, buf: Buffer.from('Out of canopy range'), headers: { 'Content-Type': 'text/plain' } };
  }

  const stride = Math.max(1, Math.ceil(Math.max(rawW, rawH) / maxDim));
  const outW = Math.max(4, Math.ceil(rawW / stride));
  const outH = Math.max(4, Math.ceil(rawH / stride));
  const out = new Uint8Array(outW * outH);
  let treeCells = 0;

  if (rawH <= 1200) {
    const rasters = await img.readRasters({ window: [x0, y0, x1, y1] });
    const raw = rasters[0] as Float32Array | Uint8Array | Uint16Array | Int16Array;

    for (let oy = 0; oy < outH; oy++) {
      const sy0 = oy * stride;
      const sy1 = Math.min(rawH, sy0 + stride);
      for (let ox = 0; ox < outW; ox++) {
        const sx0 = ox * stride;
        const sx1 = Math.min(rawW, sx0 + stride);
        let sumV = 0;
        let hitCount = 0;
        let cellCount = 0;
        for (let sy = sy0; sy < sy1; sy++) {
          const ro = sy * rawW;
          for (let sx = sx0; sx < sx1; sx++) {
            cellCount++;
            const v = Number(raw[ro + sx]);
            if (Number.isFinite(v) && v >= 2.8 && v < 80) {
              sumV += v;
              hitCount++;
            }
          }
        }
        // Require >= 32% canopy coverage inside the downsampled cell so narrow street-tree rows are preserved
        const h = hitCount > 0 && hitCount / Math.max(1, cellCount) >= 0.32 ? Math.round(sumV / hitCount) : 0;
        out[oy * outW + ox] = h;
        if (h >= 3) treeCells++;
      }
    }
  } else {
    // Large route bbox (>1.4 km tall): sample evenly spaced strips across the FULL [y0, y1] extent
    // so origin, destination, and every block in between have real satellite tree canopy data.
    const rowBatchSize = 16;
    const rowIndices: number[] = [];
    for (let oy = 0; oy < outH; oy++) {
      const sy = Math.min(y1 - 1, Math.floor(y0 + (oy + 0.5) * (rawH / outH)));
      rowIndices.push(sy);
    }

    for (let i = 0; i < rowIndices.length; i += rowBatchSize) {
      const batch = rowIndices.slice(i, i + rowBatchSize);
      const batchResults = await Promise.all(
        batch.map(async (sy, bi) => {
          const rasters = await img.readRasters({ window: [x0, sy, x1, sy + 1] });
          return { oy: i + bi, raw: rasters[0] as Float32Array | Uint8Array | Uint16Array | Int16Array };
        })
      );
      for (const { oy, raw } of batchResults) {
        for (let ox = 0; ox < outW; ox++) {
          const sx0 = ox * stride;
          const sx1 = Math.min(rawW, sx0 + stride);
          let sumV = 0;
          let hitCount = 0;
          let cellCount = 0;
          for (let sx = sx0; sx < sx1; sx++) {
            cellCount++;
            const v = Number(raw[sx]);
            if (Number.isFinite(v) && v >= 2.8 && v < 80) {
              sumV += v;
              hitCount++;
            }
          }
          const h = hitCount > 0 && hitCount / Math.max(1, cellCount) >= 0.30 ? Math.round(sumV / hitCount) : 0;
          out[oy * outW + ox] = h;
          if (h >= 3) treeCells++;
        }
      }
    }
  }

  const actualMinX = origin[0] + x0 * res[0];
  const actualMaxX = origin[0] + x1 * res[0];
  const actualMaxY = origin[1] + y0 * res[1];
  const actualMinY = origin[1] + y1 * res[1];
  const cosLat = Math.cos((centerLat * Math.PI) / 180);

  const meta = {
    bbox: [south, west, north, east],
    mercBounds: [actualMinX, actualMinY, actualMaxX, actualMinY + (actualMaxY - actualMinY)],
    width: outW,
    height: outH,
    resMetersX: ((actualMaxX - actualMinX) / outW) * cosLat,
    resMetersY: ((actualMaxY - actualMinY) / outH) * cosLat,
    coveragePct: Math.round((treeCells / Math.max(1, out.length)) * 1000) / 10,
    source: 'Meta/WRI 1m Canopy Height (CC BY 4.0)',
    quadkey: qk,
  };

  const buf = Buffer.from(out.buffer, out.byteOffset, out.byteLength);
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'X-Canopy-Meta': JSON.stringify(meta),
    'Cache-Control': 'no-cache',
  };

  if (serverGridCache.size > 40) {
    const first = serverGridCache.keys().next().value;
    if (first) serverGridCache.delete(first);
  }
  serverGridCache.set(key, { buf, headers });
  return { status: 200, buf, headers };
}

export function canopyGridPlugin(): Plugin {
  const attach = (middlewares: {
    use: (
      path: string,
      handler: (
        req: { url?: string },
        res: {
          statusCode: number;
          setHeader: (k: string, v: string) => void;
          end: (b?: Buffer | string) => void;
        }
      ) => void
    ) => void;
  }) => {
    middlewares.use('/api/canopy-grid', async (req, res) => {
      try {
        const result = await handleCanopyGridRequest(`/api/canopy-grid${req.url ?? ''}`);
        res.statusCode = result.status;
        for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, v);
        res.end(result.buf);
      } catch (err) {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    });
  };

  return {
    name: 'shadepath-canopy-grid',
    configureServer(server) {
      attach(server.middlewares);
    },
    configurePreviewServer(server) {
      attach(server.middlewares);
    },
  };
}
