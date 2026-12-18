import { describe, expect, it } from 'vitest';
import {
  INITIAL_LIBRARY,
  reduceLibrary,
  type LibraryEvent,
  type LibraryState,
} from './library-state';
import { bare, detail, song, uri, video } from './testing';

const run = (events: LibraryEvent[], from: LibraryState = INITIAL_LIBRARY): LibraryState =>
  events.reduce(reduceLibrary, from);

const LISTED = run([{ type: 'listed', list: { songs: [song(1), bare(2)], more: 0 } }]);

describe('the list', () => {
  it('is loading until it arrives', () => {
    expect(run([{ type: 'asked' }])).toEqual(INITIAL_LIBRARY);
    expect(LISTED).toEqual({ status: 'ready', songs: [song(1), bare(2)], more: 0, open: {} });
    expect(run([{ type: 'listed', list: { songs: [], more: 4 } }])).toMatchObject({
      status: 'ready',
      more: 4,
    });
  });

  it('has failed when it cannot be read, until it is asked for again', () => {
    const failed = run([{ type: 'unreadable' }]);
    expect(failed.status).toBe('failed');
    expect(run([{ type: 'asked' }], failed).status).toBe('loading');
  });

  it('stays on screen while it is read again, and when that fails', () => {
    expect(run([{ type: 'asked' }], LISTED)).toBe(LISTED);
    expect(run([{ type: 'unreadable' }], LISTED)).toBe(LISTED);
  });

  it('read again, keeps a row open only while its song is listed', () => {
    const open = run(
      [
        { type: 'opened', trackUri: uri(1) },
        { type: 'answered', trackUri: uri(1), answer: { ok: true, song: detail(1) } },
        { type: 'opened', trackUri: uri(2) },
      ],
      LISTED,
    );
    const again = run([{ type: 'listed', list: { songs: [song(1), song(3)], more: 0 } }], open);
    expect(again.songs).toEqual([song(1), song(3)]);
    expect(again.open).toEqual({ [uri(1)]: detail(1) });
  });
});

describe('a row', () => {
  it('opens without its videos, and has them once they arrive', () => {
    const opened = run([{ type: 'opened', trackUri: uri(1) }], LISTED);
    expect(opened.open).toEqual({ [uri(1)]: null });
    const answered = run(
      [{ type: 'answered', trackUri: uri(1), answer: { ok: true, song: detail(1) } }],
      opened,
    );
    expect(answered.open).toEqual({ [uri(1)]: detail(1) });
  });

  it('opened again keeps the videos it has, and closes', () => {
    const open = run(
      [
        { type: 'opened', trackUri: uri(1) },
        { type: 'answered', trackUri: uri(1), answer: { ok: true, song: detail(1) } },
      ],
      LISTED,
    );
    expect(run([{ type: 'opened', trackUri: uri(1) }], open)).toBe(open);
    expect(run([{ type: 'closed', trackUri: uri(1) }], open).open).toEqual({});
  });
});

describe('an answer about a song', () => {
  const pinned = detail(2, [video(2, { pinned: true })]);

  it('puts the song as it stands now into the list, without its other videos', () => {
    const next = run(
      [{ type: 'answered', trackUri: uri(2), answer: { ok: true, song: pinned } }],
      LISTED,
    );
    expect(next.songs).toEqual([song(1), song(2, { video: video(2, { pinned: true }) })]);
    expect(next.songs[1]).not.toHaveProperty('videos');
    // Its row is closed: the videos are not kept.
    expect(next.open).toEqual({});
  });

  it('adds a song the list did not have: one vibes has just looked up', () => {
    const next = run(
      [{ type: 'answered', trackUri: uri(3), answer: { ok: true, song: detail(3) } }],
      LISTED,
    );
    expect(next.songs.map((one) => one.trackUri)).toEqual([uri(1), uri(2), uri(3)]);
  });

  it('takes out a song vibes no longer has, and closes its row', () => {
    const open = run([{ type: 'opened', trackUri: uri(1) }], LISTED);
    const next = run(
      [{ type: 'answered', trackUri: uri(1), answer: { ok: false, reason: 'unknown-song' } }],
      open,
    );
    expect(next.songs).toEqual([bare(2)]);
    expect(next.open).toEqual({});
  });

  it('changes nothing when an action was refused, or the answer is about another song', () => {
    for (const reason of ['not-a-video', 'not-found', 'not-playable', 'failed'] as const) {
      expect(
        run([{ type: 'answered', trackUri: uri(1), answer: { ok: false, reason } }], LISTED),
      ).toBe(LISTED);
    }
    expect(
      run([{ type: 'answered', trackUri: uri(1), answer: { ok: true, song: pinned } }], LISTED),
    ).toBe(LISTED);
  });
});
