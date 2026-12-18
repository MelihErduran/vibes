/**
 * The pages outside vibes that the UI can ask for: the ones it names (`HELP_TOPICS`), and the
 * page of a YouTube video it names by id. Nothing else: the UI never gives an address.
 */
import { APP_REPOSITORY_URL } from '@shared/app-identity';
import type { HelpTopic } from '@shared/ipc';
import { isVideoId } from '@shared/player-protocol';

export const HELP_URLS: Readonly<Record<HelpTopic, string>> = {
  /** System Settings > Privacy & Security > Automation. */
  'automation-settings':
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
  /** Google's own page on getting a YouTube Data API key. */
  'youtube-key': 'https://developers.google.com/youtube/v3/getting-started',
  /** The three steps of the setup's key guide (D-069). */
  'cloud-project': 'https://console.cloud.google.com/projectcreate',
  'cloud-enable-api': 'https://console.cloud.google.com/apis/library/youtube.googleapis.com',
  'cloud-credentials': 'https://console.cloud.google.com/apis/credentials',
  /** The addresses YouTube's Developer Policies give, III.A.1, III.A.2.c and III.D.2.c.ii. */
  'youtube-terms': 'https://www.youtube.com/t/terms',
  'google-privacy': 'https://www.google.com/policies/privacy',
  'google-security': 'https://security.google.com/settings/security/permissions',
  'privacy-policy': `${APP_REPOSITORY_URL}/blob/main/PRIVACY.md`,
  'source-code': APP_REPOSITORY_URL,
  license: `${APP_REPOSITORY_URL}/blob/main/LICENSE`,
  theaudiodb: 'https://www.theaudiodb.com/',
  musicbrainz: 'https://musicbrainz.org/',
  wikidata: 'https://www.wikidata.org/',
  lrclib: 'https://lrclib.net/',
};

/**
 * A video's own page on youtube.com, for looking at one before choosing it in the library, which
 * has no player. Null for anything that is not a video id, so that no other text reaches a URL.
 */
export function youtubeWatchUrl(videoId: string): string | null {
  return isVideoId(videoId) ? `https://www.youtube.com/watch?v=${videoId}` : null;
}
