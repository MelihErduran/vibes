import { describe, expect, it } from 'vitest';
import { createStripPresence, playerTakesMouse, STRIP_MS, type StripPhase } from './strip-presence';

/** One timer at a time is all the strip may have, so one is all this holds. */
function harness() {
  let now = 1_000;
  let timer: { run: () => void; at: number } | null = null;
  let resting = false;
  const presence = createStripPresence(
    {
      now: () => now,
      set: (run, delayMs) => {
        expect(timer).toBeNull();
        return (timer = { run, at: now + delayMs });
      },
      clear: (handle) => {
        if (timer === handle) timer = null;
      },
    },
    () => resting,
  );
  const phases: StripPhase[] = [];
  presence.subscribe(() => phases.push(presence.phase()));
  return {
    presence,
    phases,
    rest: (on: boolean) => {
      resting = on;
    },
    timers: () => (timer === null ? 0 : 1),
    pass(ms: number) {
      const end = now + ms;
      for (;;) {
        const due: { run: () => void; at: number } | null = timer;
        if (due === null || due.at > end) break;
        now = due.at;
        timer = null;
        due.run();
      }
      now = end;
    },
  };
}

describe('the strip in full screen', () => {
  it('goes after a while, with a moment before in which the mouse over the player is heard', () => {
    const h = harness();
    h.presence.wake(STRIP_MS.moved);
    h.pass(STRIP_MS.moved - 1);
    expect(h.phases).toEqual([]);
    h.pass(1);
    expect(h.phases).toEqual(['listening']);
    h.pass(STRIP_MS.listening);
    expect(h.phases).toEqual(['listening', 'hidden']);
    expect(h.timers()).toBe(0);
  });

  it('stays while the mouse keeps moving over the player', () => {
    const h = harness();
    h.presence.wake(STRIP_MS.moved);
    for (let i = 0; i < 5; i += 1) {
      h.pass(STRIP_MS.moved + 50);
      h.presence.wake(STRIP_MS.moved);
    }
    expect(h.phases).not.toContain('hidden');
    expect(h.presence.phase()).toBe('shown');
  });

  it('is back at the first move, and at the next song for longer', () => {
    const h = harness();
    h.presence.wake(STRIP_MS.moved);
    h.pass(60_000);
    h.presence.wake(STRIP_MS.song);
    expect(h.presence.phase()).toBe('shown');
    // A move meanwhile does not cut that short.
    h.pass(1_000);
    h.presence.wake(STRIP_MS.moved);
    h.pass(STRIP_MS.song - 1_001);
    expect(h.presence.phase()).toBe('shown');
    h.pass(1);
    expect(h.presence.phase()).toBe('listening');
  });

  it('stays while the mouse rests on it', () => {
    const h = harness();
    h.rest(true);
    h.presence.wake(STRIP_MS.moved);
    h.pass(60_000);
    expect(h.phases).toEqual([]);
    h.rest(false);
    h.pass(STRIP_MS.moved + STRIP_MS.listening);
    expect(h.presence.phase()).toBe('hidden');
  });

  it('shows and runs no timer out of full screen', () => {
    const h = harness();
    h.presence.wake(STRIP_MS.song);
    h.pass(60_000);
    h.presence.rest();
    expect(h.presence.phase()).toBe('shown');
    expect(h.timers()).toBe(0);
  });
});

describe('the mouse over the player', () => {
  const PHASES: readonly StripPhase[] = ['shown', 'listening', 'hidden'];

  it("is never the player's in full screen, whatever the strip does", () => {
    for (const phase of PHASES) {
      expect(playerTakesMouse({ mode: 'full', youtubeControls: false, phase })).toBe(false);
    }
  });

  it("is the player's while the strip shows, with YouTube's own controls on", () => {
    const taking = PHASES.filter((phase) =>
      playerTakesMouse({ mode: 'full', youtubeControls: true, phase }),
    );
    expect(taking).toEqual(['shown']);
  });

  it("is always the player's in the normal window and the mini player", () => {
    for (const mode of ['normal', 'mini'] as const) {
      for (const youtubeControls of [false, true]) {
        for (const phase of PHASES) {
          expect(playerTakesMouse({ mode, youtubeControls, phase })).toBe(true);
        }
      }
    }
  });
});
