import { describe, expect, it } from 'vitest';
import { DEFAULT_HOTKEYS, HOTKEY_COMMANDS, type Hotkeys } from '@shared/hotkeys';
import { INITIAL_MATCH_SNAPSHOT, type Match, type MatchSnapshot } from '@shared/match';
import { INITIAL_SNAPSHOT, type NowPlayingSnapshot } from '@shared/now-playing';
import { menuBarMenu, type MenuBarState } from './menu-bar-menu';

const TRACK = 'spotify:track:0TestTrack000000000000a';

const hotkeys = Object.fromEntries(
  HOTKEY_COMMANDS.map((command) => [
    command,
    { accelerator: DEFAULT_HOTKEYS[command], status: 'on' },
  ]),
) as unknown as Hotkeys;

function playing(name = 'Song', playingNow = true): NowPlayingSnapshot {
  return {
    playback: {
      status: 'track',
      track: {
        uri: TRACK,
        kind: 'track',
        name,
        artist: 'Artist',
        album: 'Album',
        albumArtist: 'Artist',
        durationSeconds: 200,
        artworkUrl: null,
      },
      anchor: { position: 0, at: 0, playing: playingNow },
    },
    lastEvent: null,
  };
}

const matching = (match: unknown): MatchSnapshot => ({
  ...INITIAL_MATCH_SNAPSHOT,
  match: match as Match,
});

const MATCHED = matching({
  status: 'matched',
  trackUri: TRACK,
  pinned: true,
  video: { kind: 'music-video' },
});

function menu(patch: Partial<MenuBarState> = {}) {
  return menuBarMenu({
    nowPlaying: playing(),
    match: MATCHED,
    mode: 'normal',
    away: false,
    held: false,
    hasVideo: true,
    hasSong: true,
    cover: false,
    ready: true,
    hotkeys,
    ...patch,
  });
}

/** The lines above the first separator. */
function head(patch: Partial<MenuBarState>): string[] {
  const items = menu(patch);
  const end = items.findIndex(({ type }) => type === 'separator');
  return items.slice(0, end).map((item) => ('label' in item ? item.label : ''));
}

describe('what the menu says', () => {
  it('is the song and its video', () => {
    expect(head({})).toEqual(['Song', 'Artist', 'Music video from YouTube, pinned']);
    expect(head({ nowPlaying: playing('Song', false) })[0]).toBe('Song (paused)');
  });

  it('is why there is no song or no video', () => {
    const none = INITIAL_MATCH_SNAPSHOT;
    expect(head({ nowPlaying: INITIAL_SNAPSHOT, match: none })).toEqual(['Looking for Spotify…']);
    const ad: NowPlayingSnapshot = {
      playback: { status: 'idle', reason: 'ad' },
      lastEvent: null,
    };
    expect(head({ nowPlaying: ad, match: none })).toEqual(['An ad is playing']);
    const quota = matching({ status: 'no-match', trackUri: TRACK, reason: 'quota', detail: null });
    expect(head({ match: quota })[2]).toBe('Today’s YouTube searches are used up');
    expect(head({ match: none, held: true })[2]).toBe('Video: looked up when vibes is shown');
    expect(head({ match: none, cover: true })[2]).toBe('Showing the cover');
    expect(head({ ready: false })).toEqual(['vibes is not set up yet']);
  });

  it('cuts a long title, and never through a letter', () => {
    const [title] = head({ nowPlaying: playing(`${'a'.repeat(46)}🇹🇷🇹🇷🇹🇷`) });
    expect(title).toBe(`${'a'.repeat(46)}🇹🇷…`);
  });
});

describe('what the menu offers', () => {
  const find = (items: ReturnType<typeof menu>, label: string) =>
    items.find((item) => 'label' in item && item.label === label);

  it('shows or hides the window, by what it is now', () => {
    const accelerator = DEFAULT_HOTKEYS['toggle-window'];
    expect(find(menu(), 'Hide vibes')).toMatchObject({ type: 'hide', accelerator });
    expect(find(menu({ away: true }), 'Show vibes')).toMatchObject({ type: 'show', accelerator });
  });

  it('ticks the view in force, unless the window is away', () => {
    expect(find(menu({ mode: 'mini' }), 'Mini Player')).toMatchObject({ checked: true });
    expect(find(menu({ mode: 'mini', away: true }), 'Mini Player')).toMatchObject({
      checked: false,
      enabled: true,
    });
  });

  it('ticks the cover while it shows with a song', () => {
    const label = 'Cover Instead of Video';
    expect(find(menu(), label)).toMatchObject({ enabled: true, checked: false });
    expect(find(menu({ cover: true }), label)).toMatchObject({ enabled: true, checked: true });
    expect(find(menu({ cover: true, hasSong: false }), label)).toMatchObject({
      enabled: false,
      checked: false,
    });
  });

  it('greys out what would do nothing', () => {
    expect(find(menu({ hasVideo: false }), 'Wrong Video')).toMatchObject({ enabled: false });
    expect(find(menu({ ready: false }), 'Full Screen')).toMatchObject({ enabled: false });
  });

  it('ends with the library, the settings and quitting, whatever the state', () => {
    const last = [
      { type: 'library', label: 'Library…' },
      { type: 'settings', label: 'Settings…' },
      { type: 'quit', label: 'Quit vibes' },
    ];
    expect(menu().slice(-3)).toEqual(last);
    expect(menu({ ready: false, away: true }).slice(-3)).toEqual(last);
  });

  it('shows a hotkey only if it works', () => {
    const items = menu({
      hotkeys: { ...hotkeys, mini: { accelerator: 'Control+Alt+M', status: 'taken' } },
    });
    expect(find(items, 'Mini Player')).not.toHaveProperty('accelerator');
    expect(find(items, 'Full Screen')).toHaveProperty('accelerator');
  });
});
