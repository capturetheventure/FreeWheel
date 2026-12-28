import type { Orbit } from './orbit';

/** Two taps count as one double tap within this time and distance. */
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_PX = 30;
/** A finger that moved farther than this was dragging, not tapping. */
const TAP_PX = 8;
const TAP_MS = 300;
/** How much one pixel of the wheel changes the distance; a pinch on a trackpad sends fewer. */
const WHEEL = 0.0015;
const TRACKPAD_PINCH = 0.01;
/** Pixels of one step for wheels that count in lines or pages. */
const WHEEL_UNIT = [1, 30, 300] as const;
const WHEEL_MOST = 120;
const WHEEL_REST_MS = 400;

interface Touch {
  x: number;
  y: number;
}

/** Turns what mice, pens and fingers do on the picture into moves of the camera. */
export class Gestures {
  private readonly touches = new Map<number, Touch>();
  /** Of the gesture going on: when it began, how far it went, with how many fingers at most. */
  private began = 0;
  private travelled = 0;
  private fingers = 0;
  private lastTap: (Touch & { at: number }) | null = null;
  private orbit: Orbit | null = null;

  constructor(
    /** The camera in charge. A gesture stays with the one it began with. */
    private readonly current: () => Orbit,
    /** The shorter side of the window, in pixels. */
    private readonly span: () => number,
  ) {}

  down(id: number, x: number, y: number, at: number): void {
    if (this.touches.size === 0) {
      this.orbit = this.current();
      this.orbit.grab();
      this.began = at;
      this.travelled = this.fingers = 0;
    }
    this.touches.set(id, { x, y });
    this.fingers = Math.max(this.fingers, this.touches.size);
  }

  move(id: number, x: number, y: number): void {
    const touch = this.touches.get(id);
    if (!touch || !this.orbit) return;
    const [dx, dy] = [x - touch.x, y - touch.y];
    const before = this.spread();
    touch.x = x;
    touch.y = y;
    this.travelled += Math.hypot(dx, dy);
    const share = 1 / this.touches.size; // two fingers move the picture by what they do together
    this.orbit.drag(dx * share, dy * share, this.span());
    const after = this.spread();
    if (before > 0 && after > 0) this.orbit.zoom(before / after);
  }

  up(id: number, at: number): void {
    const touch = this.touches.get(id);
    if (!touch || !this.lift(id)) return;
    const tapped = this.fingers === 1 && this.travelled < TAP_PX && at - this.began < TAP_MS;
    const last = this.lastTap;
    this.lastTap = tapped ? { ...touch, at } : null;
    if (!tapped || !last || at - last.at > DOUBLE_TAP_MS) return;
    if (Math.hypot(touch.x - last.x, touch.y - last.y) > DOUBLE_TAP_PX) return;
    this.lastTap = null;
    this.orbit?.reset();
  }

  /** The browser took the finger away, or the window lost it. */
  cancel(id: number): void {
    if (this.touches.has(id)) this.lift(id);
  }

  wheel(delta: number, unit: number, pinch: boolean): void {
    const pixels = delta * (WHEEL_UNIT[unit as 0 | 1 | 2] ?? 1);
    const step = Math.min(Math.max(pixels, -WHEEL_MOST), WHEEL_MOST);
    this.current().zoom(Math.exp(step * (pinch ? TRACKPAD_PINCH : WHEEL)));
  }

  /** True if that was the last finger. */
  private lift(id: number): boolean {
    this.touches.delete(id);
    if (this.touches.size > 0) return false;
    this.orbit?.letGo();
    return true;
  }

  /** Between two fingers, 0 with any other number of them. */
  private spread(): number {
    if (this.touches.size !== 2) return 0;
    const [a, b] = [...this.touches.values()] as [Touch, Touch];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
}

/**
 * Listens on the picture only: what begins on a button, plate or panel never
 * gets here. `style.css` keeps the browser from scrolling and selecting.
 */
export function listenForGestures(picture: HTMLElement, current: () => Orbit): void {
  const gestures = new Gestures(current, () => Math.min(picture.clientWidth, picture.clientHeight));
  picture.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    gestures.down(event.pointerId, event.clientX, event.clientY, event.timeStamp);
    picture.setPointerCapture(event.pointerId); // goes on over the buttons
  });
  picture.addEventListener('pointermove', (event) => {
    // Let go where nobody told us, such as in the menu that Ctrl and a click open on a Mac.
    if (event.buttons === 0) return gestures.cancel(event.pointerId);
    gestures.move(event.pointerId, event.clientX, event.clientY);
  });
  picture.addEventListener('pointerup', (event) => gestures.up(event.pointerId, event.timeStamp));
  picture.addEventListener('pointercancel', (event) => gestures.cancel(event.pointerId));
  picture.addEventListener('lostpointercapture', (event) => gestures.cancel(event.pointerId));
  let rest: ReturnType<typeof setTimeout> | undefined;
  picture.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault(); // or a pinch on a trackpad would enlarge the page
      gestures.wheel(event.deltaY, event.deltaMode, event.ctrlKey);
      clearTimeout(rest);
      const orbit = current();
      rest = setTimeout(() => orbit.settle(), WHEEL_REST_MS);
    },
    { passive: false },
  );
}
