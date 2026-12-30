import { useId, useState } from 'react';
import { latencyEntry, latencyText, MAX_LATENCY_MS } from '../sync/sync-actions';
import { SYNC_TEXT } from '../sync/sync-text';

interface LatencyFormProps {
  /** The output latency in force. */
  seconds: number;
}

/**
 * The output latency, in milliseconds, for the whole app. What is typed is carried out on Return
 * or on leaving the field; something that is not a latency vibes takes is refused, marked and
 * not sent, and Escape puts back the value in force. The new latency arrives as new settings.
 */
export function LatencyForm({ seconds }: LatencyFormProps) {
  const id = useId();
  const [draft, setDraft] = useState(() => latencyText(seconds));
  const [invalid, setInvalid] = useState(false);
  // When the latency in force changes (the main process kept a new one), the field shows it.
  const [shown, setShown] = useState(seconds);
  if (shown !== seconds) {
    setShown(seconds);
    setDraft(latencyText(seconds));
    setInvalid(false);
  }

  const commit = (): void => {
    const entry = latencyEntry(draft, seconds);
    if (entry.kind === 'invalid') {
      setInvalid(true);
      return;
    }
    setDraft(String(entry.ms));
    setInvalid(false);
    if (entry.kind === 'set') window.vibes.setOutputLatency(entry.seconds);
  };

  return (
    <form
      className="field-row"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        commit();
      }}
    >
      {invalid && (
        <span className="field-note" data-bad="true" role="status">
          {SYNC_TEXT.latency.invalid}
        </span>
      )}
      <label className="field-label" htmlFor={id} title={SYNC_TEXT.latency.title}>
        {SYNC_TEXT.latency.label}
      </label>
      <input
        id={id}
        type="number"
        className="field field-number"
        min={0}
        max={MAX_LATENCY_MS}
        step={1}
        inputMode="numeric"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setInvalid(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          setDraft(latencyText(seconds));
          setInvalid(false);
        }}
        aria-invalid={invalid}
        title={SYNC_TEXT.latency.title}
        autoComplete="off"
      />
      <span className="field-label">{SYNC_TEXT.latency.unit}</span>
    </form>
  );
}
