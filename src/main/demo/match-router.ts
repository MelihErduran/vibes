/**
 * Who answers for the video while demo mode runs (D-070). The rest of the main process holds
 * this one controller; behind it are the real resolver, which is never told of a demo song and
 * so never searches for one, and while the demo runs a fixed resolver for the demo's songs.
 *
 * - An action names a track: a demo song's goes to the demo (and to nobody once it is over),
 *   any other to the real resolver. So a lookup the track gate held back for a demo song cannot
 *   reach the real resolver after the demo, and the Library's actions, which name stored songs
 *   only, always reach it.
 * - The key, its check and the background work are the real resolver's, demo or not.
 * - The UI gets the demo song's match while the demo runs, with the key and the quota as the
 *   real resolver has them, so the settings stay right.
 *
 * No I/O, no clock: what it is told and what it sends.
 */
import type { MatchSnapshot } from '@shared/match';
import type { ResolverService } from '../resolver/controller';
import { createIdleResolver } from '../resolver/fixed';

export interface MatchRouterOptions {
  /** True for the URI of a demo song (`isDemoUri` in songs.ts). */
  isDemo: (trackUri: string) => boolean;
  /** Every snapshot the UI should have. */
  onSnapshot: (snapshot: MatchSnapshot) => void;
}

export interface MatchRouter extends ResolverService {
  /** To be the real resolver's `onSnapshot`. */
  fromReal(snapshot: MatchSnapshot): void;
  /** To be the demo resolver's `onSnapshot`. */
  fromDemo(snapshot: MatchSnapshot): void;
  /** The real resolver, made with `fromReal`. Until it is given, an idle one stands in. */
  setReal(real: ResolverService): void;
  /** Demo mode began, with the resolver for its songs, or ended (null). The UI is told. */
  setDemo(demo: ResolverService | null): void;
}

/** The demo song's match, with the rest as the real resolver has it. */
function merged(demo: MatchSnapshot, real: MatchSnapshot): MatchSnapshot {
  return { ...real, match: demo.match };
}

export function createMatchRouter({ isDemo, onSnapshot }: MatchRouterOptions): MatchRouter {
  const idle = createIdleResolver();
  let real: ResolverService = idle;
  let demo: ResolverService | null = null;

  const current = (): MatchSnapshot =>
    demo === null ? real.current() : merged(demo.current(), real.current());
  /** Who answers for this track: a demo song's is the demo's, or nobody's after it. */
  const owner = (trackUri: string): ResolverService => (isDemo(trackUri) ? (demo ?? idle) : real);

  return {
    current,
    fromReal(snapshot) {
      onSnapshot(demo === null ? snapshot : merged(demo.current(), snapshot));
    },
    fromDemo(snapshot) {
      if (demo !== null) onSnapshot(merged(snapshot, real.current()));
    },
    setReal(next) {
      real = next;
    },
    setDemo(next) {
      if (next === demo) return;
      demo = next;
      onSnapshot(current());
    },

    setTrack(track) {
      if (track === null) {
        demo?.setTrack(null);
        real.setTrack(null);
        return;
      }
      owner(track.uri).setTrack(track);
    },
    startBackground: () => {
      real.startBackground();
    },
    wrongVideo: (trackUri, videoId) => {
      owner(trackUri).wrongVideo(trackUri, videoId);
    },
    pinVideo: (trackUri, input) => owner(trackUri).pinVideo(trackUri, input),
    unpinVideo: (trackUri) => {
      owner(trackUri).unpinVideo(trackUri);
    },
    retry: (trackUri) => {
      owner(trackUri).retry(trackUri);
    },
    setApiKey: (key) => real.setApiKey(key),
    checkApiKey: () => real.checkApiKey(),
    clearApiKey: () => {
      real.clearApiKey();
    },
    // The player plays the demo's video while the demo runs, and only then.
    playerFailed: (videoId, code) => {
      (demo ?? real).playerFailed(videoId, code);
    },
    nudgeOffset: (trackUri, videoId, deltaSeconds) => {
      owner(trackUri).nudgeOffset(trackUri, videoId, deltaSeconds);
    },
    setOffset: (trackUri, videoId, seconds) => {
      owner(trackUri).setOffset(trackUri, videoId, seconds);
    },
    confirmOffset: (trackUri, videoId) => {
      owner(trackUri).confirmOffset(trackUri, videoId);
    },
    resetOffset: (trackUri, videoId) => {
      owner(trackUri).resetOffset(trackUri, videoId);
    },
    checkVideo: (track, videoId) => owner(track.uri).checkVideo(track, videoId),
    storeChanged: (trackUri, change) => {
      owner(trackUri).storeChanged(trackUri, change);
    },
    stop() {
      demo?.stop();
      real.stop();
    },
  };
}
