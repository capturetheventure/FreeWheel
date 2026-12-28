import { createContext } from 'preact';
import { useContext, useLayoutEffect, useReducer } from 'preact/hooks';
import type { ViewSettings } from './view';

export const ViewContext = createContext<ViewSettings>(null as unknown as ViewSettings);

/** The settings of the view. The component is drawn again when one of them changes. */
export function useView(): ViewSettings {
  const view = useContext(ViewContext);
  const [, render] = useReducer<number, void>((n) => n + 1, 0);
  useLayoutEffect(() => view.subscribe(() => render()), [view]);
  return view;
}
