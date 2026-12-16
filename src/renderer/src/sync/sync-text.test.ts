import { describe, expect, it } from 'vitest';
import { VIDEO_OVER } from './sync-text';

describe('the words', () => {
  it('say what happens when the video ends before the song', () => {
    expect(VIDEO_OVER).toEqual({
      title: 'The video has ended',
      detail: 'The song plays on in Spotify.',
      needsAction: false,
    });
  });
});
