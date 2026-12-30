/**
 * The way to a YouTube API key, in three steps, each with a button that opens its page of the
 * Google Cloud console in the browser (D-069). The addresses are the main process's
 * (src/main/help.ts). Shown in the setup's key step, and folded away in Settings.
 */
import { KEY_GUIDE, KEY_GUIDE_TEXT } from './settings-text';

export function KeyGuide() {
  return (
    <div className="key-guide">
      <ol>
        {KEY_GUIDE.map(({ text, button, topic }) => (
          <li key={topic}>
            <span>{text}</span>
            <button
              type="button"
              className="text-button text-button-small"
              onClick={() => {
                window.vibes.openHelp(topic);
              }}
            >
              {button}
            </button>
          </li>
        ))}
      </ol>
      <p className="field-help">
        {KEY_GUIDE_TEXT.free}{' '}
        <button
          type="button"
          className="link"
          onClick={() => {
            window.vibes.openHelp('youtube-key');
          }}
        >
          {KEY_GUIDE_TEXT.more}
        </button>
      </p>
    </div>
  );
}
