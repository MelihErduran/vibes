/**
 * The first-run setup, in the main window in place of the app (Root.tsx): what vibes does and
 * the terms it is used on, then the permission to read Spotify, then the YouTube key. Where it
 * stands is the main process's (src/main/setup.ts), which asks Spotify nothing before the first
 * Continue, and does nothing at all before the terms are accepted.
 */
import { useEffect, useState } from 'react';
import type { SetupStep } from '@shared/app-settings';
import { describeApiKeyStatus } from '../match/match-text';
import { useMatch } from '../match/useMatch';
import { useNowPlaying } from '../now-playing/useNowPlaying';
import { ApiKeyForm } from '../settings/ApiKeyForm';
import { describeSpotifyStep, SETUP_TEXT } from './setup-text';

export function Setup({ step }: { step: Exclude<SetupStep, 'done'> }) {
  const { playback } = useNowPlaying();
  const { apiKey } = useMatch();
  const [devBuild, setDevBuild] = useState(false);

  useEffect(() => {
    let active = true;
    void window.vibes.getAppInfo().then((info) => {
      if (active) setDevBuild(!info.packaged);
    });
    return () => {
      active = false;
    };
  }, []);

  const spotify = describeSpotifyStep(playback, devBuild);
  const finish = (label: string) => (
    <button
      type="button"
      className="setup-continue"
      onClick={() => {
        window.vibes.finishSetupStep(step);
      }}
    >
      {label}
    </button>
  );

  return (
    <div className="setup">
      <div className="title-bar" />
      <main className="setup-step" key={step}>
        {step === 'welcome' && (
          <>
            <h1>vibes</h1>
            <p>{SETUP_TEXT.welcome}</p>
            <p>{SETUP_TEXT.spotify}</p>
            <p>{SETUP_TEXT.terms}</p>
            <TermsLinks />
            {finish(SETUP_TEXT.agree)}
          </>
        )}
        {step === 'terms' && (
          <>
            <h1>vibes</h1>
            <p>{SETUP_TEXT.termsChanged}</p>
            <p>{SETUP_TEXT.terms}</p>
            <TermsLinks />
            {finish(SETUP_TEXT.agree)}
          </>
        )}
        {step === 'spotify' && (
          <>
            <h1>Spotify</h1>
            <div
              className="setup-status"
              data-state={spotify.connected ? 'good' : spotify.refused ? 'bad' : 'waiting'}
              role="status"
            >
              <p>{spotify.status}</p>
              <p>{spotify.detail}</p>
            </div>
            <div className="setup-buttons">
              {spotify.refused && (
                <button
                  type="button"
                  onClick={() => {
                    window.vibes.openHelp('automation-settings');
                  }}
                >
                  Open System Settings
                </button>
              )}
              {finish(spotify.connected ? 'Continue' : 'Continue anyway')}
            </div>
          </>
        )}
        {step === 'key' && (
          <>
            <h1>YouTube</h1>
            <p>{SETUP_TEXT.key}</p>
            <div className="setup-key">
              <ApiKeyForm status={apiKey} />
              <p className="field-help">
                Key: {describeApiKeyStatus(apiKey)}.{' '}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    window.vibes.openHelp('youtube-key');
                  }}
                >
                  How to get one
                </button>
              </p>
            </div>
            {finish(apiKey === 'missing' ? 'Later' : 'Done')}
          </>
        )}
      </main>
    </div>
  );
}

/** What the user agrees to, each opened in the browser by name (src/main/help.ts). */
function TermsLinks() {
  return (
    <p className="setup-links">
      <button
        type="button"
        className="link"
        onClick={() => {
          window.vibes.openHelp('privacy-policy');
        }}
      >
        {SETUP_TEXT.privacyLink}
      </button>
      <button
        type="button"
        className="link"
        onClick={() => {
          window.vibes.openHelp('youtube-terms');
        }}
      >
        {SETUP_TEXT.youtubeTermsLink}
      </button>
    </p>
  );
}
