import { useState } from 'react';
import type { ApiKeyStatus } from '@shared/match';
import { checkApiKeyInput } from '../match/match-actions';
import { describeApiKeyAnswer } from '../match/match-text';

/** A line under the field: an answer, or a problem (shown in the error colour). */
interface Note {
  text: string;
  bad: boolean;
}

interface ApiKeyFormProps {
  status: ApiKeyStatus;
}

/**
 * The YouTube API key: a field to set it, and a way to clear it; its status is shown by whoever
 * shows this. The key never enters the page's state: the field is not a controlled input, its
 * value is read once on Return, the field is emptied at once, and the key goes to the main
 * process, which keeps it encrypted and never sends it back.
 */
export function ApiKeyForm({ status }: ApiKeyFormProps) {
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
      className="field-row"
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
      <input
        name="key"
        type="password"
        className="field-wide"
        onChange={() => {
          setNote(null);
        }}
        readOnly={busy}
        aria-label="YouTube API key"
        placeholder={status === 'missing' ? 'Paste a key and press Return' : 'Paste a new key'}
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
        <span className="field-note" data-bad={note.bad} role="status">
          {note.text}
        </span>
      )}
    </form>
  );
}
