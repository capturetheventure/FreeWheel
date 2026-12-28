/**
 * Moving between the buttons on screen with four directions, for remotes and
 * arrow keys. The browser itself only offers Tab, which no remote has.
 */

export type Direction = 'up' | 'down' | 'left' | 'right';

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * The box to go to from `from`, or -1. Prefers what lies straight ahead over
 * what is closer but off to the side.
 */
export function nextBox(from: Box, boxes: readonly Box[], direction: Direction): number {
  let best = -1;
  let bestScore = Infinity;
  boxes.forEach((box, i) => {
    const ahead = distanceAhead(from, box, direction);
    if (ahead === null) return;
    const vertical = direction === 'up' || direction === 'down';
    const aside = vertical
      ? gap(from.left, from.right, box.left, box.right)
      : gap(from.top, from.bottom, box.top, box.bottom);
    const score = ahead + 3 * aside;
    if (score < bestScore) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

/** From edge to edge, or `null` if `to` isn't in that direction at all. */
function distanceAhead(from: Box, to: Box, direction: Direction): number | null {
  const [edge, start] = {
    up: [from.top, to.bottom],
    down: [to.top, from.bottom],
    left: [from.left, to.right],
    right: [to.left, from.right],
  }[direction] as [number, number];
  // Neighbours may touch, or overlap by a border.
  return edge - start >= -2 ? Math.max(0, edge - start) : null;
}

/** How far apart two intervals are; 0 if they overlap. */
const gap = (a0: number, a1: number, b0: number, b1: number): number =>
  Math.max(0, b0 - a1, a0 - b1);

/** What the rider is looking at: the open dialog, or else the page's screen. */
function layer(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.ui dialog[open]') ?? document.querySelector('.ui main');
}

/** Buttons only: a text field would swallow the keys that lead out of it. */
function buttons(root: HTMLElement): HTMLButtonElement[] {
  return [...root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].filter(
    (button) => button.getClientRects().length > 0,
  );
}

function marked(root: HTMLElement): HTMLElement | null {
  const focused = document.activeElement;
  return focused instanceof HTMLElement && focused !== root && root.contains(focused)
    ? focused
    : null;
}

const mainButton = (all: HTMLButtonElement[]): HTMLButtonElement | undefined =>
  all.find((button) => button.matches('.button-primary, .is-first')) ?? all[0];

function mark(button: HTMLElement): void {
  // Browsers hide the outline of what a script focuses after a click.
  document.documentElement.dataset.steering = '';
  button.focus();
  button.scrollIntoView({ block: 'nearest' });
}

export function moveFocus(direction: Direction): void {
  const root = layer();
  if (!root) return;
  const all = buttons(root);
  const current = marked(root);
  if (!current) {
    const start = mainButton(all);
    if (start) mark(start);
    return;
  }
  const others = all.filter((button) => button !== current);
  const boxes = others.map((button) => button.getBoundingClientRect());
  const next = nextBox(current.getBoundingClientRect(), boxes, direction);
  if (next !== -1) return mark(others[next]!);
  // At an edge, sideways goes through the buttons in reading order, so that
  // every one of them can be reached.
  if (direction === 'up' || direction === 'down') return mark(current); // visibly, at least
  const index = all.indexOf(current as HTMLButtonElement);
  const neighbour = all[index + (direction === 'right' ? 1 : -1)];
  if (index !== -1 && neighbour) mark(neighbour);
}

/** `orMain`: with none marked, the main one. */
export function pressMarked(orMain = true): void {
  const root = layer();
  if (!root) return;
  const target = marked(root);
  if (!target && !orMain) return;
  (target instanceof HTMLButtonElement ? target : mainButton(buttons(root)))?.click();
}

/** Whether arrows or a remote have moved the mark, rather than a screen its focus. */
export const isSteering = (): boolean => 'steering' in document.documentElement.dataset;

/** Whether there is a marked button on the screen itself, by remote, arrows or Tab. */
export function isMarked(): boolean {
  const root = document.querySelector<HTMLElement>('.ui main');
  const button = root && marked(root);
  return button != null && (isSteering() || button.matches(':focus-visible'));
}

/** No button is marked any more. */
export function unmark(): void {
  forgetSteering();
  (document.activeElement as HTMLElement | null)?.blur?.();
}

/** Back to the mouse: the outline goes by the browser's own rules again. */
export function forgetSteering(): void {
  delete document.documentElement.dataset.steering;
}
