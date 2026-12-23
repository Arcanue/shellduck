/**
 * What a generated city is made of. A city is a pure function of its seed: the simulation state keeps
 * only the seed, and `cityOf(seed)` (city.ts) rebuilds or remembers the rest. Nothing in it changes
 * while playing.
 *
 * Units: the world is measured in **units** (`u`). A tile is TILE (8) units square; a car is about 12
 * long. The renderer decides how many pixels a tile gets.
 */

/** Units per tile. */
export const TILE = 8;
/** City size in tiles. */
export const CITY_W = 240;
export const CITY_H = 176;

/** Tile kinds. */
export const T = Object.freeze({
  WATER: 0,
  ROAD: 1,
  BRIDGE: 2,
  WALK: 3,
  GRASS: 4,
  PLAZA: 5,
  DIRT: 6,
  DOCK: 7,
  ALLEY: 8,
  BUILD: 9,
  PATH: 10,
  LOT: 11,
  QUAY: 12,
  GARDEN: 13,
  POOL: 14,
});

/** Districts. */
export const D = Object.freeze({ HARBOR: 0, OLDTOWN: 1, DOWNTOWN: 2, PARK: 3, MILL: 4, SUBURBS: 5 });
export const DISTRICT_NAMES: readonly string[] = Object.freeze(['Harbor', 'Old Town', 'Downtown', 'Park', 'Mill', 'Suburbs']);
export const DISTRICTS = 6;
/** Tiles outside every district (the lake, the ring road). */
export const NO_DISTRICT = 255;

/** Building styles: which roof is painted and what the walls look like. */
export const STYLE = Object.freeze({
  TOWER: 0,
  RIDGE: 1,
  SHED: 2,
  CONTAINER: 3,
  HALL: 4,
  SILO: 5,
  CHIMNEY: 6,
  HOUSE: 7,
  FACTORY: 8,
  WINDMILL: 9,
  LIGHTHOUSE: 10,
  BANDSTAND: 11,
  SPA: 12,
  HQ: 13,
  BAKERY: 14,
  GARAGE: 15,
  MANSION: 16,
});

export interface Building {
  readonly id: number;
  /** Footprint in tiles. */
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** Height in units. */
  readonly z: number;
  readonly style: number;
  /** Colour variant, meaning depends on the style. */
  readonly v: number;
  /** Drawn as a cylinder (silos, towers of landmarks). Its footprint is still the square. */
  readonly round: boolean;
}

/** Things standing on the ground that are not buildings. */
export const PROP = Object.freeze({
  TREE: 0,
  LAMP: 1,
  STALL: 2,
  BENCH: 3,
  CRATE: 4,
  BIN: 5,
  FOUNTAIN: 6,
  PARASOL: 7,
  BOAT: 8,
  BUSH: 9,
  FLOWERS: 10,
});

export interface Prop {
  readonly id: number;
  readonly k: number;
  /** Centre, in units. */
  readonly x: number;
  readonly y: number;
  /** Radius, in units. */
  readonly r: number;
  /** Variety (colour, canopy shape). */
  readonly v: number;
}

export interface RoadNode {
  readonly x: number;
  readonly y: number;
  /** Half the size of the crossing box. */
  readonly hw: number;
  readonly hh: number;
  /** Edge ids. */
  readonly edges: number[];
  /** Stoplights: crossings of four roads. */
  lights: boolean;
}

export interface RoadEdge {
  readonly a: number;
  readonly b: number;
  readonly vertical: boolean;
  /** Half the width of the road, and how far a lane's middle sits from the centre line. */
  readonly half: number;
  readonly lane: number;
  readonly len: number;
  readonly ring: boolean;
  readonly bridge: boolean;
}

/** A spot that something happens at. */
export interface Place {
  readonly id: string;
  /** Where to stop, in units. */
  readonly x: number;
  readonly y: number;
  /** What it belongs to (a doorway, a stall), in units: where a character stands. */
  readonly ax: number;
  readonly ay: number;
  readonly district: number;
}

/** A vehicle that stands somewhere until somebody borrows it. */
export interface ParkedSpot {
  readonly x: number;
  readonly y: number;
  readonly a: number;
  /** Vehicle kind (sim-tuning.ts CAR). */
  readonly kind: number;
  readonly paint: number;
}

export interface City {
  readonly seed: number;
  readonly w: number;
  readonly h: number;
  /** Tile kind per tile. */
  readonly kind: Uint8Array;
  /** 0 free, 1 building, 2 water. */
  readonly solid: Uint8Array;
  /** Building id + 1 per tile, 0 for none. */
  readonly bldg: Uint16Array;
  readonly district: Uint8Array;
  /**
   * Road tiles: bit 0 a horizontal road covers it, bit 1 a vertical one (both: a crossing);
   * bits 2–4 the tile's offset across its road, bits 5–7 the road's width.
   * Alleys: bit 0 horizontal, bit 1 vertical.
   */
  readonly road: Uint8Array;
  readonly buildings: readonly Building[];
  readonly props: readonly Prop[];
  /** Prop ids by chunk of PROP_CHUNK tiles. */
  readonly propsAt: readonly (readonly number[])[];
  readonly nodes: readonly RoadNode[];
  readonly edges: readonly RoadEdge[];
  readonly places: Readonly<Record<string, Place>>;
  readonly parked: readonly ParkedSpot[];
  /** Golden crumbs, in units. */
  readonly crumbs: readonly { readonly x: number; readonly y: number }[];
  /** The middle of each district, in units (labels on the map). */
  readonly centres: readonly { readonly x: number; readonly y: number }[];
}

/** Tiles along a side of a prop chunk. */
export const PROP_CHUNK = 8;
export const PROP_CHUNKS_X = Math.ceil(CITY_W / PROP_CHUNK);
export const PROP_CHUNKS_Y = Math.ceil(CITY_H / PROP_CHUNK);
