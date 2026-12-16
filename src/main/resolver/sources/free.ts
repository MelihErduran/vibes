/**
 * The free sources as one (docs/BRIEF.md, "Resolver", item 2; docs/DECISIONS.md, D-032):
 * TheAudioDB for a quick candidate, MusicBrainz for the artist's channels and the recording's
 * video links, Wikidata for more channels. What they say comes out as `FreeFindings`, handed to
 * `onFindings` as each answer arrives, because MusicBrainz can take half a minute and the
 * resolver service does not wait for it.
 *
 * For a track, in parallel where the hosts differ:
 *
 * - TheAudioDB, with the title as Spotify gives it, then once more without decorations
 *   (`parseTrack`'s title), until it knows the track. Not asked for a live or remix version:
 *   its search returns the studio track for those, so its link would be the wrong video.
 * - MusicBrainz: a recording search for the primary artist and the title, whose credits give the
 *   artist's id. Then the artist's links (official channels, the Topic channel, the Wikidata
 *   item), and Wikidata's P2397 for that item, alongside. Then the links of the recording that is
 *   this track and of its video recording, which hold YouTube videos.
 *
 * TheAudioDB is the quick one: one or two requests, about 0.16 s each when measured on the
 * fixture tracks. Once it has answered, the findings say `quickAnswered`, so the resolver can
 * search without waiting for MusicBrainz, whose answers come seconds later.
 *
 * What is learned about the artist is kept in the artist cache under the comparison form of the
 * primary artist's name, so the next track by them skips the artist's links and Wikidata and has
 * its channels at once: 30 days when a channel was found, 7 when none was (a channel may be added
 * to MusicBrainz or Wikidata any day), and never when a request it depends on failed, because
 * then "nothing" may only mean "no answer". An artist MusicBrainz does not find is not cached at
 * all: there is nothing to skip next time, and the next track's search may find them.
 *
 * `lookup` never rejects; a source that fails is listed in `failures` and the others go on.
 */
import { comparisonForm, parseTrack, type ParsedTrack } from '../core';
import type { ArtistRecord, Store } from '../../store/store';
import type { OfficialChannel, TrackQuery } from '../types';
import type { Http } from './http';
import {
  artistIdFor,
  createMusicBrainz,
  isMbid,
  pickRecordings,
  recordingQuery,
  type MusicBrainz,
} from './musicbrainz';
import { createTheAudioDb, type TheAudioDb } from './theaudiodb';
import type {
  FreeCandidate,
  FreeFindings,
  FreeLookupOptions,
  FreeSourceName,
  FreeSources,
  SourceFailure,
} from './types';
import { createWikidata, type Wikidata } from './wikidata';

const DAY_MS = 24 * 60 * 60 * 1_000;

/** How long an artist's channels are trusted (D-032). */
export const ARTIST_FOUND_MAX_AGE_MS = 30 * DAY_MS;

/** How long "looked up, no channel found" is trusted (D-032). */
export const ARTIST_EMPTY_MAX_AGE_MS = 7 * DAY_MS;

const FREE_SOURCES: readonly FreeSourceName[] = ['theaudiodb', 'musicbrainz', 'wikidata'];

const INTERNAL_ERROR: SourceFailure = {
  kind: 'unexpected',
  detail: 'free sources: internal error',
};

/** The part of the store the free sources use. */
export type ArtistCache = Pick<Store, 'getArtist' | 'putArtist'>;

export interface FreeSourcesOptions {
  /** Shared with the YouTube source: the pacing per host lives in it. */
  http: Http;
  artists: ArtistCache;
  /** Epoch milliseconds. */
  now: () => number;
}

export function createFreeSources(options: FreeSourcesOptions): FreeSources {
  const sources: Clients = {
    theAudioDb: createTheAudioDb(options.http),
    musicBrainz: createMusicBrainz(options.http),
    wikidata: createWikidata(options.http),
  };
  return {
    async lookup(track, lookupOptions = {}) {
      const findings = createFindings(lookupOptions.onFindings);
      try {
        await lookUp(track, sources, options, findings, lookupOptions.signal);
      } catch {
        // A bug, not an answer: whatever was not asked yet is unknown.
        for (const source of FREE_SOURCES) findings.fail(source, INTERNAL_ERROR);
      }
      return findings.finish();
    },
  };
}

/** The key an artist is cached under; empty when the track credits nobody. */
export function artistKey(track: ParsedTrack): string {
  const primary = track.artists[0];
  return primary === undefined ? '' : comparisonForm(primary);
}

/** Whether a cached record may still be used at `now`. */
export function isFresh(record: ArtistRecord, now: number): boolean {
  const maxAge = record.channels.length > 0 ? ARTIST_FOUND_MAX_AGE_MS : ARTIST_EMPTY_MAX_AGE_MS;
  const age = now - record.fetchedAt;
  return age >= 0 && age < maxAge;
}

// ---- One lookup ---------------------------------------------------------------------------------

