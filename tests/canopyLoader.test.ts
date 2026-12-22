import { describe, expect, it } from 'vitest';
import { getCanopyCornerCoords, lngLatTo3857, sampleCanopyHeightM } from '@/data/canopyLoader';
import type { CanopyGrid } from '@/types/geo';

describe('canopyLoader raster overlay helpers', () => {
  it('computes exact corner coordinates and samples canopy height accurately', () => {
    const [minX, minY] = lngLatTo3857(-97.135, 33.218);
    const [maxX, maxY] = lngLatTo3857(-97.123, 33.226);
    const heights = new Uint8Array([
      12, 0,
      0, 8,
    ]);
    const grid: CanopyGrid = {
      bbox: [33.218, -97.135, 33.226, -97.123],
      mercBounds: [minX, minY, maxX, maxY],
      width: 2,
      height: 2,
      resMetersX: 5,
      resMetersY: 5,
      heights,
      coveragePct: 50,
      source: 'Meta/WRI 1m Canopy Height (CC BY 4.0)',
    };

    const corners = getCanopyCornerCoords(grid);
    expect(corners[0][0]).toBeCloseTo(-97.135, 4); // NW lng
    expect(corners[0][1]).toBeCloseTo(33.226, 4); // NW lat
    expect(corners[2][0]).toBeCloseTo(-97.123, 4); // SE lng
    expect(corners[2][1]).toBeCloseTo(33.218, 4); // SE lat

    expect(sampleCanopyHeightM(grid, [-97.132, 33.224])).toBe(12); // NW cell
    expect(sampleCanopyHeightM(grid, [-97.126, 33.224])).toBe(0); // NE cell
    expect(sampleCanopyHeightM(grid, [-97.126, 33.220])).toBe(8); // SE cell
    expect(sampleCanopyHeightM(grid, [-97.200, 33.220])).toBe(0); // out of bounds
  });
});
