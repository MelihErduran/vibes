/**
 * A stored track as the library shows it (src/shared/library.ts): the video it shows when it
 * plays, every other video known for it and where each stands, and the user's say in it.
 *
 * Pure: the store's records, YouTube's facts and the time come in as arguments. The video a
 * song shows is worked out exactly as the resolver service does it for a track that starts
 * playing (`pickFromRanking`, src/main/resolver/candidates.ts), so the library cannot say one
 * thing and the window show another.
 *
 * What goes out is kept within what the library window's check accepts: text cut to its limit,
 * every video id a real one, each video once and no more than MAX_LIBRARY_VIDEOS of them.
 */
import {
  MAX_LIBRARY_VIDEOS,
  type LibrarySong,
  type LibrarySongDetail,
  type LibraryStanding,
  type LibraryVideo,
} from '@shared/library';
import type { NoMatchReason } from '@shared/match';
import { isVideoId } from '@shared/player-protocol';
import { isNoChoice, type SongOptions } from '@shared/showing';
import { isOffsetSeconds, type VideoOffset } from '@shared/sync';
import {
  cut,
  matchedVideo,
  pickFromRanking,
  rankStored,
  type StoredRanking,
} from '../resolver/candidates';
import { canPlay, isAcceptable } from '../resolver/core';
import { firstGuess } from '../resolver/offsets';
import type { ScoredCandidate, TrackQuery, VideoFacts } from '../resolver/types';
import type { StoredOffset, StoredTrack } from '../store/store';

export interface DescribeInput {
  stored: StoredTrack;
  /** Facts for the track's videos, as far as they are known: candidates, pin and turned down. */
  facts: ReadonlyMap<string, VideoFacts>;
  /** Videos the embedded player could not play. */
  unplayable: ReadonlySet<string>;
  /** The user's offsets for this track's videos. */
  offsets: ReadonlyMap<string, StoredOffset>;
  /** The user's choices for this song (src/shared/showing.ts). */
  options: SongOptions;
  /** The cover for every song without a choice of its own. */
  coverAlways: boolean;
  /** It is the song that is playing. */
  playing: boolean;
  /**
   * The video on screen for it, when it is playing and has one: it stays the one shown while it
   * may be, as in the window, where a better video allowed again does not take its place.
   */
  onScreen: string | null;
  now: number;
  /** A YouTube key is there to check links with (`isStillValid`). */
  keyAvailable: boolean;
}

/** In this order after the one shown. */
const ORDER: readonly LibraryStanding[] = ['available', 'turned-down', 'unplayable', 'ruled-out'];

/** Nothing is known about the video: it starts with the song until the user says otherwise. */
const UNKNOWN_GUESS: VideoOffset = { seconds: 0, origin: 'guess' };

function text(value: string): string {
  return cut(value) ?? '';
}

function seconds(value: number | null): number | null {
  return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
}

function userOffset(
  offsets: ReadonlyMap<string, StoredOffset>,
  videoId: string,
): VideoOffset | null {
  const stored = offsets.get(videoId);
  return stored !== undefined && isOffsetSeconds(stored.seconds)
    ? { seconds: stored.seconds, origin: 'user' }
    : null;
}

/** Where a ranked video stands, the one shown aside. */
function standingOf(candidate: ScoredCandidate, input: DescribeInput, ranked: StoredRanking) {
  const { videoId } = candidate;
  if (input.stored.rejections.some((rejection) => rejection.videoId === videoId)) {
    return 'turned-down';
  }
  if (input.unplayable.has(videoId)) return 'unplayable';
  const pinned = videoId === ranked.pinId;
  return (pinned && canPlay(candidate)) || isAcceptable(candidate) ? 'available' : 'ruled-out';
}

function rankedVideo(
  candidate: ScoredCandidate,
  standing: LibraryStanding,
  input: DescribeInput,
  ranked: StoredRanking,
): LibraryVideo {
  const { videoId } = candidate;
  const video = matchedVideo(
    candidate,
    input.facts.get(videoId) ?? null,
    ranked.sourcesOf.get(videoId) ?? [],
  );
  return {
    videoId,
    title: video.title,
    channelTitle: video.channelTitle,
    durationSeconds: video.durationSeconds,
    kind: video.kind,
    standing,
    pinned: videoId === ranked.pinId,
    offset: userOffset(input.offsets, videoId) ?? firstGuess(input.stored.track, video),
  };
}

