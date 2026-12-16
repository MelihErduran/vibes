/** How the window is shown, as the main process last said (src/shared/view.ts). */
import { INITIAL_VIEW, type ViewState } from '@shared/view';
import { useBridgeState } from '../useBridgeState';

const get = (): Promise<ViewState> => window.vibes.getView();
const onChange = (listener: (view: ViewState) => void): (() => void) =>
  window.vibes.onView(listener);

export function useView(): ViewState {
  return useBridgeState(INITIAL_VIEW, get, onChange);
}
