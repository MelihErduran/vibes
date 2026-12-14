import { describe, expect, it } from 'vitest';
import type { Playback } from '@shared/now-playing';
import { describeEmptyState } from './empty-state';

type EmptyPlayback = Exclude<Playback, { status: 'track' }>;

const every: EmptyPlayback[] = [
  { status: 'unavailable', reason: 'starting' },
  { status: 'unavailable', reason: 'not-running' },
  { status: 'unavailable', reason: 'not-authorized' },
  { status: 'unavailable', reason: 'source-failed' },
  { status: 'idle', reason: 'no-track' },
  { status: 'idle', reason: 'ad' },
  { status: 'idle', reason: 'episode' },
  { status: 'idle', reason: 'unsupported' },
];

describe('describeEmptyState', () => {
  it('has a distinct title and a detail for every reason', () => {
    const titles = every.map((playback) => describeEmptyState(playback, { devBuild: false }).title);
    expect(new Set(titles).size).toBe(every.length);
    for (const playback of every) {
      const text = describeEmptyState(playback, { devBuild: false });
      expect(text.title).not.toBe('');
      expect(text.detail).not.toBe('');
    }
  });

  it('asks for action only when macOS refused the permission, and says where to fix it', () => {
    for (const playback of every) {
      const text = describeEmptyState(playback, { devBuild: false });
      expect(text.needsAction).toBe(playback.reason === 'not-authorized');
    }
    const text = describeEmptyState(
      { status: 'unavailable', reason: 'not-authorized' },
      { devBuild: false },
    );
    expect(text.detail).toContain('System Settings > Privacy & Security > Automation');
    expect(text.detail).toContain('under vibes');
  });

  it('points a development build at the terminal, which holds the permission there', () => {
    const text = describeEmptyState(
      { status: 'unavailable', reason: 'not-authorized' },
      { devBuild: true },
    );
    expect(text.detail).toContain('System Settings > Privacy & Security > Automation');
    expect(text.detail).toContain('terminal');
    expect(text.needsAction).toBe(true);
  });

  it('changes nothing else for a development build', () => {
    for (const playback of every.filter(({ reason }) => reason !== 'not-authorized')) {
      expect(describeEmptyState(playback, { devBuild: true })).toEqual(
        describeEmptyState(playback, { devBuild: false }),
      );
    }
  });

  it('says plainly that podcasts are not followed', () => {
    const text = describeEmptyState({ status: 'idle', reason: 'episode' }, { devBuild: false });
    expect(text.detail).toBe('vibes only follows music.');
  });

  it('says that something is playing, not that nothing is, when vibes does not follow it', () => {
    const text = describeEmptyState({ status: 'idle', reason: 'unsupported' }, { devBuild: false });
    expect(text.title).toBe('Spotify is playing something vibes does not follow');
    expect(text.detail).toBe('vibes only follows music tracks.');
  });

  it('never offers to control Spotify', () => {
    for (const playback of every) {
      const { title, detail } = describeEmptyState(playback, { devBuild: false });
      expect(`${title} ${detail}`).not.toMatch(/\b(click|press|tap|button)\b/i);
    }
  });
});
