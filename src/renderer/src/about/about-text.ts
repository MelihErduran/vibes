/**
 * The words of the About window (D-068): what vibes is, where what it shows comes from, the
 * credits the data sources ask for, and the links YouTube's policies ask every client to keep in
 * reach. Neutral and short, because the wording is Melih's to change. Pure (about-text.test.ts).
 */
import type { AppInfo, HelpTopic } from '@shared/ipc';

export interface AboutLink {
  label: string;
  topic: HelpTopic;
}

export const ABOUT_TEXT = {
  title: 'About vibes',
  tagline: 'Music videos for whatever Spotify is playing.',
  youtube:
    'The videos are YouTube’s, played in YouTube’s own player. By using vibes you agree to ' +
    'YouTube’s Terms of Service.',
  credits:
    'Song facts come from TheAudioDB, MusicBrainz and Wikidata, lyrics from LRCLIB, and covers from Spotify.',
  notAffiliated: 'Not affiliated with, endorsed by or sponsored by Spotify or YouTube.',
  license: 'MIT License © 2026 Melih Erduran',
} as const;

/** What the user agreed to in the setup, and Google's pages that YouTube asks to link to. */
export const POLICY_LINKS: readonly AboutLink[] = [
  { label: 'Privacy policy and terms of use', topic: 'privacy-policy' },
  { label: 'YouTube Terms of Service', topic: 'youtube-terms' },
  { label: 'Google Privacy Policy', topic: 'google-privacy' },
];

export const CREDIT_LINKS: readonly AboutLink[] = [
  { label: 'TheAudioDB', topic: 'theaudiodb' },
  { label: 'MusicBrainz', topic: 'musicbrainz' },
  { label: 'Wikidata', topic: 'wikidata' },
  { label: 'LRCLIB', topic: 'lrclib' },
];

export const PROJECT_LINKS: readonly AboutLink[] = [
  { label: 'Source code', topic: 'source-code' },
  { label: 'License', topic: 'license' },
];

/** "Version 0.1.0", and what kind of build it is when it is not the packaged app. */
export function versionLine({ version, packaged }: Pick<AppInfo, 'version' | 'packaged'>): string {
  return packaged ? `Version ${version}` : `Version ${version}, development build`;
}
