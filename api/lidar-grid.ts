import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Serverless endpoint proxying USGS 3DEP Elevation ImageServer (free public US LiDAR data).
 * Returns elevation PNG/TIFF bytes for the requested [south, west, north, east] bbox.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const south = parseFloat(url.searchParams.get('south') ?? '');
  const west = parseFloat(url.searchParams.get('west') ?? '');
  const north = parseFloat(url.searchParams.get('north') ?? '');
  const east = parseFloat(url.searchParams.get('east') ?? '');
  const size = Math.min(512, Math.max(64, parseInt(url.searchParams.get('size') ?? '256', 10) || 256));

  if (![south, west, north, east].every(Number.isFinite) || north <= south || east <= west) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Invalid bbox params' }));
    return;
  }

  try {
    const usgsUrl =
      'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage' +
      `?bbox=${west},${south},${east},${north}&bboxSR=4326&size=${size},${size}&imageSR=4326&format=tiff&pixelType=F32&f=image`;

    const upstream = await fetch(usgsUrl, { signal: AbortSignal.timeout(15_000) });
    if (!upstream.ok) {
      res.statusCode = upstream.status;
      res.end('USGS 3DEP elevation unavailable');
      return;
    }

    const arrayBuf = await upstream.arrayBuffer();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/tiff');
    res.setHeader('X-Elevation-Source', 'USGS 3DEP 1m LiDAR (Public Domain)');
    res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
    res.end(Buffer.from(arrayBuf));
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'USGS 3DEP fetch failed' }));
  }
}
