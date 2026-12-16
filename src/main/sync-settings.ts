/**
 * The app's sync settings (src/shared/sync.ts): one value for the whole app, the output latency
 * of the listener's headphones or speakers. The main process owns it and keeps it in the store's
 * `settings` table under one key; the UI asks for it once, is sent it whenever it changes, and
 * changes it only through `setOutputLatency`.
 *
 * Settings are the user's (D-033): kept through a damaged file (salvage.ts copies the table), and
 * never thrown away for being a cache. What is read is checked with the same parser the preload
 * uses, and anything that does not pass (a value from a later version of vibes, a hand edit)
 * reads as the defaults, without being overwritten until the user sets a value. A write that
 * fails changes nothing: the UI keeps the value it was last sent, which is the one in force.
 */
import {
  DEFAULT_SYNC_SETTINGS,
  isOutputLatencySeconds,
  parseSyncSettings,
  roundToMs,
  type SyncSettings,
} from '@shared/sync';
import type { Store } from './store/store';

/** The key in the store's `settings` table. */
export const SYNC_SETTINGS_KEY = 'sync';

export interface SyncSettingsOwner {
  /** The settings in force. */
  current(): SyncSettings;
  /**
   * Sets the output latency, in whole milliseconds. False when it was not a latency vibes
   * accepts (`isOutputLatencySeconds`) or could not be stored; nothing changed then.
   */
  setOutputLatency(seconds: number): boolean;
}

export interface SyncSettingsOptions {
  store: Pick<Store, 'getSetting' | 'setSetting'>;
  /** Called with the new settings, and only when they changed. */
  onChange: (settings: SyncSettings) => void;
}

export function createSyncSettings({ store, onChange }: SyncSettingsOptions): SyncSettingsOwner {
  let settings = read();

  function read(): SyncSettings {
    try {
      return parseSyncSettings(store.getSetting(SYNC_SETTINGS_KEY)) ?? DEFAULT_SYNC_SETTINGS;
    } catch {
      // A store that cannot be read at all (closed, a failing disk): this session runs on the
      // defaults, and the stored value is left alone.
      return DEFAULT_SYNC_SETTINGS;
    }
  }

  return {
    current: () => settings,

    setOutputLatency(seconds) {
      if (!isOutputLatencySeconds(seconds)) return false;
      const next: SyncSettings = { ...settings, outputLatencySeconds: roundToMs(seconds) };
      if (next.outputLatencySeconds === settings.outputLatencySeconds) return true;
      try {
        store.setSetting(SYNC_SETTINGS_KEY, { outputLatencySeconds: next.outputLatencySeconds });
      } catch {
        return false;
      }
      settings = next;
      onChange(settings);
      return true;
    },
  };
}
