import { useState } from 'react';
import type { ApiKeyRefusal, ApiKeyStatus } from '@shared/match';
import { checkApiKeyInput } from '../match/match-actions';
import { describeApiKeyAnswer, describeApiKeyRefusal, describeKeyCheck } from '../match/match-text';
import { KEY_GUIDE_TEXT } from './settings-text';

/** A line under the field: an answer, or a problem (shown in the error colour). */
interface Note {
  text: string;
  bad: boolean;
}

interface ApiKeyFormProps {
  status: ApiKeyStatus;
  /** Why YouTube refused the key, when it did. */
  refusal: ApiKeyRefusal | null;
}

/**
 * The YouTube API key: a field to set it, a way to clear it, and, for a key YouTube refused,
 * why and a way to check it again once that is fixed (D-069); its status is shown by whoever
 * shows this. The key never enters the page's state: the field is not a controlled input, its
 * value is read once on Return, the field is emptied at once, and the key goes to the main
 * process, which keeps it encrypted, checks it with YouTube and never sends it back.
 */
export function ApiKeyForm({ status, refusal }: ApiKeyFormProps) {
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  // An answer belongs to the status it was given under: when the status changes (YouTube
  // refused the key just saved, say), the status says it and the old answer goes.
  const [noteStatus, setNoteStatus] = useState(status);
  if (noteStatus !== status) {
    setNoteStatus(status);
    setNote(null);
  }

  const checkAgain = (): void => {
    if (busy) return;
    setBusy(true);
    setNote({ text: KEY_GUIDE_TEXT.checking, bad: false });
    window.vibes.checkApiKey().then(
      (check) => {
        setBusy(false);
        setNote({ text: describeKeyCheck(check), bad: check !== 'works' });
      },
      () => {
        setBusy(false);
        setNote({ text: describeKeyCheck('failed'), bad: true });
      },
    );
  };

  return (
    <>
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
          setNote({ text: KEY_GUIDE_TEXT.checking, bad: false });
          window.vibes.setApiKey(key).then(
            (result) => {
              setBusy(false);
              setNote({
                text: describeApiKeyAnswer(result),
                bad: !result.ok || result.check === 'refused',
              });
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
          className="field field-wide"
          onChange={() => {
            setNote(null);
          }}
          readOnly={busy}
          aria-label="YouTube API key"
          placeholder={status === 'missing' ? 'Paste a key and press Return' : 'Paste a new key'}
          spellCheck={false}
          autoComplete="off"
        />
        {status === 'rejected' && (
          <button type="button" className="text-button" disabled={busy} onClick={checkAgain}>
            {KEY_GUIDE_TEXT.checkAgain}
          </button>
        )}
        {status !== 'missing' && (
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => {
              window.vibes.clearApiKey();
              setNote(null);
            }}
          >
            Clear
          </button>
        )}
      </form>
      {note && (
        <p className="field-help" data-bad={note.bad} role="status">
          {note.text}
        </p>
      )}
      {refusal !== null && (
        <p className="field-help" data-bad="true">
          {describeApiKeyRefusal(refusal)}
        </p>
      )}
    </>
  );
}
