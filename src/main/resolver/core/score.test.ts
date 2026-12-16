import { describe, expect, it } from 'vitest';
import type { CandidateSource, MatchReason } from '@shared/match';
import type { Candidate, ScoreContext, VideoFacts } from '../types';
import { REASONS } from './reasons';
import { confidenceOf, scoreCandidate } from './score';
import { channelIdOf, facts, found, linked, NO_CONTEXT, track } from './testing';

const SOKAK = track('Sokak Lambası', 'Gölge', 214);
const GOLGE_IS_OFFICIAL: ScoreContext = {
  officialChannels: [{ channelId: channelIdOf('Gölge'), source: 'musicbrainz' }],
};

function video(title: string, channel = 'Somebody', seconds: number | null = 214, more = {}) {
  return facts('v', title, channel, seconds, more);
}

function score(candidate: Candidate, song = SOKAK, context: ScoreContext = NO_CONTEXT) {
  return scoreCandidate(song, candidate, context);
}

function reasonsOf(videoFacts: VideoFacts, song = SOKAK, context: ScoreContext = NO_CONTEXT) {
  return score(found(videoFacts, 5), song, context).reasons;
}

function codes(reasons: readonly MatchReason[]): string[] {
  return reasons.map((reason) => reason.code);
}

function pointsOf(reasons: readonly MatchReason[], code: string): number | undefined {
  return reasons.find((reason) => reason.code === code)?.points;
}

describe('scoreCandidate: where it came from', () => {
  it('scores a link with no facts by its source alone', () => {
    expect(score(linked('v', ['musicbrainz']))).toMatchObject({
      kind: 'other',
      score: 65,
      confidence: 0.4,
      rejected: null,
      reasons: [
        { code: 'curated-link', points: 65, detail: 'musicbrainz' },
        { code: 'no-facts', points: 0, detail: null },
      ],
    });
    expect(score(linked('v', ['pasted'])).score).toBe(100);
    expect(
      score({ videoId: 'v', sources: ['youtube-search'], searchRank: 0, facts: null }).score,
    ).toBe(3);
  });

  it.each<[number, number]>([
    [0, 3],
    [1, 2],
    [2, 1],
    [3, 0],
    [49, 0],
  ])('gives search rank %d %d points', (rank, points) => {
    expect(
      pointsOf(score(found(video('Gölge - Sokak Lambası'), rank)).reasons, 'search-rank'),
    ).toBe(points);
  });

  it('lets the user paste a cover, but not a video that cannot play', () => {
    const cover = score(linked('v', ['pasted'], video('Sokak Lambası (Cover by Elif)', 'Elif')));
    expect(cover.rejected).toBeNull();
    expect(cover.reasons).toContainEqual({
      code: 'pasted-override',
      points: 0,
      detail: 'cover: "cover by"',
    });
    const blocked = score(
      linked('v', ['pasted'], video('Gölge - Sokak Lambası', 'Gölge', 214, { embeddable: false })),
    );
    expect(blocked.rejected).toBe('not-embeddable');
  });

  it('doubts a curated link whose title does not name the song, without ruling it out', () => {
    const odd = score(linked('v', ['theaudiodb'], video('GÖLGE // SL', 'Gölge')));
    expect(odd.rejected).toBeNull();
    expect(pointsOf(odd.reasons, 'title-missing')).toBe(-20);
    expect(score(found(video('GÖLGE // SL', 'Gölge'), 0)).rejected).toBe('wrong-song');
  });
});

describe('scoreCandidate: what YouTube says about playback', () => {
  it.each<[Partial<VideoFacts>, string]>([
    [{ embeddable: false }, 'not-embeddable'],
    [{ ageRestricted: true }, 'age-restricted'],
    [{ regionBlocked: true }, 'region-blocked'],
    [{ live: true, durationSeconds: 0 }, 'live-broadcast'],
  ])('%j is %s', (more, code) => {
    const result = score(
      found(video('Gölge - Sokak Lambası (Official Video)', 'Gölge', 214, more), 0),
    );
    expect(result.rejected).toBe(code);
    expect(result.reasons[0]).toEqual({ code: `reject-${code}`, points: 0, detail: null });
    expect(result.confidence).toBe(0);
  });

  it('reports playback before content when both apply', () => {
    const both = score(
      found(video('Gölge - Sokak Lambası (Cover)', 'Elif', 214, { embeddable: false }), 0),
    );
    expect(both.rejected).toBe('not-embeddable');
    expect(codes(both.reasons).slice(0, 2)).toEqual(['reject-not-embeddable', 'reject-cover']);
  });
});