/** A video that was turned down and is no longer among the candidates: its id, and facts if any. */
function turnedDownVideo(videoId: string, input: DescribeInput): LibraryVideo {
  const facts = input.facts.get(videoId) ?? null;
  return {
    videoId,
    title: cut(facts?.title ?? null),
    channelTitle: cut(facts?.channelTitle ?? null),
    durationSeconds: seconds(facts?.durationSeconds ?? null),
    kind: null,
    standing: 'turned-down',
    pinned: false,
    offset: userOffset(input.offsets, videoId) ?? UNKNOWN_GUESS,
  };
}

/** Why a song with no video has none, as far as the store says. */
function reasonForNone(
  stored: StoredTrack,
  ranked: StoredRanking,
  picked: 'nothing-found' | 'none-left',
): NoMatchReason | null {
  if (stored.noMatch !== null) return stored.noMatch.reason;
  // Nothing to choose from and no verdict: not looked up yet, or what was found has expired.
  return ranked.ranking.length === 0 ? null : picked;
}

function songFields(
  track: TrackQuery,
): Pick<LibrarySong, 'trackUri' | 'name' | 'artist' | 'album' | 'durationSeconds'> {
  return {
    trackUri: track.uri,
    name: text(track.name),
    artist: text(track.artist),
    album: text(track.album),
    durationSeconds: seconds(track.durationSeconds) ?? 0,
  };
}

/** The song with every video known for it. */
export function describeSong(input: DescribeInput): LibrarySongDetail {
  const { stored, options } = input;
  const ranked = rankStored(input);
  const pick = pickFromRanking(ranked, input.facts, input.onScreen);
  const shownId = pick.status === 'chosen' ? pick.video.videoId : null;

  const videos: LibraryVideo[] = [];
  const listed = new Set<string>();
  const add = (video: LibraryVideo): void => {
    if (listed.has(video.videoId) || !isVideoId(video.videoId)) return;
    listed.add(video.videoId);
    videos.push(video);
  };
  const standings = new Map<string, LibraryStanding>(
    ranked.ranking.map((candidate) => [
      candidate.videoId,
      candidate.videoId === shownId ? 'shown' : standingOf(candidate, input, ranked),
    ]),
  );
  for (const standing of ['shown', ...ORDER] as const) {
    for (const candidate of ranked.ranking) {
      if (standings.get(candidate.videoId) === standing) {
        add(rankedVideo(candidate, standing, input, ranked));
      }
    }
    if (standing === 'turned-down') {
      // Oldest first, as the store gives them.
      for (const { videoId } of stored.rejections) add(turnedDownVideo(videoId, input));
    }
  }

  const shown = videos.find((video) => video.standing === 'shown') ?? null;
  return {
    ...songFields(stored.track),
    video: shown,
    noVideo:
      shown !== null || pick.status === 'chosen'
        ? null
        : reasonForNone(stored, ranked, pick.reason),
    choices: pick.status === 'chosen' ? pick.count : 0,
    cover: options.cover,
    showsCover: options.cover ?? input.coverAlways,
    edited:
      stored.pin !== null ||
      stored.rejections.length > 0 ||
      input.offsets.size > 0 ||
      !isNoChoice(options),
    playing: input.playing,
    // The one shown is first, so the cut never takes it.
    videos: videos.slice(0, MAX_LIBRARY_VIDEOS),
  };
}

/** The song as a row of the list: without its other videos. */
export function summaryOf(detail: LibrarySongDetail): LibrarySong {
  const { trackUri, name, artist, album, durationSeconds, video, noVideo } = detail;
  const { choices, cover, showsCover, edited, playing } = detail;
  return {
    trackUri,
    name,
    artist,
    album,
    durationSeconds,
    video,
    noVideo,
    choices,
    cover,
    showsCover,
    edited,
    playing,
  };
}
