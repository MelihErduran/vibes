/**
 * The user's say in which video goes with the song, in one row of its own under the
 * now-playing strip, never on top of the player: "Wrong video", "Unpin", "Try again", a field
 * to paste a YouTube link to pin, and the YouTube API key.
 *
 * These act on vibes's choice of video only. vibes sends Spotify nothing (D-020), so nothing
 * here touches playback. What to show and what each action sends is decided in
 * match-actions.ts; the words are in match-text.ts. Results come back as a new match snapshot,
 * except the answers to pinning and to setting the key, which are shown next to their fields.
 */
import { useState } from 'react';
import type { ApiKeyStatus, MatchSnapshot } from '@shared/match';
import { videoIdFromInput } from '../player/video-link';
import { checkApiKeyInput, matchActions } from './match-actions';
import { describeApiKeyAnswer, describeApiKeyStatus, describePinRefusal } from './match-text';

/** A line next to a field: an answer, or a problem (shown in the error colour). */
interface Note {
  text: string;
  bad: boolean;
}

export interface MatchControlsProps {
  snapshot: MatchSnapshot;
}

export function MatchControls({ snapshot }: MatchControlsProps) {
  const { trackUri, wrongVideo, unpin, retry } = matchActions(snapshot.match);

  return (
    <section className="controls" aria-label="Video for this song">
      {wrongVideo && (
        <button
          type="button"
          onClick={() => {
            window.vibes.wrongVideo(wrongVideo.trackUri, wrongVideo.videoId);
          }}
        >
          Wrong video
        </button>
      )}
      {unpin && (
        <button
          type="button"
          onClick={() => {
            window.vibes.unpinVideo(unpin.trackUri);
          }}
        >
          Unpin
        </button>
      )}
      {retry && (
        <button
          type="button"
          onClick={() => {
            window.vibes.retryMatch(retry.trackUri);
          }}
        >
          Try again
        </button>
      )}
      {/* Keyed by track: a new song starts with an empty field and no old answer. */}
      {trackUri !== null && <PinForm key={trackUri} trackUri={trackUri} />}
      <ApiKeyForm status={snapshot.apiKey} />
    </section>
  );
}

interface PinFormProps {
  trackUri: string;
}

/**
 * Paste a YouTube link (or a video id) and press Return to pin that video to the song. The
 * link is checked here first for an answer without a round trip; only the video id is sent,
 * and the main process checks it again.
 */
function PinForm({ trackUri }: PinFormProps) {
  const [draft, setDraft] = useState('');
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="controls-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const videoId = videoIdFromInput(draft);
        if (videoId === null) {
          setNote({ text: describePinRefusal('not-a-video'), bad: true });
          return;
        }
        setBusy(true);
        setNote({ text: 'Checking…', bad: false });
        // If the song changes meanwhile this form is replaced, and its answer goes nowhere.
        window.vibes.pinVideo(trackUri, videoId).then(
          (result) => {
            setBusy(false);
            if (result.ok) {
              setDraft('');
              setNote(null);
            } else {
              setNote({ text: describePinRefusal(result.reason), bad: true });
            }
          },
          () => {
            setBusy(false);
            setNote({ text: describePinRefusal('failed'), bad: true });
          },
        );
      }}
    >
      <input
        className="controls-pin"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setNote(null);
        }}
        readOnly={busy}
        aria-label="YouTube link to pin to this song"
        aria-invalid={note?.bad === true}
        placeholder="Paste a YouTube link to pin it"
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
      />
      {note && (
        <span className="controls-note" data-bad={note.bad} role="status">
          {note.text}
        </span>
      )}
    </form>
  );
}

interface ApiKeyFormProps {
  status: ApiKeyStatus;
}

/**
 * The YouTube API key: its status, a field to set it, and a way to clear it. The key never
 * enters the page's state: the field is not a controlled input, its value is read once on
 * Return, the field is emptied at once, and the key goes to the main process, which keeps it
 * encrypted and never sends it back.
 */
function ApiKeyForm({ status }: ApiKeyFormProps) {
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  // An answer belongs to the status it was given under: when the status changes (YouTube
  // refused the key just saved, say), the status says it and the old answer goes.
  const [noteStatus, setNoteStatus] = useState(status);
  if (noteStatus !== status) {
    setNoteStatus(status);
    setNote(null);
  }

  return (
    <form
      className="controls-form controls-key"
      onSubmit={(event) => {
        event.preventDefault();
        const field = event.currentTarget.elements.namedItem('key');
        if (!(field instanceof HTMLInputElement) || busy) return;
        const key = field.value;
        field.value = '';
        const problem = checkApiKeyInput(key);
        if (problem !== null) {
          setNote({ text: describeApiKeyAnswer({ ok: false, reason: problem }), bad: true });
          return;
        }
        setBusy(true);
        setNote(null);
        window.vibes.setApiKey(key).then(
          (result) => {
            setBusy(false);
            setNote({ text: describeApiKeyAnswer(result), bad: !result.ok });
          },
          () => {
            setBusy(false);
            setNote({ text: describeApiKeyAnswer({ ok: false, reason: 'failed' }), bad: true });
          },
        );
      }}
    >
      <span className="controls-label">YouTube API key</span>
      <span className="controls-status" data-status={status}>
        {describeApiKeyStatus(status)}
      </span>
      <input
        name="key"
        type="password"
        className="controls-secret"
        onChange={() => {
          setNote(null);
        }}
        readOnly={busy}
        aria-label="YouTube API key"
        placeholder={status === 'missing' ? 'Paste a key' : 'Paste a new key'}
        spellCheck={false}
        autoComplete="off"
      />
      {status !== 'missing' && (
        <button
          type="button"
          onClick={() => {
            window.vibes.clearApiKey();
            setNote(null);
          }}
        >
          Clear
        </button>
      )}
      {note && (
        <span className="controls-note" data-bad={note.bad} role="status">
          {note.text}
        </span>
      )}
    </form>
  );
}