describe('scoreCandidate: weak signals', () => {
  it("counts a content partner's claim and the Music category a little", () => {
    const base = video('Gölge - Sokak Lambası (Official Video)', 'Gölge');
    const plain = score(found({ ...base, categoryId: '22' }, 5)).score;
    expect(score(found({ ...base, categoryId: '10' }, 5)).score).toBe(plain + 2);
    expect(score(found({ ...base, categoryId: '22', licensedContent: true }, 5)).score).toBe(
      plain + 5,
    );
  });

  it('gives no points for the view count, and none for "made for kids"', () => {
    const base = video('Gölge - Sokak Lambası (Official Video)', 'Gölge');
    const reference = score(found(base, 5));
    expect(score(found({ ...base, viewCount: 2_000_000_000 }, 5))).toEqual(reference);
    expect(score(found({ ...base, viewCount: null }, 5))).toEqual(reference);
    expect(score(found({ ...base, madeForKids: true }, 5))).toEqual(reference);
  });
});

describe('scoreCandidate: whose channel', () => {
  it.each<[string, ScoreContext, string | null]>([
    ['Gölge', GOLGE_IS_OFFICIAL, 'official-channel'],
    ['GölgeVEVO', NO_CONTEXT, 'vevo-channel'],
    ['Gölge', NO_CONTEXT, 'artist-channel'],
    ['GÖLGE', NO_CONTEXT, 'artist-channel'],
    ['Gölge Official', NO_CONTEXT, 'artist-channel'],
    ['GolgeMusic', NO_CONTEXT, 'artist-channel'],
    ['Gölge TV', NO_CONTEXT, 'artist-channel'],
    ['KEXP', NO_CONTEXT, 'session-channel'],
    ['Akustikhane', NO_CONTEXT, 'session-channel'],
    ['DokuzSekiz Müzik', NO_CONTEXT, 'label-channel'],
    ['UniversalMusicTurkeyVEVO', NO_CONTEXT, 'label-channel'],
    ['Rap Sözleri', NO_CONTEXT, 'fan-channel'],
    ['Gölge Lyrics', NO_CONTEXT, 'fan-channel'],
    ['slowed + reverb', NO_CONTEXT, 'fan-channel'],
    ['Gölge Fan Club', NO_CONTEXT, 'fan-channel'],
    ['Somebody', NO_CONTEXT, null],
    ['VEVO', NO_CONTEXT, null],
  ])('%j is %s', (channel, context, code) => {
    const channelCodes = codes(
      reasonsOf(video('Gölge - Sokak Lambası (Official Video)', channel), SOKAK, context),
    ).filter((reason) => reason.endsWith('channel'));
    expect(channelCodes).toEqual(code === null ? [] : [code]);
  });

  it('names which source vouches for the channel', () => {
    const context: ScoreContext = {
      officialChannels: [
        { channelId: channelIdOf('Gölge'), source: 'wikidata' },
        { channelId: channelIdOf('Gölge'), source: 'musicbrainz' },
      ],
    };
    const reason = reasonsOf(video('Sokak Lambası', 'Gölge Resmi'), SOKAK, {
      officialChannels: context.officialChannels.map((o) => ({
        ...o,
        channelId: channelIdOf('Gölge Resmi'),
      })),
    }).find((r) => r.code === 'official-channel');
    expect(reason?.detail).toBe('Gölge Resmi (musicbrainz, wikidata)');
  });

  it("counts a featured artist's own channel", () => {
    const song = track('Rüzgar Gibi (feat. Ayaz)', 'Deniz Yolu', 191);
    expect(codes(reasonsOf(video('Rüzgar Gibi', 'AYAZ', 191), song))).toContain('artist-channel');
  });
});

