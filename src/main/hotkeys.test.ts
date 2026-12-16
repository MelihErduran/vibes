import { describe, expect, it } from 'vitest';
import { DEFAULT_HOTKEYS, type HotkeyCommand } from '@shared/hotkeys';
import { createHotkeys, HOTKEYS_SETTINGS_KEY, type HotkeysOwner } from './hotkeys';
import type { JsonValue } from './store/store';

interface Rig {
  owner: HotkeysOwner;
  /** What macOS has registered: press one. */
  registered: Map<string, () => void>;
  ran: HotkeyCommand[];
  stored: () => unknown;
}

function rig(options: { stored?: JsonValue; taken?: string[]; failing?: boolean } = {}): Rig {
  const registered = new Map<string, () => void>();
  const ran: HotkeyCommand[] = [];
  let stored: unknown = options.stored;
  const owner = createHotkeys({
    store: {
      getSetting: (key) => (key === HOTKEYS_SETTINGS_KEY ? (stored as JsonValue) : undefined),
      setSetting: (_key, value) => {
        if (options.failing === true) throw new Error('disk full');
        stored = value;
      },
    },
    shortcuts: {
      register: (accelerator, run) => {
        if (options.taken?.includes(accelerator) === true || registered.has(accelerator)) {
          return false;
        }
        registered.set(accelerator, run);
        return true;
      },
      unregister: (accelerator) => registered.delete(accelerator),
    },
    run: (command) => ran.push(command),
  });
  return { owner, registered, ran, stored: () => stored };
}

const NEW = 'Control+Shift+Command+P';

describe('the hotkeys', () => {
  it('start with the defaults, and run their command', () => {
    const { owner, registered, ran } = rig();
    expect(owner.current().mini).toEqual({ accelerator: DEFAULT_HOTKEYS.mini, status: 'on' });
    expect([...registered.keys()].sort()).toEqual(Object.values(DEFAULT_HOTKEYS).sort());
    registered.get(DEFAULT_HOTKEYS['wrong-video'] ?? '')?.();
    expect(ran).toEqual(['wrong-video']);
  });

  it('keep what the user chose, and only that', () => {
    const { owner, registered, stored } = rig();
    owner.set('mini', NEW);
    owner.set('nudge-back', null);
    expect(stored()).toEqual({ mini: NEW, 'nudge-back': null });
    expect(registered.has(DEFAULT_HOTKEYS.mini ?? '')).toBe(false);
    expect(registered.has(NEW)).toBe(true);
    expect(owner.current()['nudge-back']).toEqual({ accelerator: null, status: 'off' });

    const again = rig({ stored: stored() as JsonValue });
    expect(again.owner.current().mini.accelerator).toBe(NEW);
    expect(again.owner.current()['nudge-back'].status).toBe('off');
    expect(again.owner.current()['nudge-ahead'].status).toBe('on');
    again.owner.reset();
    expect(again.owner.current().mini.accelerator).toBe(DEFAULT_HOTKEYS.mini);
  });

  it('say when macOS refused one, and still have the others', () => {
    const { owner } = rig({ taken: [DEFAULT_HOTKEYS.mini ?? ''] });
    expect(owner.current().mini.status).toBe('taken');
    expect(owner.current()['full-screen'].status).toBe('on');
  });

  it('never have one shortcut for two commands', () => {
    const { owner, registered, ran } = rig();
    owner.set('mini', DEFAULT_HOTKEYS['full-screen']);
    expect(owner.current().mini.status).toBe('on');
    expect(owner.current()['full-screen']).toEqual({ accelerator: null, status: 'off' });
    registered.get(DEFAULT_HOTKEYS['full-screen'] ?? '')?.();
    expect(ran).toEqual(['mini']);
  });

  it('do nothing while one is being recorded, and are back afterwards', () => {
    const { owner, registered } = rig();
    owner.pause(true);
    expect(registered.size).toBe(0);
    owner.set('mini', NEW);
    expect(owner.current().mini.status).toBe('on');
    expect(registered.size).toBe(0);
    owner.pause(false);
    expect(registered.has(NEW)).toBe(true);
    expect(registered.size).toBe(Object.keys(DEFAULT_HOTKEYS).length);
    owner.stop();
    expect(registered.size).toBe(0);
  });

  it('read a damaged setting as the defaults, value by value', () => {
    const { owner } = rig({ stored: { mini: 'Command+Q', 'full-screen': null, 'wrong-video': 7 } });
    expect(owner.current().mini.accelerator).toBe(DEFAULT_HOTKEYS.mini);
    expect(owner.current()['full-screen'].status).toBe('off');
    expect(owner.current()['wrong-video'].accelerator).toBe(DEFAULT_HOTKEYS['wrong-video']);
    expect(rig({ stored: 'nonsense' }).owner.current().mini.status).toBe('on');
  });

  it('work for the session when the store cannot be written', () => {
    const { owner } = rig({ failing: true });
    owner.set('mini', NEW);
    expect(owner.current().mini).toEqual({ accelerator: NEW, status: 'on' });
  });
});
