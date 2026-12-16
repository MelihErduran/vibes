import { describe, expect, it } from 'vitest';
import type { Playback, UnavailableReason } from '@shared/now-playing';
import { describeSpotifyStep } from './setup-text';

const unavailable = (reason: UnavailableReason): Playback => ({ status: 'unavailable', reason });

describe('what the setup says about Spotify', () => {
  it('is connected once Spotify answers anything, also that nothing is playing', () => {
    expect(describeSpotifyStep({ status: 'idle', reason: 'no-track' }, false)).toMatchObject({
      connected: true,
      refused: false,
    });
  });

  it('waits for the answer to the question, and for Spotify to be open', () => {
    for (const reason of ['starting', 'source-failed', 'not-running'] as const) {
      expect(describeSpotifyStep(unavailable(reason), false)).toMatchObject({
        connected: false,
        refused: false,
      });
    }
  });

  it('says where to allow it after a no', () => {
    const { refused, detail } = describeSpotifyStep(unavailable('not-authorized'), false);
    expect(refused).toBe(true);
    expect(detail).toContain('System Settings');
    expect(describeSpotifyStep(unavailable('not-authorized'), true).detail).toContain('terminal');
  });
});
