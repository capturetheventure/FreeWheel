/** Half the paved width of the widest roads: two 3 m lanes plus a little edge. See `RoadStyle`. */
export const ROAD_HALF_WIDTH = 3.2;
/** How far the verge slopes down beside the asphalt. */
export const VERGE_WIDTH = 2;
/** Ground level under and beside the road, below the asphalt. */
export const ROAD_CLEARANCE = 0.35;
/** Depth of the verge's outer edge below the asphalt: under the ground, so no gap shows. */
export const VERGE_DROP = 0.7;

/** Size of the finest terrain cell. All terrain near the road uses it. */
export const FINE_CELL = 2;
/**
 * Within this distance of the centre line the ground follows the road's
 * height. Any terrain triangle that reaches the verge has all its corners in
 * here, which is what guarantees the road never floats or gets buried.
 */
export const corridorOf = (halfWidth: number): number =>
  halfWidth + VERGE_WIDTH + FINE_CELL * Math.SQRT2 + 0.5;

/** Clearances of what stands beyond the verge: the same beside every road. */
export const CLEAR = {
  bush: ROAD_HALF_WIDTH + 3.6,
  fence: ROAD_HALF_WIDTH + 5,
  tree: ROAD_HALF_WIDTH + 5.2,
  building: ROAD_HALF_WIDTH + 14,
} as const;

/**
 * Closest things may stand to the centre line, measured to their middle.
 * Nothing at all grows or stands on the asphalt or its gravel shoulder.
 */
export const clearances = (halfWidth: number) => ({
  ...CLEAR,
  grass: halfWidth + 0.75,
  post: halfWidth + 0.75,
  rail: halfWidth + 0.95,
  sign: halfWidth + 1.6,
  /** Walls that hold back a slope: where the ground begins to rise. */
  wall: halfWidth + 5,
});
export type Clearances = ReturnType<typeof clearances>;
