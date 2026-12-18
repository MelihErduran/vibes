/**
 * The user's say in which video goes with the song, in one row of its own under the
 * now-playing strip, never on top of the player: where the video is from, "Wrong video",
 * "Unpin", "Try again" and a field to paste a YouTube link to pin. "Library…" and "Settings…"
 * are at its end.
 *
 * These act on vibes's choice of video only. vibes sends Spotify nothing (D-020), so nothing
 * here touches playback. What to show and what each action sends is decided in
 * match-actions.ts; the words are in match-text.ts. Results come back as a new match snapshot,
 * except the answer to pinning, which is shown next to its field.
 */
import { useState } from 'react';
import type { MatchSnapshot } from '@shared/match';
import { videoIdFromInput } from '../player/video-link';
import { matchActions } from './match-actions';
import { describePinRefusal, VIDEO_SOURCE } from './match-text';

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
      {snapshot.match.status === 'matched' && (
        <span className="controls-source">{VIDEO_SOURCE}</span>
      )}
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
      <button
        type="button"
        className="controls-end"
        onClick={() => {
          window.vibes.openLibrary();
        }}
      >
        Library…
      </button>
      <button
        type="button"
        onClick={() => {
          window.vibes.openSettings();
        }}
      >
        Settings…
      </button>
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
