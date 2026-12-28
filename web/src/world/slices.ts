/**
 * Lets the page do other things if it is due. Long work awaits it now and
 * then; it throws when the work isn't wanted any more.
 */
export type Pause = () => Promise<void>;

/** The page stays responsive as long as it is held up no longer than this. */
const SLICE_MS = 7;

/** A `Pause` that returns to the page whenever `SLICE_MS` have passed since the last time. */
export function slices(signal?: AbortSignal): Pause {
  let since = performance.now();
  return async () => {
    signal?.throwIfAborted();
    if (performance.now() - since < SLICE_MS) return;
    await nextTask();
    signal?.throwIfAborted();
    since = performance.now();
  };
}

/** Runs work that yields wherever it can be interrupted. If it is given up, its `finally` blocks still run. */
export async function inSlices<T>(work: Generator<void, T>, pause: Pause): Promise<T> {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
    try {
      await pause();
    } catch (error) {
      work.return(undefined as T);
      throw error;
    }
  }
}

/** The same in one go. */
export function atOnce<T>(work: Generator<void, T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

/** Timers would wait 4 ms each time and stop in a hidden tab, messages do neither. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
