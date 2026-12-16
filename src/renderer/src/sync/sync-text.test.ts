import { describe, expect, it } from 'vitest';
import { NUDGES } from './sync-actions';
import { SYNC_TEXT, VIDEO_OVER, formatOffset, nudgeLabel, nudgeTitle } from './sync-text';

describe('nudgeLabel', () => {
  it('gives each nudge its sign, with a true minus', () => {
    expect(NUDGES.map(nudgeLabel)).toEqual(['−5 s', '−1 s', '−0.1 s', '+0.1 s', '+1 s', '+5 s']);
  });
});

describe('nudgeTitle', () => {
  it('says which way each nudge moves the video, and why one would press it', () => {
    expect(NUDGES.map(nudgeTitle)).toEqual([
      'Video is early: move it back by 5 s',
      'Video is early: move it back by 1 s',
      'Video is early: move it back by 0.1 s',
      'Video is late: move it ahead by 0.1 s',
      'Video is late: move it ahead by 1 s',
      'Video is late: move it ahead by 5 s',
    ]);
  });
});

describe('formatOffset', () => {
  it('gives signed seconds to the millisecond, without trailing zeros', () => {
    expect(formatOffset(12.345)).toBe('+12.345 s');
    expect(formatOffset(1.2)).toBe('+1.2 s');
    expect(formatOffset(1)).toBe('+1.0 s');
    expect(formatOffset(0.05)).toBe('+0.05 s');
    expect(formatOffset(-0.5)).toBe('−0.5 s');
    expect(formatOffset(-30)).toBe('−30.0 s');
    expect(formatOffset(3600)).toBe('+3600.0 s');
  });

  it('gives no sign to zero, nor to what rounds to it', () => {
    expect(formatOffset(0)).toBe('0.0 s');
    expect(formatOffset(-0)).toBe('0.0 s');
    expect(formatOffset(-0.0004)).toBe('0.0 s');
  });

  it('rounds to the millisecond, as offsets are kept', () => {
    expect(formatOffset(0.1 + 0.2)).toBe('+0.3 s');
    expect(formatOffset(2.0004)).toBe('+2.0 s');
    expect(formatOffset(-1.9996)).toBe('−2.0 s');
  });
});

describe('the words', () => {
  it('say what happens when the video ends before the song', () => {
    expect(VIDEO_OVER).toEqual({
      title: 'The video has ended',
      detail: 'The song plays on in Spotify.',
      needsAction: false,
    });
  });

  it('give the latency field its limit', () => {
    expect(SYNC_TEXT.latency.invalid).toBe('Enter a number from 0 to 3000');
  });

  it('are short enough for one row', () => {
    const labels = [
      SYNC_TEXT.offset.label,
      SYNC_TEXT.unconfirmed.label,
      SYNC_TEXT.songStartsNow.label,
      SYNC_TEXT.confirm.label,
      SYNC_TEXT.reset.label,
      SYNC_TEXT.latency.label,
    ];
    for (const label of labels) expect(label.length).toBeLessThanOrEqual(16);
  });
});
