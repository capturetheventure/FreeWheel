import { createContext } from 'preact';
import { useContext, useLayoutEffect, useReducer } from 'preact/hooks';
import type { Loading, LoadingState } from '../../render/loading';
import { Button } from '../components/controls';

export const LoadingContext = createContext<LoadingState>(null as unknown as LoadingState);

/** What to say about the 3D view right now. The curtain speaks for the first world. */
export function useLoading(): Loading | null {
  const loading = useContext(LoadingContext);
  const [, render] = useReducer<number, void>((n) => n + 1, 0);
  useLayoutEffect(() => loading.subscribe(() => render()), [loading]);
  const { shown, first } = loading;
  return first && shown?.state === 'working' ? null : shown;
}

/** Over the 3D view while that is being changed, or when it couldn't be. */
export function LoadingNote() {
  const loading = useContext(LoadingContext);
  const shown = useLoading();
  return (
    <div class="loading-place">
      <div role="status">
        {shown?.state === 'working' && (
          <div class="loading">
            <span class="wheel" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <circle cx="12" cy="12" r="10" />
                <path d="M12 12V2M12 12l9.5 3.1M12 12l5.9 8.1M12 12l-5.9 8.1M12 12L2.5 15.1" />
              </svg>
            </span>
            <span class="loading-text">{shown.text}</span>
            {shown.share !== null && (
              <span class="bar" aria-hidden="true">
                <i style={{ transform: `scaleX(${shown.share})` }} />
              </span>
            )}
          </div>
        )}
      </div>
      {shown?.state === 'failed' && (
        <div class="loading loading-failed" role="alert">
          <p>{shown.text}</p>
          <Button onPress={shown.retry}>Try again</Button>
          <Button kind="quiet" onPress={() => loading.dismiss()}>
            Close
          </Button>
        </div>
      )}
    </div>
  );
}
