/**
 * The first-run setup, in the main window in place of the app (Root.tsx): what vibes does and
 * the terms it is used on, then the permission to read Spotify, then the YouTube key. Where it
 * stands is the main process's (src/main/setup.ts), which asks Spotify nothing before the first
 * Continue, and does nothing at all before the terms are accepted.
 */
import { useEffect, useState } from 'react';
import type { SetupStep } from '@shared/app-settings';
import { Logo } from '../icons/Logo';
import { describeApiKeyStatus } from '../match/match-text';
import { useMatch } from '../match/useMatch';
import { useNowPlaying } from '../now-playing/useNowPlaying';
import { ApiKeyForm } from '../settings/ApiKeyForm';
import { KeyGuide } from '../settings/KeyGuide';
import { describeSpotifyStep, SETUP_TEXT } from './setup-text';

export function Setup({ step }: { step: Exclude<SetupStep, 'done'> }) {
  const { playback } = useNowPlaying();
  const { apiKey, apiKeyRefusal } = useMatch();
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
  /** The terms, and the demo before Spotify is asked anything (D-070). */
  const demo = (
    <button
      type="button"
      className="text-button"
      onClick={() => {
        window.vibes.startDemo(step);
      }}
    >
      {SETUP_TEXT.agreeAndDemo}
    </button>
  );
  const finish = (label: string) => (
    <button
      type="button"
      className="text-button text-button-main"
      onClick={() => {
        window.vibes.finishSetupStep(step);
      }}
    >
      {label}
    </button>
  );

  return (
    <main className="setup scroller">
      <div className="setup-step panel" key={step}>
        {step === 'welcome' && (
          <>
            <h1>
              <Logo />
            </h1>
            <p>{SETUP_TEXT.welcome}</p>
            <p>{SETUP_TEXT.spotify}</p>
            <p>{SETUP_TEXT.terms}</p>
            <TermsLinks />
            <div className="setup-buttons">
              {finish(SETUP_TEXT.agree)}
              {demo}
            </div>
            <p className="field-help">{SETUP_TEXT.demo}</p>
          </>
        )}
        {step === 'terms' && (
          <>
            <h1>
              <Logo />
            </h1>
            <p>{SETUP_TEXT.termsChanged}</p>
            <p>{SETUP_TEXT.terms}</p>
            <TermsLinks />
            <div className="setup-buttons">
              {finish(SETUP_TEXT.agree)}
              {demo}
            </div>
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
                  className="text-button"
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
            <p>{SETUP_TEXT.withoutKey}</p>
            <p>{SETUP_TEXT.key}</p>
            <div className="setup-key">
              <KeyGuide />
              <ApiKeyForm status={apiKey} refusal={apiKeyRefusal} />
              <p className="field-help">Key: {describeApiKeyStatus(apiKey)}.</p>
            </div>
            <div className="setup-buttons">
              {finish(apiKey === 'missing' ? SETUP_TEXT.later : 'Done')}
            </div>
          </>
        )}
      </div>
    </main>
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
