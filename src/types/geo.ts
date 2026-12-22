export type LngLat = [number, number]; // [lng, lat]
export type LocalPoint = [number, number]; // [eastMeters, northMeters]

/** [south, west, north, east] matching Overpass order */
export type BBox = [number, number, number, number];

export type TravelMode = 'walk' | 'bike';
export type SidePreference = 'auto' | 'left' | 'right';
export type ShadeSourcePreference = 'all' | 'trees' | 'buildings';
export type MapStyleId = 'liberty' | 'bright' | 'dark' | 'satellite';
export type UnitSystem = 'metric' | 'imperial';

export type ShadeKind = 'sun' | 'building' | 'tree' | 'both';
export type HeightSource = 'measured' | 'levels' | 'heuristic';

export interface BuildingFeature {
  id: string;
  polygon: LngLat[];
  heightM: number;
  minHeightM: number;
  heightSource: HeightSource;
  buildingType: string;
  name?: string;
}

export interface TreeFeature {
  id: string;
  kind: 'tree' | 'tree_row' | 'wood';
  /** Center point for single tree; polyline for tree_row; polygon ring for wood/forest */
  coords: LngLat[];
  crownRadiusM: number;
  heightM: number;
  trunkHeightM: number;
  transmittance: number; // 0 = opaque, 1 = clear
  heightSource: 'measured' | 'estimated';
}

export interface ParkFeature {
  id: string;
  polygon: LngLat[];
  kind: 'park' | 'grass';
  name?: string;
}

export interface RoadWay {
  id: string;
  name: string;
  highway: string;
  coords: LngLat[];
  nodeIds: string[];
  widthM: number;
  offsetM: number;
  isExplicitSidewalk: boolean;
  isExplicitCycleway: boolean;
  isCrossing: boolean;
  isSteps: boolean;
  isCovered: boolean;
  isTunnel: boolean;
  sidewalkTag: string;
  oneway: 'no' | 'yes' | 'reverse';
  onewayBicycle: boolean;
  cyclewayLeft: boolean;
  cyclewayRight: boolean;
  walkAllowed: boolean;
  bikeAllowed: boolean;
  surface?: string;
}

export interface CrossingNode {
  id: string;
  coord: LngLat;
  crossingType?: string;
}

export interface CanopyGrid {
  /** [south, west, north, east] geographic bounds of the sampled raster window */
  bbox: BBox;
  /** Bounds in EPSG:3857 meters matching the raster grid */
  mercBounds: [number, number, number, number]; // [minX, minY, maxX, maxY]
  width: number;
  height: number;
  /** Ground resolution in meters per pixel (~3-5m after overview scaling) */
  resMetersX: number;
  resMetersY: number;
  /** Row-major (north -> south) canopy heights in whole meters */
  heights: Uint8Array;
  coveragePct: number;
  source: string;
}

export interface OsmCoverageStats {
  buildingCount: number;
  measuredHeightPct: number;
  levelsHeightPct: number;
  heuristicHeightPct: number;
  treeCount: number;
  treeRowCount: number;
  woodCount: number;
  canopyPct?: number;
  canopySource?: string;
  roadCount: number;
  explicitSidewalkCount: number;
  explicitCyclewayCount: number;
  fetchedAt?: string;
  source?: string;
  isFallback?: boolean;
}

export interface CityDataset {
  id: string;
  name: string;
  bbox: BBox;
  origin: LngLat; // local projection center
  buildings: BuildingFeature[];
  trees: TreeFeature[];
  parks: ParkFeature[];
  roads: RoadWay[];
  crossings: CrossingNode[];
  canopyGrid?: CanopyGrid;
  elevationGrid?: {
    bbox: BBox;
    width: number;
    height: number;
    elevations: Float32Array;
    minM: number;
    maxM: number;
    source: string;
  };
  stats: OsmCoverageStats;
}

export interface SunState {
  dateIso: string;
  altitudeRad: number;
  altitudeDeg: number;
  azimuthRad: number; // SunCalc convention: 0 = South, +pi/2 = West, -pi/2 = East
  compassAzimuthDeg: number; // 0 = North, 90 = East, 180 = South, 270 = West
  isNight: boolean;
  isLowSun: boolean;
  /** Displacement (east, north) in meters per 1 meter of height above receptor */
  shadowVectorPerM: [number, number];
  /** Solar direct radiation attenuation factor from altitude & cloud cover [0..1] */
  solarFactor: number;
}

export interface WeatherConditions {
  tempC: number;
  apparentTempC: number;
  humidityPct: number;
  windKmh: number;
  cloudCoverPct: number;
  uvIndex: number;
  directRadiationWm2: number;
  diffuseRadiationWm2?: number;
  directNormalIrradianceWm2?: number;
  shortwaveRadiationWm2?: number;
  isLive: boolean;
  sourceLabel: string;
  updatedAtIso?: string;
}

export interface ThermalSummary {
  feelsLikeSunC: number;
  feelsLikeBuildingShadeC: number;
  feelsLikeTreeShadeC: number;
  maxCoolingC: number;
  uvAtTime: number;
}

export interface ShadePreferences {
  mode: TravelMode;
  shadePriority: number; // 0 (fastest) -> 1 (shadiest)
  sidePreference: SidePreference;
  shadeSource: ShadeSourcePreference;
  dynamicArrivalTime: boolean;
  bikeFriendly?: boolean;
}

