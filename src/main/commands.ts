/**
 * What the menu bar, the app's menu and the hotkeys can do: one list, so that all three do the
 * same. None of them sends Spotify anything (D-020).
 *
 * The commands about the video act only while the window is not away: turning down or moving a
 * video nobody can see would be a mistake made by a key pressed in passing.
 */
import type { HotkeyCommand } from '@shared/hotkeys';
import type { ViewMode } from '@shared/view';
import type { MainWindowKeeper } from './main-window';
import type { MatchController } from './resolver/controller';
import type { ShowingOwner } from './showing';
import type { ViewController } from './view';

/** One press moves the video this far against the song. */
export const HOTKEY_NUDGE_SECONDS = 0.1;

export interface CommandsOptions {
  window: MainWindowKeeper;
  view: Pick<ViewController, 'current' | 'setMode'>;
  match: Pick<MatchController, 'current' | 'wrongVideo' | 'nudgeOffset'>;
  showing: Pick<ShowingOwner, 'current' | 'cover' | 'toggleCover'>;
  /** The first-run setup is over: until then there is only a window to show or hide. */
  ready: () => boolean;
}

export interface Commands {
  run: (command: HotkeyCommand) => void;
  /** Whether the commands about the video would do something. */
  hasVideo: () => boolean;
  /** Whether there is a song to show the cover or the video of. */
  hasSong: () => boolean;
}

export function createCommands(options: CommandsOptions): Commands {
  const { window, view, match, showing, ready } = options;

  function video(): { trackUri: string; videoId: string } | null {
    const current = match.current().match;
    if (!ready() || window.away() || showing.cover() || current.status !== 'matched') return null;
    return { trackUri: current.trackUri, videoId: current.video.videoId };
  }

  /** There and back: the same key leaves the view it entered. A hidden window is shown in it. */
  function switchTo(mode: ViewMode): void {
    if (!ready()) return;
    const wasAway = window.away();
    if (wasAway) window.show();
    if (view.current().mode !== mode) view.setMode(mode);
    else if (!wasAway) view.setMode('normal');
  }

  function nudge(seconds: number): void {
    const shown = video();
    if (shown !== null) match.nudgeOffset(shown.trackUri, shown.videoId, seconds);
  }

  const hasSong = (): boolean => ready() && !window.away() && showing.current().trackUri !== null;

  return {
    run(command) {
      switch (command) {
        case 'toggle-window':
          window.toggle();
          return;
        case 'mini':
          switchTo('mini');
          return;
        case 'full-screen':
          switchTo('full');
          return;
        case 'cover':
          if (hasSong()) showing.toggleCover();
          return;
        case 'wrong-video': {
          const shown = video();
          if (shown !== null) match.wrongVideo(shown.trackUri, shown.videoId);
          return;
        }
        case 'nudge-back':
          nudge(-HOTKEY_NUDGE_SECONDS);
          return;
        case 'nudge-ahead':
          nudge(HOTKEY_NUDGE_SECONDS);
          return;
      }
    },
    hasVideo: () => video() !== null,
    hasSong,
  };
}
