/**
 * The resolver's sources, built in one call (docs/BRIEF.md, "Resolver", items 2 and 3): the
 * YouTube Data API and the free sources, over one HTTP client, so that every request of the
 * process to a host shares that host's pacing. Build them once per process.
 *
 * In the app:
 *
 *   const { youtube, free } = createSources({
 *     fetch: globalThis.fetch, now: Date.now, sleep: timerSleep,
 *     artists: store, userAgent: appUserAgent(app.getVersion()),
 *   });
 *
 * Tests and the fixture replay pass their own `fetch`, clock and sleep.
 */
import { createFreeSources, type ArtistCache } from './free';
import { createHttp, type FetchLike, type Sleep } from './http';
import type { FreeSources, YouTubeSource } from './types';
import { createYouTubeSource } from './youtube';

export { ALLOWED_HOSTS, timerSleep, type FetchLike, type Sleep } from './http';
export type { ArtistCache } from './free';

export interface SourcesOptions {
  /** WHATWG `fetch`: `globalThis.fetch` in the app. */
  fetch: FetchLike;
  /** Epoch milliseconds. */
  now: () => number;
  /** `timerSleep` in the app. */
  sleep: Sleep;
  /** Where the free sources keep what they learn about an artist: the store. */
  artists: ArtistCache;
  /** `appUserAgent(version)`: sent to the free sources and nowhere else (D-029). */
  userAgent: string;
}

export interface Sources {
  youtube: YouTubeSource;
  free: FreeSources;
}

export function createSources(options: SourcesOptions): Sources {
  const { fetch, now, sleep, userAgent, artists } = options;
  const http = createHttp({ fetch, now, sleep, userAgent });
  return {
    youtube: createYouTubeSource(http),
    free: createFreeSources({ http, artists, now }),
  };
}
