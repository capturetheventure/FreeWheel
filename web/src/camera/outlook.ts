/** Seconds in which the picture moves up or down when a screen comes or goes. */
const TAU = 0.35;
/** More than this, and only the horizon would be left. */
const MOST = 0.7;

/**
 * How much of the window screens cover from below. The picture moves up by half
 * of that, so that the rider stands in the middle of what is left to see.
 */
export class Outlook {
  /** As a share of the window's height. */
  covered = 0;
  private now = 0;
  private settled = false;

  /** By how much of the window's height the picture is to be raised. Call once per frame. */
  update(dt: number): number {
    const wanted = Math.min(Math.max(this.covered, 0), MOST) / 2;
    const step = this.settled ? 1 - Math.exp(-dt / TAU) : 1;
    this.now += (wanted - this.now) * step;
    if (Math.abs(wanted - this.now) < 0.0005) this.now = wanted;
    this.settled = true;
    return this.now;
  }
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** What boxes over the middle of a window cover of it from below, as a share of its height. */
export function coveredBelow(boxes: readonly Box[], width: number, height: number): number {
  const top = boxes
    .filter(({ left, right }) => left < width / 2 && right > width / 2)
    .reduce((highest, box) => Math.min(highest, box.top), height);
  return height > 0 ? Math.max(0, 1 - top / height) : 0;
}