interface Clients {
  theAudioDb: TheAudioDb;
  musicBrainz: MusicBrainz;
  wikidata: Wikidata;
}

/** What this lookup learned about the artist, for the cache. */
interface Learned {
  theAudioDbId: string | null;
  /** Set once the artist's part finished without a failure. */
  artist: Pick<ArtistRecord, 'channels' | 'musicbrainzId' | 'wikidataId'> | null;
}

async function lookUp(
  track: TrackQuery,
  sources: Clients,
  { artists, now }: FreeSourcesOptions,
  findings: Findings,
  signal: AbortSignal | undefined,
): Promise<void> {
  const parsed = parseTrack(track);
  const primary = parsed.artists[0];
  const key = artistKey(parsed);
  if (primary === undefined || key === '' || comparisonForm(parsed.title) === '') return;

  const cached = readArtist(artists, key, now());
  if (cached !== null) findings.addChannels(cached.channels);

  const learned: Learned = { theAudioDbId: null, artist: null };
  const context: LookupContext = { parsed, primary, sources, findings, learned, signal };
  const audioDb = askTheAudioDb(context, track.name)
    .catch(() => {
      // A bug, not an answer: what it had not asked yet is unknown.
      findings.fail('theaudiodb', INTERNAL_ERROR);
    })
    .then(() => {
      // TheAudioDB's was the quick answer, and the cached channels went in before it was asked:
      // what is left is MusicBrainz and Wikidata, which take seconds.
      findings.answerQuick();
    });
  const [, musicBrainzAsked] = await Promise.allSettled([audioDb, askMusicBrainz(context, cached)]);
  // A bug in it, not an answer: what it had not asked yet is unknown.
  if (musicBrainzAsked.status === 'rejected') {
    findings.fail('musicbrainz', INTERNAL_ERROR);
    learned.artist = null;
  }

  if (cached === null && learned.artist !== null) {
    writeArtist(artists, {
      key,
      ...learned.artist,
      theAudioDbId: learned.theAudioDbId,
      fetchedAt: now(),
    });
  }
}

interface LookupContext {
  parsed: ParsedTrack;
  primary: string;
  sources: Clients;
  findings: Findings;
  learned: Learned;
  signal: AbortSignal | undefined;
}

async function askTheAudioDb(context: LookupContext, spotifyTitle: string): Promise<void> {
  const { parsed, primary, sources, findings, learned, signal } = context;
  const flags = parsed.version.flags;
  if (flags.includes('live') || flags.includes('remix')) return;

  const wanted = comparisonForm(primary);
  const titles = [...new Set([spotifyTitle.trim(), parsed.title.trim()])].filter((t) => t !== '');
  for (const title of titles) {
    const answer = await sources.theAudioDb.searchTrack(primary, title, signal);
    if (!answer.ok) {
      findings.fail('theaudiodb', answer.failure);
      return;
    }
    const found = answer.value;
    // A track filed under someone else is not this one.
    if (!found?.artistNames.some((name) => comparisonForm(name) === wanted)) continue;
    learned.theAudioDbId = found.artistId;
    if (found.videoId !== null) {
      findings.addCandidates([{ videoId: found.videoId, source: 'theaudiodb' }]);
    }
    return;
  }
}

async function askMusicBrainz(context: LookupContext, cached: ArtistRecord | null): Promise<void> {
  const { parsed, primary, sources, findings, learned, signal } = context;
  const mb = sources.musicBrainz;
  const cachedId = cached?.musicbrainzId ?? null;
  const knownId = cachedId !== null && isMbid(cachedId) ? cachedId : null;

  const query = recordingQuery(
    parsed.title,
    knownId === null ? { name: primary } : { id: knownId },
  );
  const search = await mb.searchRecordings(query, signal);
  if (!search.ok) {
    findings.fail('musicbrainz', search.failure);
    return;
  }
  const artistId = knownId ?? artistIdFor(search.value, primary);
  if (artistId === null) return;

  // The artist's part, unless the cache had it. Wikidata runs alongside the recordings.
  let wikidata: Promise<void> = Promise.resolve();
  if (cached === null) {
    const links = await mb.artistLinks(artistId, signal);
    if (!links.ok) {
      findings.fail('musicbrainz', links.failure);
    } else {
      const { channelIds, topicChannelIds, wikidataId } = links.value;
      const channels = channelIds.map((channelId) => official(channelId, 'musicbrainz'));
      findings.addChannels(channels);
      if (wikidataId === null) {
        learned.artist = { channels, musicbrainzId: artistId, wikidataId: null };
      } else {
        wikidata = askWikidata(context, wikidataId, topicChannelIds).then(
          (more) => {
            if (more !== null) {
              learned.artist = {
                channels: uniqueChannels([...channels, ...more]),
                musicbrainzId: artistId,
                wikidataId,
              };
            }
          },
          () => {
            findings.fail('wikidata', INTERNAL_ERROR);
          },
        );
      }
    }
  }

  const pick = pickRecordings(search.value, parsed, artistId);
  let linkedVideo: string | null = null;
  if (pick.audio !== null && signal?.aborted !== true) {
    const links = await mb.recordingLinks(pick.audio, signal);
    if (links.ok) {
      findings.addCandidates(links.value.videoIds.map(fromMusicBrainz));
      linkedVideo = links.value.musicVideoIds[0] ?? null;
    } else {
      findings.fail('musicbrainz', links.failure);
    }
  }
  // The video recording the audio one links to, or else the one the search found.
  const video = linkedVideo ?? pick.video;
  if (video !== null && video !== pick.audio && signal?.aborted !== true) {
    const links = await mb.recordingLinks(video, signal);
    if (links.ok) {
      findings.addCandidates(links.value.videoIds.map(fromMusicBrainz));
    } else {
      findings.fail('musicbrainz', links.failure);
    }
  }
  await wikidata;
}

