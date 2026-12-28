import { describe, expect, it } from 'vitest';
import { PLAIN_COLOURS, type CoverColours } from './cover-colours';
import { createCoverFollower, NO_COVER, type CoverTint } from './cover-follower';

const RED: CoverColours = { accent: 'red', base: 'dark red', dimBy: 0.7 };
const BLUE: CoverColours = { accent: 'blue', base: 'dark blue', dimBy: 0.8 };
const red: CoverTint = { url: 'red', colours: RED };
const blue: CoverTint = { url: 'blue', colours: BLUE };

/** A window that follows the songs, with covers that are read when the test says so. */
function setUp() {
  const shown: CoverTint[] = [];
  const reads: { url: string; resolve: (colours: CoverColours) => void; reject: () => void }[] = [];
  const follow = createCoverFollower(
    (url) =>
      new Promise((resolve, reject) => {
        reads.push({
          url,
          resolve,
          reject: () => {
            reject(new Error('no such cover'));
          },
        });
      }),
    (tint) => shown.push(tint),
  );
  /** Ends the oldest read of a cover that has not ended yet. */
  const end = async (url: string, colours: CoverColours | null) => {
    const index = reads.findIndex((read) => read.url === url);
    const [read] = reads.splice(index, index < 0 ? 0 : 1);
    if (read === undefined) throw new Error(`${url} is not being read`);
    if (colours === null) read.reject();
    else read.resolve(colours);
    await new Promise((done) => setTimeout(done));
  };
  return { shown, follow, end };
}

describe('the cover the window is coloured by', () => {
  it('goes from plain straight to the new cover after a break', async () => {
    const { shown, follow, end } = setUp();
    follow('red');
    await end('red', RED);
    follow(null);
    // Plain from the break on, and nothing new until the next cover is known.
    expect(shown).toEqual([red, NO_COVER]);
    follow('blue');
    expect(shown).toEqual([red, NO_COVER]);
    await end('blue', BLUE);
    expect(shown).toEqual([red, NO_COVER, blue]);
  });

  it('stays the last one from song to song, until the new one is known', async () => {
    const { shown, follow, end } = setUp();
    follow('red');
    await end('red', RED);
    follow('blue');
    expect(shown).toEqual([red]);
    await end('blue', BLUE);
    expect(shown).toEqual([red, blue]);
  });

  it('is never one that is read after its song has gone', async () => {
    const { shown, follow, end } = setUp();
    // Into a break.
    follow('red');
    follow(null);
    await end('red', RED);
    expect(shown).toEqual([NO_COVER]);
    // Over a break, into the next song, before and after that one is known.
    follow('red');
    follow(null);
    follow('blue');
    await end('red', RED);
    expect(shown).toEqual([NO_COVER, NO_COVER]);
    await end('blue', BLUE);
    follow('red');
    follow('blue');
    await end('blue', BLUE);
    await end('red', RED);
    expect(shown.slice(2)).toEqual([blue, blue]);
  });

  it('is plain for a cover that cannot be read, and only while that is the song', async () => {
    const { shown, follow, end } = setUp();
    const gone: CoverTint = { url: 'gone', colours: PLAIN_COLOURS };
    follow('red');
    await end('red', RED);
    follow('gone');
    await end('gone', null);
    expect(shown).toEqual([red, gone]);
    follow(null);
    follow('gone');
    await end('gone', null);
    expect(shown).toEqual([red, gone, NO_COVER, gone]);
    follow('gone');
    follow('blue');
    await end('blue', BLUE);
    await end('gone', null);
    expect(shown.at(-1)).toEqual(blue);
  });

  it('is read again when the same cover comes back after a break', async () => {
    const { shown, follow, end } = setUp();
    follow('red');
    await end('red', RED);
    follow(null);
    follow('red');
    expect(shown).toEqual([red, NO_COVER]);
    await end('red', RED);
    expect(shown).toEqual([red, NO_COVER, red]);
  });
});
