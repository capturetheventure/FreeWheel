/** The part of a `World` that matters for replacing one by another. */
export interface Scenery<Look> {
  /** Puts itself into the scene and gets ready to be drawn. */
  enter(): Promise<void>;
  /** Takes itself out of the scene, but could enter again. */
  leave(): void;
  setLook(look: Look): Promise<void>;
  dispose(): void;
}

/**
 * Keeps one world on stage. The next is built completely before the old one is
 * let go, so one that can't be built changes nothing, and its route can be
 * asked for again.
 */
export class Stage<Data extends { key: string }, Look, S extends Scenery<Look>> {
  current: S | null = null;
  private shown: { data: Data; look: Look } | null = null;
  private wanted: Data | null = null;
  private building: AbortController | null = null;

  constructor(
    private readonly build: (data: Data, look: Look, signal: AbortSignal) => Promise<S>,
    /** Called when another world has come on stage, before it is drawn. */
    private readonly changed: (data: Data, world: S) => void,
  ) {}

  /** What is there or on its way. */
  get next(): Data | null {
    return this.wanted;
  }

  /** How the world that is there looks. */
  get look(): Look | null {
    return this.shown?.look ?? null;
  }

  /** False if that road is there already or on its way. Otherwise call `bring`. */
  want(data: Data): boolean {
    if (data.key === this.wanted?.key) return false;
    this.wanted = data;
    this.building?.abort();
    return true;
  }

  /** What `bring` would do now: put on another world, change the look, or nothing. */
  due(look: Look): { world: Data } | 'look' | null {
    const { wanted, shown } = this;
    if (wanted !== null && wanted.key !== shown?.data.key) return { world: wanted };
    return shown && look !== shown.look ? 'look' : null;
  }

  /** Makes the stage show what is wanted by now. Call again only when it is done. */
  async bring(look: Look): Promise<void> {
    const due = this.due(look);
    if (due === 'look') {
      await this.current!.setLook(look);
      this.shown!.look = look; // not before, so that it can be asked for again
    } else if (due) await this.replace(due.world, look);
  }

  private async replace(data: Data, look: Look): Promise<void> {
    const building = new AbortController();
    this.building = building;
    const before = this.current;
    let next: S | null = null;
    try {
      next = await this.build(data, look, building.signal);
      building.signal.throwIfAborted();
      before?.leave();
      await next.enter();
    } catch (error) {
      if (next) {
        next.leave();
        next.dispose();
        await before?.enter();
      }
      if (building.signal.aborted) return; // another road is wanted by now
      if (this.wanted === data) this.wanted = this.shown?.data ?? null;
      throw error;
    } finally {
      this.building = null;
    }
    this.current = next;
    this.shown = { data, look };
    this.changed(data, next);
    before?.dispose();
  }
}
