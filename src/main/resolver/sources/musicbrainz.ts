/**
 * MusicBrainz, asked the way D-032 describes (docs/DECISIONS.md): a recording search by title and
 * artist, whose artist credits give the artist's id; the artist's URL relationships, which give
 * the official YouTube channel (relationship `youtube`, without ended ones), the auto-generated
 * Topic channel (`youtube music`, not an official channel: it holds art tracks) and the Wikidata
 * id; and a recording's relationships, whose `free streaming` links on `www.youtube.com` are
 * candidates (`music.youtube.com` links are art tracks) and whose `music video` relationship
 * leads to the recording of the video, which is where MusicBrainz usually keeps the video's link.
 *
 * MusicBrainz allows one request a second, and is often busy (`http.ts` paces and retries). Its
 * relationship data is CC0.
 *
 * Reading answers and choosing among recordings are pure (`parse*`, `artistIdFor`,
 * `pickRecordings`); asking goes through `http.ts`.
 */
import { channelRefFromUrl, comparisonForm, parseTrack, videoIdFromUrl } from '../core';
import type { ParsedTrack } from '../core';
import type { TrackQuery } from '../types';
import { failed, failureForStatus, type Http } from './http';
import { eachItem, fieldsOf, isObject, parsed, problem, type Parsed } from './json';
import type { SourceFailure, SourceResult } from './types';

const API = 'https://musicbrainz.org/ws/2';

/**
 * Recordings asked of one search, as in the spike. A search answer carries every recording's
 * releases (up to a megabyte for 25 recordings of a famous song), so asking for more costs real
 * time; the recordings that matter score highest and come first.
 */
export const SEARCH_LIMIT = 25;

const MBID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u;
const CHANNEL_ID = /^UC[\w-]{22}$/u;
const WIKIDATA_ITEM = /^https?:\/\/(?:www\.)?wikidata\.org\/wiki\/(Q[1-9]\d*)$/u;

// ---- What the resolver reads --------------------------------------------------------------------

export interface MbCredit {
  artistId: string;
  /** The artist's name in MusicBrainz. */
  artistName: string;
  /** The name on this credit, which can differ (`Ezhel` credited as `EZHEL`). */
  creditedAs: string;
}

export interface MbRecording {
  id: string;
  title: string;
  /** Empty when there is none. */
  disambiguation: string;
  lengthMs: number | null;
  /** A video recording: what MusicBrainz files a music video under. */
  video: boolean;
  credits: MbCredit[];
}

export interface MbArtistLinks {
  /** Official channels: `youtube` relationships naming a channel id, not ended. */
  channelIds: string[];
  /** Auto-generated Topic channels (`youtube music`): never official. */
  topicChannelIds: string[];
  wikidataId: string | null;
}

export interface MbRecordingLinks {
  /** Videos on `www.youtube.com` that the recording is streamed as. */
  videoIds: string[];
  /** Video recordings linked as this recording's music video. */
  musicVideoIds: string[];
}

export interface MusicBrainz {
  searchRecordings(query: string, signal?: AbortSignal): Promise<SourceResult<MbRecording[]>>;
  artistLinks(artistId: string, signal?: AbortSignal): Promise<SourceResult<MbArtistLinks>>;
  recordingLinks(
    recordingId: string,
    signal?: AbortSignal,
  ): Promise<SourceResult<MbRecordingLinks>>;
}

export function createMusicBrainz(http: Http): MusicBrainz {
  const ask = async <T>(
    what: string,
    url: string,
    parse: (body: unknown) => SourceResult<T>,
    signal: AbortSignal | undefined,
  ): Promise<SourceResult<T>> => {
    const reply = await http.get({ url, signal });
    if (!reply.ok) return reply;
    if (reply.value.status !== 200) return failed(failureForStatus(what, reply.value));
    return parse(reply.value.body);
  };
  const refuse = (what: string): Promise<{ ok: false; failure: SourceFailure }> =>
    Promise.resolve(failed({ kind: 'unexpected', detail: `${what}: not an MBID` }));

  return {
    searchRecordings(query, signal) {
      const params = `query=${encodeURIComponent(query)}&limit=${String(SEARCH_LIMIT)}&fmt=json`;
      return ask('musicbrainz search', `${API}/recording?${params}`, parseRecordingSearch, signal);
    },
    artistLinks(artistId, signal) {
      if (!MBID.test(artistId)) return refuse('musicbrainz artist');
      const url = `${API}/artist/${artistId}?inc=url-rels&fmt=json`;
      return ask('musicbrainz artist', url, parseArtistLinks, signal);
    },
    recordingLinks(recordingId, signal) {
      if (!MBID.test(recordingId)) return refuse('musicbrainz recording');
      const url = `${API}/recording/${recordingId}?inc=url-rels+recording-rels&fmt=json`;
      return ask('musicbrainz recording', url, parseRecordingLinks, signal);
    },
  };
}

// ---- Asking -------------------------------------------------------------------------------------

