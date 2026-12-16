/**
 * Whose channel a video is on (docs/BRIEF.md, "Resolver", item 4: "Boost: official
 * artist/label/VEVO channel").
 *
 * The strongest evidence is a channel id that a free source (MusicBrainz, Wikidata, TheAudioDB)
 * says is the artist's: the caller looks those up and passes them in. Without one, the channel's
 * name is weaker evidence: `GölgeVEVO`, `Gölge`, `Gölge Official`, a station or studio known for
 * filming artists (KEXP, Akustikhane), or a known label. A name can be copied, an id cannot.
 */
import type { ScoreContext, VideoFacts } from '../types';
import { compilePhrases, firstPhrase } from './phrases';
import { compactForm, findPhrase, tokensOf } from './text';
import type { ParsedTrack } from './track';
import {
  ARTIST_CHANNEL_SUFFIXES,
  FAN_CHANNEL_WORDS,
  LABEL_CHANNELS,
  SESSION_CHANNELS,
} from './vocabulary';

export type ChannelCode =
  | 'official-channel'
  | 'vevo-channel'
  | 'artist-channel'
  | 'session-channel'
  | 'label-channel'
  | 'fan-channel';

export interface ChannelVerdict {
  /** The best thing the channel says about the video, or null if it says nothing. */
  readonly code: ChannelCode | null;
  readonly detail: string | null;
  /** The channel's name mentions a credited artist (a fan channel can too). */
  readonly namesArtist: boolean;
}

const ARTIST_SUFFIXES = ARTIST_CHANNEL_SUFFIXES.map(compactForm);
const LABELS = new Set(LABEL_CHANNELS.map(compactForm));
const SESSIONS = new Set(SESSION_CHANNELS.map(compactForm));
const FAN_WORDS = compilePhrases(FAN_CHANNEL_WORDS);
const VEVO = 'vevo';
/** Names shorter than this are not looked for inside a channel name written as one word. */
const MIN_COMPACT_NAME = 4;

/** Every name the track is credited to, the whole artist field first. */
export function creditedNames(track: ParsedTrack): string[] {
  const names = [track.credit, ...track.artists, ...track.featured];
  const seen = new Set<string>();
  return names.filter((name) => {
    const form = compactForm(name);
    if (form === '' || seen.has(form)) return false;
    seen.add(form);
    return true;
  });
}

export function judgeChannel(
  facts: VideoFacts,
  track: ParsedTrack,
  context: ScoreContext,
): ChannelVerdict {
  const channel = compactForm(facts.channelTitle);
  const channelTokens = tokensOf(facts.channelTitle);
  const names = creditedNames(track);
  const namesArtist = names.some((name) => {
    const compact = compactForm(name);
    return (
      findPhrase(channelTokens, tokensOf(name)) >= 0 ||
      (compact.length >= MIN_COMPACT_NAME && channel.includes(compact))
    );
  });
  const verdict = (code: ChannelCode | null, detail: string | null): ChannelVerdict => ({
    code,
    detail,
    namesArtist,
  });

  const vouchedBy = [
    ...new Set(
      context.officialChannels
        .filter((official) => official.channelId === facts.channelId)
        .map((official) => official.source),
    ),
  ].sort();
  if (vouchedBy.length > 0) {
    return verdict('official-channel', `${facts.channelTitle} (${vouchedBy.join(', ')})`);
  }

  for (const name of names) {
    if (channel === compactForm(name) + VEVO) return verdict('vevo-channel', facts.channelTitle);
  }
  for (const name of names) {
    const compact = compactForm(name);
    if (channel === compact || ARTIST_SUFFIXES.some((suffix) => channel === compact + suffix)) {
      return verdict('artist-channel', `${facts.channelTitle} is ${name}`);
    }
  }
  if (SESSIONS.has(channel)) return verdict('session-channel', facts.channelTitle);
  if (LABELS.has(channel) || (channel.endsWith(VEVO) && channel.length > VEVO.length)) {
    return verdict('label-channel', facts.channelTitle);
  }
  const fan = firstPhrase(channelTokens, FAN_WORDS);
  if (fan !== null) return verdict('fan-channel', `${facts.channelTitle}: "${fan.text}"`);
  return verdict(null, null);
}