describe('scoreCandidate: is it this song, by this artist?', () => {
  it('suspects a same-titled song when nothing names the artist', () => {
    const reasons = reasonsOf(video('Deniz Yolu - Sokak Lambası (Official Video)', 'Deniz Yolu'));
    expect(pointsOf(reasons, 'artist-absent')).toBe(-30);
  });

  it('does not suspect it when the channel names the artist or is known to be theirs', () => {
    expect(
      codes(reasonsOf(video('Sokak Lambası (Official Video)', 'Gölge Fan Club'))),
    ).not.toContain('artist-absent');
    expect(
      codes(
        reasonsOf(video('Sokak Lambası (Official Video)', 'Kayıt Evi'), SOKAK, {
          officialChannels: [{ channelId: channelIdOf('Kayıt Evi'), source: 'wikidata' }],
        }),
      ),
    ).not.toContain('artist-absent');
  });

  it('does not suspect it when nobody is credited', () => {
    const anonymous = track('Sokak Lambası', '', 214, { albumArtist: '' });
    expect(codes(reasonsOf(video('Sokak Lambası (Official Video)'), anonymous))).not.toContain(
      'artist-absent',
    );
  });

  it('wants some sign that a video is official', () => {
    expect(codes(reasonsOf(video('Gölge - Sokak Lambası')))).toContain('no-official-evidence');
    expect(codes(reasonsOf(video('Gölge - Sokak Lambası (Official Video)')))).not.toContain(
      'no-official-evidence',
    );
    expect(codes(reasonsOf(video('Gölge - Sokak Lambası', 'Gölge')))).not.toContain(
      'no-official-evidence',
    );
  });
});

describe('scoreCandidate: versions', () => {
  type Row = [spotifyTitle: string, videoTitle: string, reasons: string[], rejected: string | null];
  it.each<Row>([
    ['Sokak Lambası', 'Gölge - Sokak Lambası (Official Video)', [], null],
    ['Sokak Lambası', 'Gölge - Sokak Lambası (Live at Harbiye)', ['version-for-studio'], null],
    ['Sokak Lambası', 'Gölge - Sokak Lambası | Akustik', ['version-for-studio'], null],
    ['Sokak Lambası', 'Gölge - Sokak Lambası (Kuzey Remix)', [], 'remix'],
    ['Sokak Lambası', 'Gölge - Sokak Lambası (Instrumental)', [], 'instrumental'],
    ['Sokak Lambası', 'Gölge - Sokak Lambası (Sped Up)', [], 'altered-audio'],
    ['Sokak Lambası - Live', 'Gölge - Sokak Lambası (Canlı)', ['same-version'], null],
    [
      'Sokak Lambası - Live',
      'Gölge - Sokak Lambası (Official Video)',
      ['studio-for-version'],
      null,
    ],
    ['Sokak Lambası - Live', 'Gölge - Sokak Lambası | Stüdyo Performansı', [], null],
    ['Sokak Lambası - Kuzey Remix', 'Gölge - Sokak Lambası (Kuzey Remix)', ['same-version'], null],
    ['Sokak Lambası - Kuzey Remix', 'Gölge - Sokak Lambası (DJ Mert Remix)', [], 'remix'],
    ['Sokak Lambası - Remix', 'Gölge - Sokak Lambası (DJ Mert Remix)', ['same-version'], null],
    ['Sokak Lambası - Sped Up', 'Gölge - Sokak Lambası (sped up)', ['same-version'], null],
    [
      'Sokak Lambası - Sped Up',
      'Gölge - Sokak Lambası (Official Video)',
      ['studio-for-version'],
      null,
    ],
    ['Sokak Lambası (Akustik)', 'Gölge - Sokak Lambası | Akustik', ['same-version'], null],
    [
      'Sokak Lambası - Instrumental',
      'Gölge - Sokak Lambası (Instrumental)',
      ['same-version'],
      null,
    ],
  ])('%j with %j', (spotifyTitle, videoTitle, expected, rejected) => {
    const result = score(
      found(video(videoTitle, 'Gölge', 214), 0),
      track(spotifyTitle, 'Gölge', 214),
    );
    const versionCodes = codes(result.reasons).filter((code) =>
      ['same-version', 'studio-for-version', 'version-for-studio'].includes(code),
    );
    expect(versionCodes).toEqual(expected);
    expect(result.rejected).toBe(rejected);
  });
});

