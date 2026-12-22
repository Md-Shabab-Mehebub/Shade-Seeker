import { describe, expect, it } from 'vitest';
import {
  parseLengthMeters,
  parseOverpassToDataset,
  resolveBuildingHeight,
} from '@/data/osmParser';

describe('OSM parser & height resolution', () => {
  it('parses metric, imperial feet, and feet-inches lengths', () => {
    expect(parseLengthMeters('18')).toBeCloseTo(18, 2);
    expect(parseLengthMeters('22.5 m')).toBeCloseTo(22.5, 2);
    expect(parseLengthMeters('100 ft')).toBeCloseTo(30.48, 2);
    expect(parseLengthMeters(`40'6"`)).toBeCloseTo(12.34, 2);
    expect(parseLengthMeters('')).toBeNull();
  });

  it('tracks heightSource accurately across measured, levels, and heuristic tags', () => {
    expect(resolveBuildingHeight({ building: 'office', height: '42 m' })).toEqual({
      heightM: 42,
      minHeightM: 0,
      source: 'measured',
    });
    expect(resolveBuildingHeight({ building: 'apartments', 'building:levels': '6' })).toEqual({
      heightM: 21,
      minHeightM: 0,
      source: 'levels',
    });
    const fallback = resolveBuildingHeight({ building: 'house' });
    expect(fallback.source).toBe('heuristic');
    expect(fallback.heightM).toBeGreaterThan(4);
  });

  it('distinguishes open parks from wooded canopy and honors bike one-way tags', () => {
    const ds = parseOverpassToDataset(
      {
        meta: { bbox: [40.75, -73.99, 40.76, -73.98] },
        elements: [
          { type: 'node', id: 1, lat: 40.751, lon: -73.985 },
          { type: 'node', id: 2, lat: 40.752, lon: -73.985 },
          { type: 'node', id: 3, lat: 40.752, lon: -73.984 },
          { type: 'node', id: 4, lat: 40.751, lon: -73.984 },
          {
            type: 'way',
            id: 10,
            nodes: [1, 2, 3, 4, 1],
            tags: { leisure: 'park', name: 'Open Lawn' },
          },
          {
            type: 'way',
            id: 11,
            nodes: [1, 2],
            tags: { highway: 'residential', name: 'One-Way St', oneway: 'yes' },
          },
          {
            type: 'way',
            id: 12,
            nodes: [2, 3],
            tags: {
              highway: 'residential',
              name: 'Contraflow Bike St',
              oneway: 'yes',
              'oneway:bicycle': 'no',
            },
          },
          {
            type: 'node',
            id: 99,
            lat: 40.7515,
            lon: -73.9845,
            tags: { natural: 'tree', diameter_crown: '8' },
          },
        ],
      },
      'test',
      'Test Area'
    );

    expect(ds.parks.length).toBe(1);
    expect(ds.trees.length).toBe(1);
    expect(ds.trees[0].crownRadiusM).toBeCloseTo(4, 1);

    const oneWay = ds.roads.find((r) => r.name === 'One-Way St')!;
    const contra = ds.roads.find((r) => r.name === 'Contraflow Bike St')!;
    expect(oneWay.onewayBicycle).toBe(true);
    expect(contra.onewayBicycle).toBe(false);
  });
});