export interface ParkingShadeSlot {
  offsetMin: number;
  isoTime: string;
  shade: ShadeKind;
  isShaded: boolean;
}

export interface ParkingSpot {
  id: string;
  roadName: string;
  highway: string;
  sideOfRoad: SideOfRoad;
  compassSide: string;
  coord: LngLat;
  segmentCoords: LngLat[];
  walkDistM: number;
  currentShaded: boolean;
  futureShadePct: number;
  minutesUntilShade: number | null; // null if never enters shade during window
  staysShadedAfter: boolean;
  label: string;
  badgeKind: 'now-and-stays' | 'soon-and-stays' | 'mostly-shaded' | 'partial';
  score: number;
  timeline: ParkingShadeSlot[];
}

export interface ParkingFinderOptions {
  radiusM: number;
  durationMin: number; // 30, 60, 120, 240, or 0 for "rest of day"
  stepMin?: number;
  maxResults?: number;
}

export interface GraphNode {
  id: string;
  coord: LngLat;
  local: LocalPoint;
  isCrossing: boolean;
}

export type SideOfRoad = 'left' | 'right' | 'center' | 'dedicated';

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  roadId: string;
  roadName: string;
  highway: string;
  kind: 'road' | 'sidewalk' | 'cycleway' | 'crossing' | 'steps' | 'connector';
  sideOfRoad: SideOfRoad;
  /** Geographic side label relative to the canonical parent road direction (e.g. "East side") */
  compassSide: string;
  /** Paired edge ID on the opposite side of the same street segment */
  oppositeEdgeId?: string;
  /** Parent street segment key for street-side inspector grouping */
  pairGroupKey?: string;
  /** Forward traversal direction along this edge */
  bearingDeg: number;
  lengthM: number;
  coords: LngLat[];
  walkAllowed: boolean;
  bikeAllowed: boolean;
  isCovered: boolean;
  /** Canonical travel direction relative to road way (for bike one-way compliance) */
  bikeOnewayDir: boolean;
}

export interface ColoredSegment {
  coords: LngLat[];
  shade: ShadeKind;
}

export interface RouteInstruction {
  id: string;
  kind: 'depart' | 'continue' | 'turn-left' | 'turn-right' | 'cross-side' | 'arrive';
  text: string;
  roadName: string;
  sideLabel: string;
  sideOfRoad: SideOfRoad;
  distanceM: number;
  durationSec: number;
  shadePct: number;
  dominantShade: ShadeKind;
  coord: LngLat;
  bearingDeg: number;
}

export interface RouteMetrics {
  distanceM: number;
  durationSec: number;
  shadePct: number;
  treeShadePct: number;
  buildingShadePct: number;
  sunPct: number;
  crossingsCount: number;
  estFeelsLikeC: number;
  heatSavedVsFastestC: number;
  uvExposurePct: number;
  shadeScore: number; // 0-100
  extraDistanceM: number;
  extraDurationSec: number;
  detourRatio: number;
}

export interface RouteOption {
  id: 'coolest' | 'balanced' | 'fastest';
  label: string;
  subtitle: string;
  coords: LngLat[];
  segments: ColoredSegment[];
  instructions: RouteInstruction[];
  metrics: RouteMetrics;
  edgeIds: string[];
}

export interface HourlySideShade {
  hour: number;
  leftShadePct: number;
  leftTreePct: number;
  leftBuildingPct: number;
  rightShadePct: number;
  rightTreePct: number;
  rightBuildingPct: number;
  sunAltitudeDeg: number;
  recommended: 'left' | 'right' | 'tie' | 'night';
}

export interface StreetSideComparison {
  pairGroupKey: string;
  roadId: string;
  roadName: string;
  highway: string;
  centerCoords: LngLat[];
  leftCoords: LngLat[];
  rightCoords: LngLat[];
  leftCompassLabel: string;
  rightCompassLabel: string;
  current: {
    leftShadePct: number;
    leftTreePct: number;
    leftBuildingPct: number;
    rightShadePct: number;
    rightTreePct: number;
    rightBuildingPct: number;
    recommended: 'left' | 'right' | 'tie' | 'night';
    feelsLikeDiffC: number;
    leftNodeCoord: LngLat;
    rightNodeCoord: LngLat;
  };
  hourly: HourlySideShade[];
}

export interface CityPreset {
  id: string;
  name: string;
  region: string;
  center: LngLat;
  zoom: number;
  pitch: number;
  bearing: number;
  timezone: string;
  demoTrips: {
    label: string;
    from: LngLat;
    fromName: string;
    to: LngLat;
    toName: string;
  }[];
  hasBundledSnapshot?: boolean;
}

export interface RawOverpassPayload {
  meta?: {
    id?: string;
    name?: string;
    bbox?: BBox;
    fetchedAt?: string;
    source?: string;
    attribution?: string;
    isFallback?: boolean;
  };
  elements: Array<{
    type: 'node' | 'way' | 'relation';
    id: number;
    lat?: number;
    lon?: number;
    nodes?: number[];
    tags?: Record<string, string>;
  }>;
}

export interface ShadowRenderData {
  buildingShadows: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
  treeShadows: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
  treeCanopies: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
  parkAreas: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
  buildingExtrusions: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
  sun: SunState;
}

export interface ShadeRibbonCollection {
  features: GeoJSON.FeatureCollection<GeoJSON.LineString>;
  evalTimeMs: number;
}