describe('scoreCandidate: duration', () => {
  const song = track('Sokak Lambası', 'Gölge', 200);
  type Row = [videoTitle: string, seconds: number | null, code: string];
  it.each<Row>([
    ['Gölge - Sokak Lambası (Official Video)', 200, 'duration-match'],
    ['Gölge - Sokak Lambası (Official Video)', 196, 'duration-match'],
    // Spotify's duration is short by the crossfade, up to 12 s (D-011).
    ['Gölge - Sokak Lambası (Official Video)', 216, 'duration-match'],
    ['Gölge - Sokak Lambası (Official Video)', 290, 'duration-intro'],
    ['Gölge - Sokak Lambası (Official Video)', 350, 'duration-long'],
    ['Gölge - Sokak Lambası (Official Video)', 170, 'duration-short'],
    ['Gölge - Sokak Lambası (Official Video)', 90, 'reject-duration'],
    ['Gölge - Sokak Lambası (Official Video)', 600, 'reject-duration'],
    ['Gölge - Sokak Lambası (Official Video)', 3600, 'reject-loop'],
    ['Gölge - Sokak Lambası (Official Video)', null, 'duration-unknown'],
    ['Gölge - Sokak Lambası (Official Lyric Video)', 203, 'duration-match'],
    ['Gölge - Sokak Lambası (Official Lyric Video)', 240, 'duration-mismatch'],
    ['Gölge - Sokak Lambası (Official Visualizer)', 185, 'duration-mismatch'],
    ['Gölge - Sokak Lambası (Live at Harbiye)', 330, 'duration-intro'],
    ['Gölge - Sokak Lambası (Kamera Arkası)', 90, 'duration-intro'],
    ['Gölge - Sokak Lambası (Kamera Arkası)', 45, 'reject-duration'],
    ['Gölge - Sokak Lambası (Kamera Arkası)', 900, 'duration-intro'],
  ])('%j at %j s: %s', (title, seconds, code) => {
    expect(codes(reasonsOf(video(title, 'Gölge', seconds), song))).toContain(code);
  });

  it('says nothing about length when the track has none', () => {
    const unknown = track('Sokak Lambası', 'Gölge', 0);
    expect(codes(reasonsOf(video('Gölge - Sokak Lambası', 'Gölge', 3600), unknown))).toContain(
      'duration-unknown',
    );
  });
});

describe('scoreCandidate: the score is its reasons', () => {
  it('adds up the points, and gives each fixed reason its weight from the table', () => {
    const result = score(
      found(
        video('Gölge - Sokak Lambası (Official Video)', 'Gölge', 261, { licensedContent: true }),
        0,
      ),
      SOKAK,
      GOLGE_IS_OFFICIAL,
    );
    expect(result.score).toBe(result.reasons.reduce((sum, reason) => sum + reason.points, 0));
    for (const reason of result.reasons) {
      if (reason.code === 'search-rank') continue;
      expect(reason.points, reason.code).toBe(REASONS[reason.code as keyof typeof REASONS].points);
    }
    expect(result.score).toBe(120);
  });
});

describe('confidenceOf', () => {
  it.each<[number, boolean, number]>([
    [60, true, 0.5],
    [72, true, 0.731],
    [100, true, 0.966],
    [-100, true, 0],
    [1000, true, 1],
    [100, false, 0.4],
    [30, false, 0.076],
  ])('score %d (facts: %s) is %d', (points, hasFacts, confidence) => {
    expect(confidenceOf(points, null, hasFacts)).toBe(confidence);
  });

  it('is zero for anything rejected', () => {
    expect(confidenceOf(120, 'cover', true)).toBe(0);
  });
});

describe('scoreCandidate: sources in any order', () => {
  it('reads curated sources in a fixed order whatever order they are listed in', () => {
    const sources: CandidateSource[][] = [
      ['theaudiodb', 'musicbrainz'],
      ['musicbrainz', 'theaudiodb'],
    ];
    const [a, b] = sources.map((list) => score(linked('v', list)));
    expect(a).toEqual(b);
  });
});
