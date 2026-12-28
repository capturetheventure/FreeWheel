/** Sharper than this from one surveyed point to the next, a road for cars has to be rounded off: radians. */
const SHARP = (50 * Math.PI) / 180;
/** Turning round on the spot is no corner. */
const TURNED_ROUND = (135 * Math.PI) / 180;
const ROUNDS = 12;

/**
 * Rounds off corners that no road has: the points of a planner are joined by
 * straight lines, and a GPS wavers. Changes the places in `x` and `y`, some
 * 10 m apart, only at such corners and by a few metres at most.
 */
export function roundCorners(x: Float64Array, y: Float64Array, loop: boolean): void {
  const last = x.length - 1;
  for (let round = 0; round < ROUNDS; round++) {
    const moves: [i: number, x: number, y: number][] = [];
    for (let i = loop ? 0 : 1; i < last; i++) {
      const [a, b] = [i === 0 ? last - 1 : i - 1, i + 1];
      const [ux, uy, vx, vy] = [x[i]! - x[a]!, y[i]! - y[a]!, x[b]! - x[i]!, y[b]! - y[i]!];
      const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
      if (turn < SHARP || turn > TURNED_ROUND) continue;
      moves.push([i, (x[a]! + 2 * x[i]! + x[b]!) / 4, (y[a]! + 2 * y[i]! + y[b]!) / 4]);
    }
    if (moves.length === 0) return;
    for (const [i, nx, ny] of moves) {
      x[i] = nx;
      y[i] = ny;
    }
    if (loop) {
      x[last] = x[0]!;
      y[last] = y[0]!;
    }
  }
}
