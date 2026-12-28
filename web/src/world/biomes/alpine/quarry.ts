import { carve, type Block, type Rock } from './carve';

/** More would only wait for each other's memory. */
const MOST_WORKERS = 6;

/**
 * Carves massifs in workers, several at a time, while the page goes on with
 * the rest of the world. Without workers it does the work itself, in slices.
 */
export class Quarry {
  private readonly rocks: (Rock | undefined)[];
  private readonly waiting: number[];
  private readonly workers: Worker[] = [];

  constructor(private readonly blocks: readonly Block[]) {
    this.rocks = blocks.map(() => undefined);
    // The most work first, so that none of it is left over at the end.
    const work = ({ length, coarse }: Block) => length / coarse;
    this.waiting = blocks.map((_, i) => i).sort((a, b) => work(blocks[b]!) - work(blocks[a]!));
    if (typeof Worker === 'undefined') return;
    const spare = Math.max((navigator.hardwareConcurrency || 4) - 2, 1);
    for (let i = 0; i < Math.min(blocks.length, spare, MOST_WORKERS); i++) this.hire();
  }

  /** The rock of one massif. */
  *fetch(i: number): Generator<void, Rock> {
    while (!this.rocks[i] && this.workers.length > 0) yield;
    const rock = this.rocks[i] ?? (yield* carve(this.blocks[i]!));
    this.rocks[i] = undefined;
    return rock;
  }

  dispose(): void {
    for (const worker of this.workers.splice(0)) worker.terminate();
  }

  private hire(): void {
    const worker = new Worker(new URL('./quarry.worker.ts', import.meta.url), { type: 'module' });
    this.workers.push(worker);
    let at: number | undefined;
    const next = () => {
      at = this.waiting.shift();
      if (at === undefined) this.dismiss(worker);
      else worker.postMessage(this.blocks[at]!);
    };
    worker.onmessage = ({ data }: MessageEvent<Rock>) => {
      this.rocks[at!] = data;
      next();
    };
    // Whatever is missing in the end, `fetch` does itself.
    worker.onerror = () => this.dismiss(worker);
    next();
  }

  private dismiss(worker: Worker): void {
    worker.terminate();
    const i = this.workers.indexOf(worker);
    if (i >= 0) this.workers.splice(i, 1);
  }
}
