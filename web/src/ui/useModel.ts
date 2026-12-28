import { createContext } from 'preact';
import { useContext, useLayoutEffect, useReducer, useRef, useState, useEffect } from 'preact/hooks';
import type { AppModel, AppState } from './model';

export const ModelContext = createContext<AppModel>(null as unknown as AppModel);

export const useActions = (): AppModel => useContext(ModelContext);

/** Renders again only when the selected part of the state changes. */
export function useModel<T>(select: (state: AppState) => T): T {
  const model = useContext(ModelContext);
  const [, render] = useReducer<number, void>((n) => n + 1, 0);
  const value = select(model.state);
  const shown = useRef({ value, select });
  shown.current = { value, select };
  useLayoutEffect(
    () =>
      model.subscribe(() => {
        if (!Object.is(shown.current.select(model.state), shown.current.value)) render();
      }),
    [model],
  );
  return value;
}

/** Seconds until a moment on the `performance.now()` clock, counting down. */
export function useCountdown(until: number | null): number {
  const [, render] = useState(0);
  useEffect(() => {
    if (until === null) return;
    const timer = setInterval(() => render((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, [until]);
  return until === null ? 0 : Math.max(1, Math.ceil((until - performance.now()) / 1000));
}
