/** The pages outside vibes that the UI can ask for by name (`HELP_TOPICS`), and nothing else. */
import type { HelpTopic } from '@shared/ipc';

export const HELP_URLS: Readonly<Record<HelpTopic, string>> = {
  /** System Settings > Privacy & Security > Automation. */
  'automation-settings':
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
  /** Where a YouTube Data API key is made. */
  'youtube-key': 'https://developers.google.com/youtube/v3/getting-started',
};
