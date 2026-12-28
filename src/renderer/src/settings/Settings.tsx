/**
 * The settings window (src/main/settings-window.ts). Every setting is owned by the main process
 * and takes effect at once; there is nothing to save.
 */
import type { AppSettings } from '@shared/app-settings';
import { useView } from '../layout/useView';
import { useMatch } from '../match/useMatch';
import { describeApiKeyStatus, describeSearchesLeft } from '../match/match-text';
import { useShowing } from '../showing/useShowing';
import { SYNC_TEXT } from '../sync/sync-text';
import { useSyncSettings } from '../sync/useSyncSettings';
import { useBridgeState } from '../useBridgeState';
import { ApiKeyForm } from './ApiKeyForm';
import { HotkeyField } from './HotkeyField';
import { KeyGuide } from './KeyGuide';
import { LatencyForm } from './LatencyForm';
import { HOTKEY_LABELS, HOTKEY_ORDER, KEY_GUIDE_TEXT, OPEN_AT_LOGIN_IN_DEV } from './settings-text';

const get = (): Promise<AppSettings | null> => window.vibes.getAppSettings();
const onChange = (listener: (settings: AppSettings) => void): (() => void) =>
  window.vibes.onAppSettings(listener);

export function Settings() {
  const settings = useBridgeState<AppSettings | null>(null, get, onChange);
  const { apiKey, apiKeyRefusal, quota } = useMatch();
  const sync = useSyncSettings();
  const view = useView();
  const showing = useShowing(null, null);
  if (settings === null) return null;
  const { openAtLogin, hotkeys, youtubeControls, debugPanel } = settings;

  return (
    <main className="settings">
      <section>
        <h2>General</h2>
        <label className="field-row">
          <input
            type="checkbox"
            checked={openAtLogin === true}
            disabled={openAtLogin === null}
            onChange={(event) => {
              window.vibes.setOpenAtLogin(event.target.checked);
            }}
          />
          Open vibes at login
          <span className="field-note">
            {openAtLogin === null ? OPEN_AT_LOGIN_IN_DEV : 'It waits in the menu bar'}
          </span>
        </label>
        <label className="field-row">
          <input
            type="checkbox"
            checked={view.stripStays}
            onChange={(event) => {
              window.vibes.setStripStays(event.target.checked);
            }}
          />
          Always name the song in full screen
        </label>
        <p className="field-help">
          Otherwise its name shows for a moment when the song changes or the mouse moves, and the
          video has the whole height.
        </p>
        <label className="field-row">
          <input
            type="checkbox"
            checked={view.fullVideo === 'fill'}
            onChange={(event) => {
              window.vibes.setFullVideo(event.target.checked ? 'fill' : 'fit');
            }}
          />
          Fill the display with the video in full screen
        </label>
        <p className="field-help">
          For a display that is taller than the video, such as a MacBook’s: the left and right edges
          of the picture are cut off. Not beside lyrics, or while YouTube’s own controls are on.
        </p>
        <label className="field-row">
          <input
            type="checkbox"
            checked={debugPanel}
            onChange={(event) => {
              window.vibes.setDebugPanel(event.target.checked);
            }}
          />
          Show the debug panel
          <span className="field-note">The clock, the sync and the match in numbers</span>
        </label>
      </section>
      <section>
        <h2>Every song</h2>
        <label className="field-row">
          <input
            type="checkbox"
            checked={showing.coverAlways}
            onChange={(event) => {
              window.vibes.setCoverAlways(event.target.checked);
            }}
          />
          Show the cover instead of the video
        </label>
        <label className="field-row">
          <input
            type="checkbox"
            checked={view.lyricsBeside}
            onChange={(event) => {
              window.vibes.setLyricsBeside(event.target.checked);
            }}
          />
          Make the video smaller for lyrics where it has to be
        </label>
        <p className="field-help">
          What you choose for a song with “Cover” or “Lyrics” is kept for that song and comes first.
          No video is looked up for a song that shows its cover.
        </p>
      </section>
      <section>
        <h2>YouTube’s player</h2>
        <label className="field-row">
          <input
            type="checkbox"
            checked={youtubeControls}
            onChange={(event) => {
              window.vibes.setYouTubeControls(event.target.checked);
            }}
          />
          Show its own controls over the video
        </label>
        <p className="field-help">
          For captions (CC) and quality (the gear). YouTube remembers what you choose, also after
          this is off again. They show when the mouse moves over the video and when one starts. The
          video stays silent and goes on following Spotify, whatever is pressed there.
        </p>
      </section>
      <section>
        <h2>
          YouTube API key
          <span className="field-status" data-status={apiKey}>
            {describeApiKeyStatus(apiKey)}
          </span>
        </h2>
        <ApiKeyForm status={apiKey} refusal={apiKeyRefusal} />
        <p className="field-help">
          Stored encrypted on this Mac.
          {apiKey === 'missing'
            ? ' Without a key, vibes finds a video only where MusicBrainz or TheAudioDB link one.'
            : ` ${describeSearchesLeft(quota) ?? ''}`}
        </p>
        <details className="key-guide-fold" open={apiKey === 'missing'}>
          <summary>{KEY_GUIDE_TEXT.summary}</summary>
          <KeyGuide />
        </details>
      </section>
      <section>
        <h2>Sound</h2>
        <LatencyForm seconds={sync.settings.outputLatencySeconds} />
        <p className="field-help">{SYNC_TEXT.latency.title}</p>
      </section>
      <section>
        <h2>Shortcuts</h2>
        <dl className="hotkeys">
          {HOTKEY_ORDER.map((command) => (
            <div key={command}>
              <dt>{HOTKEY_LABELS[command]}</dt>
              <dd>
                <HotkeyField command={command} hotkey={hotkeys[command]} />
              </dd>
            </div>
          ))}
        </dl>
        <p className="field-help">
          They work in every app. Click one and press the new keys; Delete removes it.{' '}
          <button
            type="button"
            className="link"
            onClick={() => {
              window.vibes.resetHotkeys();
            }}
          >
            Use the defaults
          </button>
        </p>
      </section>
      <section className="settings-footer">
        <button
          type="button"
          className="link"
          onClick={() => {
            window.vibes.openAbout();
          }}
        >
          About vibes
        </button>
        <button
          type="button"
          className="link"
          onClick={() => {
            window.vibes.openHelp('privacy-policy');
          }}
        >
          Privacy policy and terms of use
        </button>
      </section>
    </main>
  );
}
