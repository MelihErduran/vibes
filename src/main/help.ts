/**
 * The pages outside vibes that the UI can ask for: the ones it names (`HELP_TOPICS`), and the
 * page of a YouTube video it names by id. Nothing else: the UI never gives an address.
 */
import type { HelpTopic } from '@shared/ipc';
import { isVideoId } from '@shared/player-protocol';

export const HELP_URLS: Readonly<Record<HelpTopic, string>> = {
  /** System Settings > Privacy & Security > Automation. */
  'automation-settings':
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
  /** Where a YouTube Data API key is made. */
  'youtube-key': 'https://developers.google.com/youtube/v3/getting-started',
};

/**
 * A video's own page on youtube.com, for looking at one before choosing it in the library, which
 * has no player. Null for anything that is not a video id, so that no other text reaches a URL.
 */
export function youtubeWatchUrl(videoId: string): string | null {
  return isVideoId(videoId) ? `https://www.youtube.com/watch?v=${videoId}` : null;
}
