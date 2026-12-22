import { describe, expect, it } from 'vitest';
import { scoreParkingTimeline } from '@/core/parkingFinder';
import { CITY_PRESETS } from '@/data/presets';
import { computeEdgeCostSec } from '@/core/router';
import type { GraphEdge, ParkingShadeSlot, ShadePreferences } from '@/types/geo';

function makeSlot(offsetMin: number, isShaded: boolean): ParkingShadeSlot {
  return {
    offsetMin,
    isoTime: new Date(Date.UTC(2026, 6, 15, 19, offsetMin)).toISOString(),
    shade: isShaded ? 'tree' : 'sun',
    isShaded,
  };
}

describe('Denton default preset', () => {
  it('sets Denton, TX as the default first preset with 808 N Austin St demo trip', () => {
    expect(CITY_PRESETS[0].id).toBe('denton-tx');
    expect(CITY_PRESETS[0].timezone).toBe('America/Chicago');
    expect(CITY_PRESETS[0].demoTrips[0].fromName).toContain('Austin St');
    expect(CITY_PRESETS[0].demoTrips[0].toName).toContain('Old Main Circle');
  });
});

describe('scoreParkingTimeline', () => {
  it('ranks a spot that enters shade in 30 min and stays shaded above a spot that is only briefly shaded now', () => {
    // Spot A: sunny at t=0, +15m; shaded from +30m through +120m (rest of window)
    const soonAndStays = scoreParkingTimeline(
      [
        makeSlot(0, false),
        makeSlot(15, false),
        makeSlot(30, true),
        makeSlot(45, true),
        makeSlot(60, true),
        makeSlot(75, true),
        makeSlot(90, true),
        makeSlot(105, true),
        makeSlot(120, true),
      ],
      60
    );

    // Spot B: shaded now, but becomes sunny after 15 min
    const brieflyNow = scoreParkingTimeline(
      [
        makeSlot(0, true),
        makeSlot(15, true),
        makeSlot(30, false),
        makeSlot(45, false),
        makeSlot(60, false),
        makeSlot(75, false),
        makeSlot(90, false),
        makeSlot(105, false),
        makeSlot(120, false),
      ],
      60
    );

    expect(soonAndStays.currentShaded).toBe(false);
    expect(soonAndStays.minutesUntilShade).toBe(30);
    expect(soonAndStays.staysShadedAfter).toBe(true);
    expect(soonAndStays.badgeKind).toBe('soon-and-stays');
    expect(soonAndStays.label).toContain('Shade in 30 min');
    expect(soonAndStays.score).toBeGreaterThan(brieflyNow.score);
  });

  it('labels a spot that is shaded now and stays shaded', () => {
    const res = scoreParkingTimeline(
      [makeSlot(0, true), makeSlot(15, true), makeSlot(30, true)],
      20
    );
    expect(res.currentShaded).toBe(true);
    expect(res.staysShadedAfter).toBe(true);
    expect(res.badgeKind).toBe('now-and-stays');
    expect(res.futureShadePct).toBe(100);
  });
});

describe('Bike-Friendly routing cost weights', () => {
  const baseEdge: GraphEdge = {
    id: 'e1',
    from: 'a',
    to: 'b',
    roadId: 'r1',
    roadName: 'Test St',
    highway: 'residential',
    kind: 'road',
    sideOfRoad: 'center',
    compassSide: 'Center',
    bearingDeg: 0,
    lengthM: 100,
    coords: [
      [-97.13, 33.22],
      [-97.13, 33.221],
    ],
    walkAllowed: true,
    bikeAllowed: true,
    isCovered: false,
    bikeOnewayDir: true,
  };

  const fullShade = {
    edgeId: 'e1',
    sunFrac: 0,
    treeFrac: 1,
    buildingFrac: 0,
    bothFrac: 0,
    shadedFrac: 1,
    segments: [],
  };

  it('penalizes primary roads heavily compared to residential roads when bikeFriendly is enabled', () => {
    const prefs: ShadePreferences = {
      mode: 'bike',
      shadePriority: 0.5,
      sidePreference: 'auto',
      shadeSource: 'all',
      dynamicArrivalTime: false,
      bikeFriendly: true,
    };
    const resCost = computeEdgeCostSec(baseEdge, fullShade, 0.8, 0.5, prefs);
    const priCost = computeEdgeCostSec(
      { ...baseEdge, highway: 'primary' },
      fullShade,
      0.8,
      0.5,
      prefs
    );
    expect(priCost).toBeGreaterThan(resCost * 2);
  });
});
