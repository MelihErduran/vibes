/**
 * The menu under the menu bar icon, as data: what is playing, how the video stands, and the
 * commands. Pure, so every state is covered by a test; menu-bar.ts makes the real menu of it.
 * The words are short forms of the window's (match-text.ts, empty-state.ts in the renderer).
 */
import type { HotkeyCommand, Hotkeys } from '@shared/hotkeys';
import type { MatchSnapshot, NoMatchReason, VideoKind } from '@shared/match';
import type { IdleReason, NowPlayingSnapshot, UnavailableReason } from '@shared/now-playing';
import type { ViewMode } from '@shared/view';

export interface MenuBarState {
  nowPlaying: NowPlayingSnapshot;
  match: MatchSnapshot;
  mode: ViewMode;
  /** The window is hidden, minimized or not open. */
  away: boolean;
  /** A song waits for the window to be looked up (track-gate.ts). */
  held: boolean;
  /** The commands about the video would do something. */
  hasVideo: boolean;
  /** There is a song to show the cover or the video of. */
  hasSong: boolean;
  /** Its cover shows. */
  cover: boolean;
  /** The first-run setup is over. */
  ready: boolean;
  hotkeys: Hotkeys;
}

export type MenuBarItem =
  | { type: 'separator' }
  | { type: 'text'; label: string }
  | {
      type: 'command';
      label: string;
      command: HotkeyCommand;
      enabled: boolean;
      checked?: boolean;
      /** Shown next to it. */
      accelerator?: string;
    }
  /** Not the hotkey's toggle, which goes by the window in front: here the label says which. */
  | { type: 'show' | 'hide'; label: string; accelerator?: string }
  | { type: 'library' | 'settings' | 'quit'; label: string };

const UNAVAILABLE: Readonly<Record<UnavailableReason, string>> = {
  starting: 'Looking for Spotify…',
  'not-running': 'Spotify is not running',
  'not-authorized': 'Not allowed to read Spotify',
  'source-failed': 'Reconnecting to Spotify…',
};

const IDLE: Readonly<Record<IdleReason, string>> = {
  'no-track': 'Nothing is playing',
  ad: 'An ad is playing',
  episode: 'A podcast episode is playing',
  unsupported: 'Spotify is playing something else',
};

const KINDS: Readonly<Record<VideoKind, string>> = {
  'music-video': 'Music video',
  visualizer: 'Visualizer',
  'lyric-video': 'Lyric video',
  live: 'Live clip',
  session: 'Studio clip',
  'behind-the-scenes': 'Behind the scenes',
  'art-track': 'Art track',
  other: 'Video',
};

const NO_MATCH: Readonly<Record<NoMatchReason, string>> = {
  'nothing-found': 'No video found',
  'none-left': 'No videos left to try',
  quota: 'Today’s YouTube searches are used up',
  'no-api-key': 'No video without a YouTube API key',
  offline: 'Offline: no video',
  failed: 'Could not look for a video',
};

/** A menu is as wide as its longest line, so a long title is cut. */
const MAX_LABEL = 48;

const characters = new Intl.Segmenter();

function cut(text: string): string {
  const all = Array.from(characters.segment(text), ({ segment }) => segment);
  if (all.length <= MAX_LABEL) return text;
  return `${all
    .slice(0, MAX_LABEL - 1)
    .join('')
    .trimEnd()}…`;
}

function songLines({ playback }: NowPlayingSnapshot): string[] {
  switch (playback.status) {
    case 'unavailable':
      return [UNAVAILABLE[playback.reason]];
    case 'idle':
      return [IDLE[playback.reason]];
    case 'track': {
      const { name, artist } = playback.track;
      const song = playback.anchor.playing ? name : `${name} (paused)`;
      return artist === '' ? [cut(song)] : [cut(song), cut(artist)];
    }
  }
}

function videoLine({ match, held, hasSong, cover }: MenuBarState): string | null {
  if (held) return 'Video: looked up when vibes is shown';
  if (hasSong && cover) return 'Showing the cover';
  switch (match.match.status) {
    case 'none':
      return null;
    case 'resolving':
      return 'Looking for a video…';
    case 'no-match':
      return NO_MATCH[match.match.reason];
    case 'matched': {
      const { video, pinned } = match.match;
      // YouTube named as the video's source (D-068).
      return `${KINDS[video.kind]} from YouTube${pinned ? ', pinned' : ''}`;
    }
  }
}

export function menuBarMenu(state: MenuBarState): MenuBarItem[] {
  const { hotkeys, mode, away, hasVideo, hasSong, cover, ready } = state;
  const shortcut = (id: HotkeyCommand): { accelerator?: string } => {
    const { accelerator, status } = hotkeys[id];
    return accelerator !== null && status === 'on' ? { accelerator } : {};
  };
  const command = (
    id: HotkeyCommand,
    label: string,
    enabled: boolean,
    checked?: boolean,
  ): MenuBarItem => ({
    type: 'command',
    label,
    command: id,
    enabled,
    ...(checked === undefined ? {} : { checked }),
    ...shortcut(id),
  });
  const video = ready ? videoLine(state) : null;
  return [
    ...(ready ? songLines(state.nowPlaying) : ['vibes is not set up yet']).map(
      (label): MenuBarItem => ({ type: 'text', label }),
    ),
    ...(video === null ? [] : [{ type: 'text' as const, label: video }]),
    { type: 'separator' },
    away
      ? { type: 'show', label: 'Show vibes', ...shortcut('toggle-window') }
      : { type: 'hide', label: 'Hide vibes', ...shortcut('toggle-window') },
    command('mini', 'Mini Player', ready, !away && mode === 'mini'),
    command('full-screen', 'Full Screen', ready, !away && mode === 'full'),
    { type: 'separator' },
    command('cover', 'Cover Instead of Video', hasSong, hasSong && cover),
    command('wrong-video', 'Wrong Video', hasVideo),
    command('nudge-back', 'Nudge Video 0.1 s Earlier', hasVideo),
    command('nudge-ahead', 'Nudge Video 0.1 s Later', hasVideo),
    { type: 'separator' },
    { type: 'library', label: 'Library…' },
    { type: 'settings', label: 'Settings…' },
    { type: 'quit', label: 'Quit vibes' },
  ];
}