/**
 * The search D-032 measured: `recording:"<title>" AND artist:"<artist>"`, or `arid:<id>` when
 * the artist's id is already known. Inside a quoted phrase only `"` and `\` are special.
 * MusicBrainz folds Turkish letters itself.
 */
export function recordingQuery(title: string, artist: { id: string } | { name: string }): string {
  const by = 'id' in artist ? `arid:${artist.id}` : `artist:"${phrase(artist.name)}"`;
  return `recording:"${phrase(title)}" AND ${by}`;
}

function phrase(text: string): string {
  return text.replace(/[\\"]/gu, '\\$&');
}

export function isMbid(text: string): boolean {
  return MBID.test(text);
}

// ---- Reading ------------------------------------------------------------------------------------

export function parseRecordingSearch(body: unknown): SourceResult<MbRecording[]> {
  if (!isObject(body) || !Array.isArray(body.recordings)) {
    return unexpected('musicbrainz search: recordings');
  }
  const recordings = eachItem(body.recordings, 'recordings', parseRecording);
  return recordings.ok
    ? { ok: true, value: recordings.value }
    : unexpected(`musicbrainz search: ${recordings.problem}`);
}

function parseRecording(item: unknown, path: string): Parsed<MbRecording> {
  const recording = fieldsOf(item, path);
  const id = recording.text('id');
  const title = recording.text('title');
  const disambiguation = recording.optionalText('disambiguation') ?? '';
  if (recording.problem !== null) return problem(recording.problem);
  if (!MBID.test(id)) return problem(`${path}.id`);
  if (!isObject(item)) return problem(path);

  const length = item.length;
  if (length !== undefined && length !== null && typeof length !== 'number') {
    return problem(`${path}.length`);
  }
  const creditList = item['artist-credit'];
  if (!Array.isArray(creditList)) return problem(`${path}.artist-credit`);
  const credits: MbCredit[] = [];
  for (const [index, entry] of creditList.entries()) {
    const creditPath = `${path}.artist-credit[${String(index)}]`;
    const credit = fieldsOf(entry, creditPath);
    const creditedAs = credit.text('name');
    const artist = credit.object('artist');
    const artistId = artist.text('id');
    const artistName = artist.text('name');
    if (credit.problem !== null) return problem(credit.problem);
    if (!MBID.test(artistId)) return problem(`${creditPath}.artist.id`);
    credits.push({ artistId, artistName, creditedAs });
  }
  return parsed({
    id,
    title,
    disambiguation,
    lengthMs: typeof length === 'number' && Number.isFinite(length) && length > 0 ? length : null,
    video: item.video === true,
    credits,
  });
}

export function parseArtistLinks(body: unknown): SourceResult<MbArtistLinks> {
  const relations = relationsOf(body, 'musicbrainz artist');
  if (!relations.ok) return relations;
  const channelIds: string[] = [];
  const topicChannelIds: string[] = [];
  let wikidataId: string | null = null;
  for (const relation of relations.value) {
    if (relation.target !== 'url') continue;
    if (relation.type === 'youtube' && !relation.ended) {
      const ref = channelRefFromUrl(relation.url);
      // A handle or a username would need `channels.list` to become an id: not worth a unit.
      if (ref?.type === 'id') addOnce(channelIds, ref.id);
    } else if (relation.type === 'youtube music') {
      // Ended or not: a Topic channel's videos are art tracks either way.
      const id = topicChannelId(relation.url);
      if (id !== null) addOnce(topicChannelIds, id);
    } else if (relation.type === 'wikidata' && !relation.ended) {
      wikidataId ??= WIKIDATA_ITEM.exec(relation.url)?.[1] ?? null;
    }
  }
  return {
    ok: true,
    value: {
      channelIds: channelIds.filter((id) => !topicChannelIds.includes(id)),
      topicChannelIds,
      wikidataId,
    },
  };
}

export function parseRecordingLinks(body: unknown): SourceResult<MbRecordingLinks> {
  const relations = relationsOf(body, 'musicbrainz recording');
  if (!relations.ok) return relations;
  const videoIds: string[] = [];
  const musicVideoIds: string[] = [];
  for (const relation of relations.value) {
    if (relation.target === 'url') {
      if (relation.type !== 'free streaming' || relation.ended) continue;
      if (hostOf(relation.url) !== 'www.youtube.com') continue;
      const id = videoIdFromUrl(relation.url);
      if (id !== null) addOnce(videoIds, id);
    } else if (relation.type === 'music video' && relation.video) {
      addOnce(musicVideoIds, relation.recordingId);
    }
  }
  return { ok: true, value: { videoIds, musicVideoIds } };
}

type Relation =
  | { target: 'url'; type: string; ended: boolean; url: string }
  | { target: 'recording'; type: string; ended: boolean; recordingId: string; video: boolean };

/** The URL and recording relationships of a looked-up entity; others are left out. */
function relationsOf(body: unknown, what: string): SourceResult<Relation[]> {
  if (!isObject(body) || !Array.isArray(body.relations)) return unexpected(`${what}: relations`);
  const relations = eachItem(body.relations, 'relations', (item, path): Parsed<Relation | null> => {
    const relation = fieldsOf(item, path);
    const type = relation.text('type');
    const url = relation.optionalObject('url');
    const recording = relation.optionalObject('recording');
    const ended = isObject(item) && item.ended === true;
    if (url !== null) {
      const resource = url.text('resource');
      if (relation.problem !== null) return problem(relation.problem);
      return parsed({ target: 'url', type, ended, url: resource });
    }
    if (recording !== null) {
      const id = recording.text('id');
      if (relation.problem !== null) return problem(relation.problem);
      if (!MBID.test(id)) return problem(`${path}.recording.id`);
      const video = isObject(item) && isObject(item.recording) && item.recording.video === true;
      return parsed({ target: 'recording', type, ended, recordingId: id, video });
    }
    // Some other kind of relationship (an artist, a work): not read here.
    return relation.problem === null ? parsed(null) : problem(relation.problem);
  });
  if (!relations.ok) return unexpected(`${what}: ${relations.problem}`);
  return { ok: true, value: relations.value.filter((relation) => relation !== null) };
}

// ---- Choosing -----------------------------------------------------------------------------------

/**
 * The id of the artist credited as `name` (compared in comparison form), taken from the first
 * recording in the search's order that credits them; null when none does.
 */
export function artistIdFor(recordings: readonly MbRecording[], name: string): string | null {
  const wanted = comparisonForm(name);
  if (wanted === '') return null;
  for (const recording of recordings) {
    for (const credit of recording.credits) {
      if (
        comparisonForm(credit.artistName) === wanted ||
        comparisonForm(credit.creditedAs) === wanted
      ) {
        return credit.artistId;
      }
    }
  }
  return null;
}

export interface RecordingPick {
  /** The audio recording that is most likely this track. */
  audio: string | null;
  /** The video recording of the same song and version, if the search found one. */
  video: string | null;
}

/**
 * The recordings among a search's that are this track: credited to the artist, with the same
 * title (in full or short, in comparison form) and the same version (live, remix, acoustic, ...;
 * MusicBrainz often puts it in the disambiguation). A different version is a different
 * recording, with links of its own, so it is never taken instead. Among those that qualify: an
 * exact title first, then the closest length, then the search's order.
 */
export function pickRecordings(
  recordings: readonly MbRecording[],
  track: ParsedTrack,
  artistId: string,
): RecordingPick {
  const trackForms = new Set([comparisonForm(track.title), comparisonForm(track.shortTitle)]);
  trackForms.delete('');
  const versions = track.version.flags.join(',');

  const fitting = recordings.flatMap((recording, order) => {
    if (!recording.credits.some((credit) => credit.artistId === artistId)) return [];
    const parsedTitle = parseTrack(asTrack(recording.title));
    const forms = [comparisonForm(parsedTitle.title), comparisonForm(parsedTitle.shortTitle)];
    if (!forms.some((form) => trackForms.has(form))) return [];
    if (versionOf(recording).join(',') !== versions) return [];
    const length = recording.lengthMs;
    const song = track.durationSeconds;
    return [
      {
        recording,
        exact: comparisonForm(recording.title) === comparisonForm(track.title),
        distance: length === null || song === null ? Infinity : Math.abs(length / 1_000 - song),
        order,
      },
    ];
  });
  fitting.sort(
    (a, b) => Number(b.exact) - Number(a.exact) || a.distance - b.distance || a.order - b.order,
  );
  return {
    audio: fitting.find((fit) => !fit.recording.video)?.recording.id ?? null,
    video: fitting.find((fit) => fit.recording.video)?.recording.id ?? null,
  };
}

/** The version flags of a recording, from its title and its disambiguation. */
function versionOf(recording: MbRecording): readonly string[] {
  const note = recording.disambiguation.replace(/[()[\]{}]/gu, ' ').trim();
  const name = note === '' ? recording.title : `${recording.title} (${note})`;
  return parseTrack(asTrack(name)).version.flags;
}

/** A MusicBrainz title in the shape `parseTrack` reads. Only the name matters to it here. */
function asTrack(name: string): TrackQuery {
  return {
    uri: 'musicbrainz:recording',
    kind: 'track',
    name,
    artist: '',
    album: '',
    albumArtist: '',
    durationSeconds: 0,
  };
}

// ---- Helpers ------------------------------------------------------------------------------------

/** The channel id of a Topic channel link: `music.youtube.com/channel/UC…` or `/browse/UC…`. */
function topicChannelId(url: string): string | null {
  const host = hostOf(url);
  if (host === null || !(host === 'youtube.com' || host.endsWith('.youtube.com'))) return null;
  const match = /^\/(?:channel|browse)\/([^/]+)\/?$/u.exec(new URL(url).pathname);
  const id = match?.[1];
  return id !== undefined && CHANNEL_ID.test(id) ? id : null;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function addOnce(list: string[], value: string): void {
  if (!list.includes(value)) list.push(value);
}

function unexpected(detail: string): { ok: false; failure: SourceFailure } {
  return failed({ kind: 'unexpected', detail });
}
