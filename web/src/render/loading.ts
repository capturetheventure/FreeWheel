/** What is done in less than this is never mentioned. */
export const SHOW_AFTER_MS = 150;
/** What has been mentioned stays long enough to be read. */
export const SHOWN_AT_LEAST_MS = 700;

export type Loading =
  /** `share` is how much is done, from 0 to 1, or `null` if there is no telling. */
  | { state: 'working'; text: string; share: number | null }
  | { state: 'failed'; text: string; retry: () => void };

/**
 * What there is to say while the picture of the world is being changed. Only
 * decides what and when; `Curtain` and the screens show it.
 */
export class LoadingState {
  /** To be shown now. */
  shown: Loading | null = null;
  /** Until there has been a world to look at. */
  first = true;
  private work: { text: string; share: number | null } | null = null;
  private showing: ReturnType<typeof setTimeout> | undefined;
  private hiding: ReturnType<typeof setTimeout> | undefined;
  private shownAt = -Infinity;
  private stopped = false;
  private readonly listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Something was asked for. An earlier failure is no longer news. */
  begin(text: string): void {
    if (this.stopped) return;
    if (this.shown?.state === 'failed') this.show(null);
    if (this.work === null) this.turnTo(text);
  }

  /** This is what is being worked on now. */
  turnTo(text: string): void {
    if (this.stopped || this.work?.text === text || this.shown?.state === 'failed') return;
    clearTimeout(this.hiding);
    const before = this.work;
    this.work = { text, share: null };
    if (this.shown) this.showWork();
    else if (before === null) this.showing = setTimeout(() => this.showWork(), SHOW_AFTER_MS);
  }

  /** Never goes back while the work is the same. */
  progress(share: number): void {
    if (this.work === null || share <= (this.work.share ?? -1)) return;
    this.work = { ...this.work, share: Math.min(share, 1) };
    if (this.shown?.state === 'working') this.showWork();
  }

  fail(text: string, retry: () => void): void {
    if (this.stopped) return;
    this.settle();
    this.show({ state: 'failed', text, retry });
  }

  /** There won't be a picture any more. Nothing that is still under way changes that. */
  stop(text: string, retry: () => void): void {
    this.fail(text, retry);
    this.stopped = true;
  }

  /** The new picture is there. A failure stays until it is dismissed. */
  done(): void {
    if (this.stopped) return;
    this.settle();
    if (this.shown?.state === 'failed') return;
    const { first } = this;
    this.first = false;
    const left = this.shownAt + SHOWN_AT_LEAST_MS - performance.now();
    // The curtain takes its time to open, so it can't flicker.
    if (first || this.shown === null || left <= 0) this.show(null);
    else this.hiding = setTimeout(() => this.show(null), left);
  }

  dismiss(): void {
    if (this.shown?.state === 'failed') this.show(null);
  }

  private settle(): void {
    clearTimeout(this.showing);
    clearTimeout(this.hiding);
    this.work = null;
  }

  private showWork(): void {
    if (this.work === null) return;
    if (this.shown === null) this.shownAt = performance.now();
    this.show({ state: 'working', ...this.work });
  }

  private show(next: Loading | null): void {
    this.shown = next;
    this.tell();
  }

  private tell(): void {
    for (const listener of this.listeners) listener();
  }
}
