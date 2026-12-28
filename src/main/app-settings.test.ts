import { describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@shared/app-settings';
import { createAppSettings } from './app-settings';
import type { HotkeysOwner } from './hotkeys';
import type { JsonValue } from './store/store';

function rig(stored: JsonValue | null = null, setSetting = vi.fn(), of = 'youtube-controls') {
  const onChange = vi.fn<(settings: AppSettings) => void>();
  const owner = createAppSettings({
    login: { get: () => null, set: vi.fn() },
    hotkeys: { current: () => ({}) } as unknown as HotkeysOwner,
    store: { getSetting: (key) => (key === of ? stored : null), setSetting },
    onChange,
  });
  return { owner, onChange, setSetting };
}

describe('YouTube’s own controls', () => {
  it('are off until asked for, and then kept', () => {
    const { owner, onChange, setSetting } = rig();
    expect(owner.current().youtubeControls).toBe(false);
    owner.setYouTubeControls(false);
    expect(onChange).not.toHaveBeenCalled();

    owner.setYouTubeControls(true);
    expect(onChange.mock.lastCall?.[0].youtubeControls).toBe(true);
    expect(setSetting).toHaveBeenCalledExactlyOnceWith('youtube-controls', true);
    expect(rig(true).owner.current().youtubeControls).toBe(true);
    expect(rig('yes').owner.current().youtubeControls).toBe(false);
  });

  it('hold for the session when they cannot be stored', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const full = vi.fn(() => {
      throw new Error('disk full');
    });
    const { owner, onChange } = rig(null, full);
    owner.setYouTubeControls(true);
    expect(owner.current().youtubeControls).toBe(true);
    expect(onChange).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe('the debug panel', () => {
  it('is off until asked for, and then kept', () => {
    const { owner, onChange, setSetting } = rig();
    expect(owner.current().debugPanel).toBe(false);
    owner.setDebugPanel(false);
    expect(onChange).not.toHaveBeenCalled();

    owner.setDebugPanel(true);
    expect(onChange.mock.lastCall?.[0]).toMatchObject({ debugPanel: true, youtubeControls: false });
    expect(setSetting).toHaveBeenCalledExactlyOnceWith('debug-panel', true);
    expect(rig(true, vi.fn(), 'debug-panel').owner.current().debugPanel).toBe(true);
  });
});
