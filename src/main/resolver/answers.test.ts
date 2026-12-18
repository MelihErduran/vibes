import { describe, expect, it } from 'vitest';
import {
  cleanFailure,
  cleanHits,
  cleanResult,
  cleanVideosAnswer,
  findingsSignature,
  mergeFindings,
} from './answers';
import { NO_FREE_FINDINGS } from './sources/types';
import { IDS, known, T0 } from './test-support';

describe('cleanResult and cleanFailure', () => {
  it('passes a result through, and a known failure in its own words', () => {
    expect(cleanResult({ ok: true, value: [1] })).toEqual({ ok: true, value: [1] });
    expect(cleanResult({ ok: false, failure: { kind: 'offline', extra: 1 } })).toEqual({
      ok: false,
      failure: { kind: 'offline' },
    });
    expect(cleanFailure({ kind: 'busy', retryAfterMs: -5 })).toEqual({
      kind: 'busy',
      retryAfterMs: null,
    });
    expect(cleanFailure({ kind: 'unexpected' })).toEqual({ kind: 'unexpected', detail: '' });
    expect(cleanFailure({ kind: 'key-rejected', why: 'api-disabled' })).toEqual({
      kind: 'key-rejected',
      why: 'api-disabled',
    });
    expect(cleanFailure({ kind: 'key-rejected', why: 'boom' })).toEqual({
      kind: 'key-rejected',
      why: 'invalid',
    });
  });

  it('turns anything else away', () => {
    for (const value of [null, 'yes', { ok: 'true' }, { ok: false, failure: { kind: 'boom' } }]) {
      expect(cleanResult(value)).toBeNull();
    }
  });
});

describe('cleanHits', () => {
  it('keeps valid ids once each, with a rank', () => {
    expect(
      cleanHits([
        { videoId: IDS.official, rank: 0 },
        { videoId: 'short', rank: 1 },
        { videoId: IDS.official, rank: 2 },
        { videoId: IDS.label, rank: -1 },
        null,
      ]),
    ).toEqual([
      { videoId: IDS.official, rank: 0 },
      { videoId: IDS.label, rank: 3 },
    ]);
    expect(cleanHits('nope')).toBeNull();
  });
});

describe('cleanVideosAnswer', () => {
  const good = { ...known(IDS.official), fetchedAt: T0 };

  it('keeps facts that fit and were asked for, and the ids said to be missing', () => {
    const answer = cleanVideosAnswer(
      {
        facts: [good, { ...good, videoId: IDS.cover }, { ...good, videoId: IDS.label, title: 7 }],
        missing: [IDS.gone, IDS.official, 'whatever'],
      },
      [IDS.official, IDS.label, IDS.gone],
    );
    expect(answer).toEqual({ facts: [good], missing: [IDS.gone] });
  });

  it('turns away an answer of the wrong shape', () => {
    expect(cleanVideosAnswer({ facts: [] }, [IDS.official])).toBeNull();
    expect(cleanVideosAnswer([], [IDS.official])).toBeNull();
  });
});

describe('mergeFindings', () => {
  it('adds what is new and valid to what was known', () => {
    const first = mergeFindings(
      { ...NO_FREE_FINDINGS, complete: false, quickAnswered: false },
      {
        candidates: [
          { videoId: IDS.official, source: 'theaudiodb' },
          { videoId: 'bad', source: 'theaudiodb' },
          { videoId: IDS.label, source: 'wikidata' },
        ],
        channels: [
          { channelId: 'UCx', source: 'wikidata' },
          { channelId: '', source: 'musicbrainz' },
        ],
        complete: false,
        failures: [{ source: 'musicbrainz', failure: { kind: 'busy', retryAfterMs: 1_000 } }],
      },
    );
    expect(first).toEqual({
      candidates: [{ videoId: IDS.official, source: 'theaudiodb' }],
      channels: [{ channelId: 'UCx', source: 'wikidata' }],
      complete: false,
      quickAnswered: false,
      failures: [{ source: 'musicbrainz', failure: { kind: 'busy', retryAfterMs: 1_000 } }],
    });

    // A report that forgets something does not make the service forget it.
    const second = mergeFindings(first, { candidates: [], channels: [], complete: true });
    expect(second.candidates).toEqual(first.candidates);
    expect(second.complete).toBe(true);
    expect(mergeFindings(second, 'nonsense')).toBe(second);
  });

  it('keeps the quick answers in once they are, and counts a complete lookup as quick', () => {
    const asking = { ...NO_FREE_FINDINGS, complete: false, quickAnswered: false };
    expect(mergeFindings(asking, { complete: false }).quickAnswered).toBe(false);
    expect(mergeFindings(asking, { quickAnswered: 'yes' }).quickAnswered).toBe(false);

    const quick = mergeFindings(asking, { quickAnswered: true });
    expect(quick).toMatchObject({ complete: false, quickAnswered: true });
    expect(mergeFindings(quick, { quickAnswered: false }).quickAnswered).toBe(true);

    // A report without the field, such as the pipeline's own `{ complete: true }` at the end.
    expect(mergeFindings(asking, { complete: true })).toMatchObject({
      complete: true,
      quickAnswered: true,
    });
  });

  it('signs findings by their links and channels, in any order', () => {
    const a = mergeFindings(NO_FREE_FINDINGS, {
      candidates: [
        { videoId: IDS.official, source: 'theaudiodb' },
        { videoId: IDS.label, source: 'musicbrainz' },
      ],
    });
    const b = mergeFindings(NO_FREE_FINDINGS, {
      candidates: [
        { videoId: IDS.label, source: 'musicbrainz' },
        { videoId: IDS.official, source: 'theaudiodb' },
      ],
    });
    expect(findingsSignature(a)).toBe(findingsSignature(b));
    expect(findingsSignature(a)).not.toBe(findingsSignature(NO_FREE_FINDINGS));
  });
});