/** Wikidata's channels for the item, without Topic channels; null when it could not answer. */
async function askWikidata(
  context: LookupContext,
  itemId: string,
  topicChannelIds: readonly string[],
): Promise<OfficialChannel[] | null> {
  const answer = await context.sources.wikidata.channelIds(itemId, context.signal);
  if (!answer.ok) {
    context.findings.fail('wikidata', answer.failure);
    return null;
  }
  const channels = answer.value
    .filter((channelId) => !topicChannelIds.includes(channelId))
    .map((channelId) => official(channelId, 'wikidata'));
  context.findings.addChannels(channels);
  return channels;
}

// ---- The artist cache ---------------------------------------------------------------------------

/** The cached record, if there is one still fresh. A store that cannot be read is a miss. */
function readArtist(artists: ArtistCache, key: string, now: number): ArtistRecord | null {
  try {
    const record = artists.getArtist(key);
    return record !== null && isFresh(record, now) ? record : null;
  } catch {
    return null;
  }
}

/** Keeps a record if the store will take it; not keeping it only costs a lookup next time. */
function writeArtist(artists: ArtistCache, record: ArtistRecord): void {
  try {
    artists.putArtist(record);
  } catch {
    // Nothing to do: the next track by this artist asks again.
  }
}

// ---- Findings, as they accumulate ---------------------------------------------------------------

interface Findings {
  addCandidates(candidates: readonly FreeCandidate[]): void;
  addChannels(channels: readonly OfficialChannel[]): void;
  /** Records a source's first failure; later ones from the same source add nothing. */
  fail(source: FreeSourceName, failure: SourceFailure): void;
  /** The quick answers are in (`FreeFindings.quickAnswered`). */
  answerQuick(): void;
  /** The final findings, handed out once with `complete: true`. */
  finish(): FreeFindings;
}

function createFindings(onFindings: FreeLookupOptions['onFindings']): Findings {
  const candidates: FreeCandidate[] = [];
  const channels: OfficialChannel[] = [];
  const failures: { source: FreeSourceName; failure: SourceFailure }[] = [];
  let quickAnswered = false;
  let finished = false;

  const snapshot = (complete: boolean): FreeFindings => ({
    candidates: [...candidates],
    channels: [...channels],
    complete,
    quickAnswered: quickAnswered || complete,
    failures: [...failures],
  });
  const tell = (findings: FreeFindings): void => {
    try {
      onFindings?.(findings);
    } catch {
      // The listener's own error must not stop the lookup, nor make it reject.
    }
  };
  const changed = (): void => {
    if (!finished) tell(snapshot(false));
  };

  return {
    addCandidates(more) {
      let added = false;
      for (const candidate of more) {
        const known = candidates.some(
          (c) => c.videoId === candidate.videoId && c.source === candidate.source,
        );
        if (!known) {
          candidates.push(candidate);
          added = true;
        }
      }
      if (added) changed();
    },
    addChannels(more) {
      const before = channels.length;
      for (const channel of uniqueChannels(more)) {
        if (
          !channels.some((c) => c.channelId === channel.channelId && c.source === channel.source)
        ) {
          channels.push(channel);
        }
      }
      if (channels.length > before) changed();
    },
    fail(source, failure) {
      if (failures.some((entry) => entry.source === source)) return;
      failures.push({ source, failure });
      changed();
    },
    answerQuick() {
      if (quickAnswered) return;
      quickAnswered = true;
      changed();
    },
    finish() {
      const final = snapshot(true);
      if (!finished) {
        finished = true;
        tell(final);
      }
      return final;
    },
  };
}

// ---- Helpers ------------------------------------------------------------------------------------

function official(channelId: string, source: OfficialChannel['source']): OfficialChannel {
  return { channelId, source };
}

function fromMusicBrainz(videoId: string): FreeCandidate {
  return { videoId, source: 'musicbrainz' };
}

/** Without repeats of the same channel from the same source; different sources both stay. */
function uniqueChannels(channels: readonly OfficialChannel[]): OfficialChannel[] {
  const seen = new Set<string>();
  return channels.filter((channel) => {
    const id = `${channel.source} ${channel.channelId}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
