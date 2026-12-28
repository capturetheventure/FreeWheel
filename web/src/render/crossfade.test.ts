import { expect, it, vi } from 'vitest';
import { Crossfade } from './crossfade';

function setup() {
  const still = {
    style: {} as Record<string, string>,
    setAttribute: () => {},
    getContext: () => ({ drawImage: () => {} }),
    isConnected: true,
  };
  const canvas = { width: 4, height: 3, after: () => {} };
  const uncovered = vi.fn();
  const crossfade = new Crossfade(canvas as never, still as never, uncovered);
  const frames = async (count: number) => {
    for (let i = 0; i < count; i++) {
      crossfade.afterFrame();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  return { crossfade, still, frames, uncovered };
}

it('covers the picture, changes it, and shows the new one after a few frames', async () => {
  const { crossfade, still, frames } = setup();
  let done = () => {};
  const change = vi.fn(() => new Promise<void>((resolve) => (done = resolve)));
  crossfade.to(change);
  await frames(1);
  expect([still.style.opacity, change.mock.calls.length]).toEqual(['1', 0]);
  await frames(5);
  expect([crossfade.changing, still.style.opacity, change.mock.calls.length]).toEqual([true, '1', 1]);
  done();
  await frames(2);
  expect([crossfade.changing, still.style.opacity]).toEqual([false, '1']);
  await frames(2);
  expect(still.style.opacity).toBe('0');
});

it('makes a change that came in the meantime under the same still', async () => {
  const { crossfade, still, frames, uncovered } = setup();
  const second = vi.fn(async () => {});
  crossfade.to(async () => crossfade.to(second));
  await frames(3);
  expect(second).toHaveBeenCalledOnce();
  expect(uncovered).not.toHaveBeenCalled();
  await frames(4);
  expect(still.style.opacity).toBe('0');
  expect(uncovered).toHaveBeenCalledOnce();
});

it('uncovers the old picture if a change fails', async () => {
  const { crossfade, still, frames } = setup();
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  crossfade.to(() => Promise.reject(new Error('no')));
  await frames(8);
  expect([error.mock.calls.length, crossfade.changing, still.style.opacity]).toEqual([1, false, '0']);
  error.mockRestore();
});
