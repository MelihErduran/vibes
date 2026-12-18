import { describe, expect, it } from 'vitest';
import { INITIAL_SNAPSHOT, type NowPlayingSnapshot } from '@shared/now-playing';
import { createDemoMode, type DemoRun } from './demo-mode';

/** A source that says which it is, and whether it runs. */
function source(name: string) {
  const snapshot = { name } as unknown as NowPlayingSnapshot;
  const state = { running: true, nexts: 0 };
  const run: DemoRun = {
    current: () => snapshot,
    stop: () => {
      state.running = false;
    },
    next: () => {
      state.nexts += 1;
    },
  };
  return { run, snapshot, state };
}

function rig() {
  const log: string[] = [];
  const spotifies: ReturnType<typeof source>[] = [];
  const demos: ReturnType<typeof source>[] = [];
  const mode = createDemoMode({
    startSpotify: () => {
      const started = source(`spotify ${String(spotifies.length + 1)}`);
      spotifies.push(started);
      log.push('spotify');
      return started.run;
    },
    startDemo: () => {
      const started = source(`demo ${String(demos.length + 1)}`);
      demos.push(started);
      log.push('demo');
      return started.run;
    },
    onNoTrack: () => log.push('no track'),
    onSnapshot: (snapshot) => log.push(snapshot === INITIAL_SNAPSHOT ? 'initial' : 'other'),
    onChange: (running) => log.push(running ? 'on' : 'off'),
  });
  return { mode, log, spotifies, demos };
}

describe('demo mode', () => {
  it('reads Spotify once the setup allows it, and not before', () => {
    const { mode, log, spotifies } = rig();
    expect(mode.current()).toBe(INITIAL_SNAPSHOT);
    expect(log).toEqual([]);
    mode.allowSpotify();
    mode.allowSpotify();
    expect(log).toEqual(['spotify']);
    expect(mode.current()).toBe(spotifies[0]?.snapshot);
  });

  it("takes Spotify's place, and gives it back", () => {
    const { mode, log, spotifies, demos } = rig();
    mode.allowSpotify();
    mode.start();
    mode.start();
    expect(spotifies[0]?.state.running).toBe(false);
    expect(mode.running()).toBe(true);
    expect(mode.current()).toBe(demos[0]?.snapshot);
    mode.next();
    expect(demos[0]?.state.nexts).toBe(1);

    mode.end();
    mode.end();
    mode.next();
    expect(demos[0]?.state.running).toBe(false);
    expect(mode.running()).toBe(false);
    expect(mode.current()).toBe(spotifies[1]?.snapshot);
    expect(log).toEqual([
      'spotify',
      'no track',
      'initial',
      'demo',
      'on',
      'no track',
      'initial',
      'off',
      'spotify',
    ]);
  });

  it('leaves Spotify unread after a demo that began before the setup allowed it', () => {
    const { mode, log, spotifies } = rig();
    mode.start();
    mode.allowSpotify(); // the setup went on meanwhile, in another window say
    expect(spotifies).toHaveLength(0);
    mode.end();
    expect(spotifies).toHaveLength(1);

    const { mode: other, log: otherLog } = rig();
    other.start();
    other.end();
    expect(otherLog).toEqual(['demo', 'on', 'no track', 'initial', 'off']);
    expect(other.current()).toBe(INITIAL_SNAPSHOT);
    expect(log.at(-1)).toBe('spotify');
  });

  it('stops whatever runs, and does nothing afterwards', () => {
    const { mode, log, demos } = rig();
    mode.start();
    mode.stop();
    expect(demos[0]?.state.running).toBe(false);
    const count = log.length;
    mode.allowSpotify();
    mode.start();
    mode.end();
    expect(log).toHaveLength(count);
    expect(mode.current()).toBe(INITIAL_SNAPSHOT);
  });
});
