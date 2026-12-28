import type { LoadingState } from './loading';

/**
 * In front of the 3D view until there is a first world. It is part of the page
 * itself (`index.html`), because loading the program takes a while already.
 */
export function openCurtainWhenReady(curtain: HTMLElement, loading: LoadingState): void {
  const text = curtain.querySelector<HTMLElement>('.curtain-text')!;
  const bar = curtain.querySelector<HTMLElement>('.bar i')!;
  const stop = loading.subscribe(() => {
    if (!loading.first) {
      stop();
      curtain.dataset.open = '';
      // A hidden tab may never finish the fade.
      setTimeout(() => curtain.remove(), 1000);
      return;
    }
    const { shown } = loading;
    const working = shown?.state === 'working';
    // A failure has its own message, with a button to try again.
    text.textContent = working ? shown.text : '';
    bar.style.transform = `scaleX(${working ? (shown.share ?? 0) : 0})`;
    for (const part of curtain.querySelectorAll<HTMLElement>('.wheel, .bar')) {
      part.style.visibility = shown?.state === 'failed' ? 'hidden' : '';
    }
  });
}
