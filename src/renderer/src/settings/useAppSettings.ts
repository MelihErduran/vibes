import type { AppSettings } from '@shared/app-settings';
import { useBridgeState } from '../useBridgeState';

const get = (): Promise<AppSettings | null> => window.vibes.getAppSettings();
const onChange = (listener: (settings: AppSettings) => void): (() => void) =>
  window.vibes.onAppSettings(listener);

/** The settings as the main process last said; null until it has. */
export function useAppSettings(): AppSettings | null {
  return useBridgeState<AppSettings | null>(null, get, onChange);
}
