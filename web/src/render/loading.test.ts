import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LoadingState, SHOW_AFTER_MS, SHOWN_AT_LEAST_MS } from './loading';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** With a world to look at already. */
function later() {
  const loading = new LoadingState();
  loading.begin('Building Polder Ring');
  loading.done();
  return loading;
}

const working = (text: string, share: number | null = null) => ({ state: 'working', text, share });

it('says nothing about what is done at once', () => {
  const loading = later();
  const told = vi.fn(() => expect(loading.shown).toBeNull());
  loading.subscribe(told);
  loading.begin('Changing the light');
  vi.advanceTimersByTime(SHOW_AFTER_MS - 1);
  loading.done();
  vi.advanceTimersByTime(10_000);
  expect(loading.shown).toBeNull();
});

it('shows the rest after a moment, and until it is done', () => {
  const loading = later();
  loading.begin('Building Larch Pass');
  loading.progress(0.1);
  expect(loading.shown).toBeNull();
  vi.advanceTimersByTime(SHOW_AFTER_MS);
  expect(loading.shown).toEqual(working('Building Larch Pass', 0.1));
  loading.progress(0.6);
  loading.progress(0.4);
  expect(loading.shown).toEqual(working('Building Larch Pass', 0.6));
  vi.advanceTimersByTime(SHOWN_AT_LEAST_MS);
  loading.done();
  expect(loading.shown).toBeNull();
});

it('does not flicker when the work ends just after it was shown', () => {
  const loading = later();
  loading.begin('Changing the light');
  vi.advanceTimersByTime(SHOW_AFTER_MS + 20);
  loading.done();
  vi.advanceTimersByTime(SHOWN_AT_LEAST_MS - 21);
  expect(loading.shown).not.toBeNull();
  vi.advanceTimersByTime(1);
  expect(loading.shown).toBeNull();
});

it('keeps showing when more work begins before it has gone', () => {
  const loading = later();
  loading.begin('Building Larch Pass');
  vi.advanceTimersByTime(SHOW_AFTER_MS);
  loading.done();
  loading.begin('Changing the light');
  vi.advanceTimersByTime(10_000);
  expect(loading.shown).toEqual(working('Changing the light'));
});

it('names what is being worked on, not what was asked for last', () => {
  const loading = later();
  loading.begin('Building Larch Pass');
  vi.advanceTimersByTime(SHOW_AFTER_MS);
  loading.progress(0.5);
  loading.begin('Changing the light');
  expect(loading.shown).toEqual(working('Building Larch Pass', 0.5));
  loading.turnTo('Changing the light');
  expect(loading.shown).toEqual(working('Changing the light'));
});

it('leaves a failure on screen until it is dismissed or something else is asked for', () => {
  const loading = later();
  const retry = vi.fn();
  const failed = { state: 'failed', text: 'No road', retry };
  loading.begin('Building Larch Pass');
  loading.fail('No road', retry);
  loading.turnTo('Changing the light'); // asked for before that
  loading.progress(0.5);
  loading.done();
  vi.advanceTimersByTime(60_000);
  expect(loading.shown).toEqual(failed);
  loading.dismiss();
  expect(loading.shown).toBeNull();

  loading.fail('No road', retry);
  loading.begin('Building Polder Ring');
  expect(loading.shown).toBeNull();
  vi.advanceTimersByTime(SHOW_AFTER_MS);
  expect(loading.shown).toEqual(working('Building Polder Ring'));
});

it('counts as the first load until there is a world', () => {
  const loading = new LoadingState();
  loading.begin('Building Larch Pass');
  loading.fail('No road', () => {});
  loading.done();
  expect(loading.first).toBe(true);
  loading.begin('Building Larch Pass');
  vi.advanceTimersByTime(SHOW_AFTER_MS);
  loading.done();
  expect([loading.first, loading.shown]).toEqual([false, null]); // the curtain opens slowly enough
});

it('says that the picture is gone, whatever was still under way', () => {
  const loading = new LoadingState();
  const retry = vi.fn();
  loading.begin('Building Larch Pass');
  loading.stop('No picture any more', retry);
  const gone = { state: 'failed', text: 'No picture any more', retry };
  loading.progress(0.5);
  loading.fail("Larch Pass can't be built", vi.fn());
  loading.done();
  loading.begin('Changing the light');
  vi.advanceTimersByTime(10_000);
  expect(loading.shown).toEqual(gone);
  expect(loading.first).toBe(true); // the curtain stays closed

  loading.dismiss();
  loading.begin('Building Polder Ring');
  vi.advanceTimersByTime(10_000);
  expect(loading.shown).toBeNull();
});
