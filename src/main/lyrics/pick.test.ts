import { describe, expect, it } from 'vitest';
import { track } from '../resolver/core/testing';
import { pickLyrics, type LyricsEntry } from './pick';

// Invented songs and words. Spotify's length is short by a 4 s crossfade, as on Melih's Mac.
const SOKAK = track('Sokak Lambası', 'Gölge', 210);

function lrc(...times: number[]): string {
  return times
    .map((at, i) => `[00:${at.toFixed(2).padStart(5, '0')}]satır ${String(i + 1)}`)
    .join('\n');
}

function entry(more: Partial<LyricsEntry> = {}): LyricsEntry {
  return {
    trackName: 'Sokak Lambası',
    artistName: 'Gölge',
    durationSeconds: 214,
    instrumental: false,
    plain: 'satır 1\nsatır 2',
    synced: lrc(10, 20),
    ...more,
  };
}

function firstTime(entries: LyricsEntry[], song = SOKAK): number | string {
  const lyrics = pickLyrics(song, entries);
  return lyrics.status === 'synced' ? (lyrics.lines[0]?.at ?? 'empty') : lyrics.status;
}

describe('pickLyrics', () => {
  it('takes timed lyrics although crossfade makes the song look shorter', () => {
    expect(pickLyrics(SOKAK, [entry()])).toEqual({
      status: 'synced',
      lines: [
        { at: 10, text: 'satır 1' },
        { at: 20, text: 'satır 2' },
      ],
    });
  });

  it('takes the times most entries agree on', () => {
    const other = entry({ synced: lrc(11.4, 21.4), durationSeconds: 210 });
    expect(firstTime([other, entry(), entry({ durationSeconds: 213 })])).toBe(10);
    // A tie goes to LRCLIB's own order.
    expect(firstTime([other, entry()])).toBe(11.4);
  });

  it('shows the words without times when the length is another recording’s', () => {
    for (const durationSeconds of [150, 206, 225, 377, null]) {
      expect(firstTime([entry({ durationSeconds })])).toBe('plain');
    }
    // The words of a timed text are used when there is no plain one.
    expect(pickLyrics(SOKAK, [entry({ durationSeconds: 377, plain: null })])).toEqual({
      status: 'plain',
      lines: ['satır 1', 'satır 2'],
    });
  });

  it('never uses the times of another version, even one as long', () => {
    expect(firstTime([entry({ trackName: 'Sokak Lambası (Live)' })])).toBe('plain');
    const spedUp = track('Sokak Lambası - Sped Up', 'Gölge', 210);
    expect(firstTime([entry()], spedUp)).toBe('plain');
    expect(firstTime([entry({ trackName: 'Sokak Lambası - Sped Up' })], spedUp)).toBe(10);
  });

  it("is not taken in by another song, or another artist's song of the same name", () => {
    expect(firstTime([entry({ trackName: 'Gece Yarısı' })])).toBe('none');
    expect(firstTime([entry({ artistName: 'Gölge Arşivi' })])).toBe('none');
    expect(firstTime([entry({ artistName: 'Deniz Yolu' })])).toBe('none');
    expect(firstTime([])).toBe('none');
  });

  it('reads past spelling, credits and extra artists', () => {
    expect(firstTime([entry({ trackName: 'SOKAK LAMBASI', artistName: 'golge' })])).toBe(10);
    expect(firstTime([entry({ artistName: 'Gölge, Ayaz' })])).toBe(10);
    expect(firstTime([entry({ trackName: 'Sokak Lambası (feat. Ayaz)' })])).toBe(10);
  });

  it('shows nothing for an instrumental', () => {
    const silent = { instrumental: true, plain: null, synced: null };
    expect(firstTime([entry(silent)])).toBe('none');
    expect(firstTime([entry(silent), entry({ durationSeconds: 377 })])).toBe('none');
    expect(firstTime([entry()], track('Sokak Lambası - Instrumental', 'Gölge', 210))).toBe('none');
  });
});
