/**
 * Demo mode (D-070): whether the song comes from Spotify or from the demo's own list, and the
 * switch between them. Spotify is not read while the demo runs (no Apple event is sent), and
 * not before the setup allows it: a demo started before the "control Spotify" step leaves
 * Spotify unread when it ends, until the setup goes on.
 *
 * Plain TypeScript: what starts Spotify and the demo, and where their news goes, is given.
 */
import { INITIAL_SNAPSHOT, type NowPlayingSnapshot } from '@shared/now-playing';
import type { NowPlaying } from '../now-playing/start';

/** A running demo: its songs, and what answers for their videos. `stop` ends all of it. */
export interface DemoRun extends NowPlaying {
  /** On to the next song. */
  next(): void;
}

export interface DemoModeOptions {
  /** Starts reading Spotify; null where there is no source for this platform. */
  startSpotify: () => NowPlaying | null;
  /** Starts the demo's songs playing, and what answers for their videos. */
  startDemo: () => DemoRun;
  /** There is no song any more: Spotify's or the demo's was stopped. */
  onNoTrack: () => void;
  /** A snapshot for the windows that no source sends: the one with nothing playing. */
  onSnapshot: (snapshot: NowPlayingSnapshot) => void;
  /** The demo began or ended. */
  onChange: (running: boolean) => void;
}

export interface DemoMode extends NowPlaying {
  /** The setup says Spotify may be read from now on. While the demo runs, from its end. */
  allowSpotify(): void;
  /** Starts the demo, in Spotify's place. Nothing happens if it runs. */
  start(): void;
  /** Ends the demo, and Spotify is read again if it may be. Nothing happens if it is not on. */
  end(): void;
  /** On to the demo's next song. Nothing happens if it is not on. */
  next(): void;
  running(): boolean;
}

export function createDemoMode(options: DemoModeOptions): DemoMode {
  const { startSpotify, startDemo, onNoTrack, onSnapshot, onChange } = options;
  let spotifyAllowed = false;
  let spotify: NowPlaying | null = null;
  let demo: DemoRun | null = null;
  let stopped = false;

  /** Stops what plays, and tells the windows and the song's owners that nothing does. */
  const silence = (source: NowPlaying): void => {
    source.stop();
    onNoTrack();
    onSnapshot(INITIAL_SNAPSHOT);
  };

  return {
    current: () => (demo ?? spotify)?.current() ?? INITIAL_SNAPSHOT,
    allowSpotify() {
      if (stopped || spotifyAllowed) return;
      spotifyAllowed = true;
      if (demo === null) spotify = startSpotify();
    },
    start() {
      if (stopped || demo !== null) return;
      if (spotify !== null) silence(spotify);
      spotify = null;
      demo = startDemo();
      onChange(true);
    },
    end() {
      if (stopped || demo === null) return;
      silence(demo);
      demo = null;
      onChange(false);
      if (spotifyAllowed) spotify = startSpotify();
    },
    next() {
      demo?.next();
    },
    running: () => demo !== null,
    stop() {
      stopped = true;
      demo?.stop();
      spotify?.stop();
      demo = null;
      spotify = null;
    },
  };
}
