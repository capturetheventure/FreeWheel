const FADE_MS = 700;
/** Frames drawn behind the old picture first: shadows and lit air need two. */
const FRAMES_BEHIND = 3;

type Change = () => Promise<void>;

/**
 * Changes something that takes the picture away for a moment. The last frame
 * stays on screen while the change is made, then fades into the new picture.
 */
export class Crossfade {
  private change: Change | null = null;
  private phase: 'idle' | 'covered' | 'changing' | 'changed' = 'idle';
  private frames = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly still = document.createElement('canvas'),
    /** Called when the still gives way to the picture as it is now. */
    private readonly uncovered: () => void = () => {},
  ) {
    this.still.setAttribute('aria-hidden', 'true');
    this.still.className = 'still';
  }

  /** The latest change counts if several are asked for at once. */
  to(change: Change): void {
    this.change = change;
  }

  /** While this is true, there is nothing to draw and the canvas has no picture. */
  get changing(): boolean {
    return this.phase === 'changing';
  }

  /**
   * Call in every animation frame; right after drawing if there was anything
   * to draw, while the canvas still has its picture.
   */
  afterFrame(): void {
    if (this.phase === 'changed' && ++this.frames >= FRAMES_BEHIND) {
      this.phase = 'idle';
      // What was asked for in the meantime starts under the same still.
      if (this.change === null) {
        this.still.style.transition = `opacity ${FADE_MS}ms ease`;
        this.still.style.opacity = '0';
        this.uncovered();
      }
    }
    if (this.phase === 'covered' && ++this.frames >= 2) {
      // The browser has shown the still by now; it can stay as long as this takes.
      this.phase = 'changing';
      void this.run();
      return;
    }
    if (this.change !== null && this.phase === 'idle') this.cover();
  }

  private async run(): Promise<void> {
    while (this.change !== null) {
      const { change } = this;
      this.change = null;
      try {
        await change();
      } catch (error) {
        console.error(error);
      }
    }
    this.phase = 'changed';
    this.frames = 0;
  }

  private cover(): void {
    const { still, canvas } = this;
    still.width = canvas.width;
    still.height = canvas.height;
    still.getContext('2d')!.drawImage(canvas, 0, 0);
    still.style.transition = 'none';
    still.style.opacity = '1';
    if (!still.isConnected) canvas.after(still);
    this.phase = 'covered';
    this.frames = 0;
  }
}
