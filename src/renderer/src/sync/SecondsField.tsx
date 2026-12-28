import { useId, useState, type ReactNode } from 'react';
import { secondsEntry } from './sync-actions';
import { SYNC_TEXT, formatOffset } from './sync-text';

interface SecondsFieldProps {
  label: string;
  title: string;
  /** In place of the title when what was typed is refused. */
  invalidTitle: string;
  /** The value in force; null where there is none. */
  seconds: number | null;
  /** What may be set. */
  isAllowed: (seconds: number) => boolean;
  disabled?: boolean;
  /**
   * Buttons that change the value, at both sides of the field in the order of a number line. The
   * three are one control, called `name`.
   */
  stepper?: { name: string; before: ReactNode; after: ReactNode };
  onSet: (seconds: number) => void;
}

/**
 * Signed seconds: the value in force, and a place to type another. Carried out
 * on Return or on leaving the field; something that is not allowed is refused and marked, and
 * Escape puts back the one in force. While nothing is being typed the field follows the value, so
 * the buttons beside it show in it.
 */
export function SecondsField({
  label,
  title,
  invalidTitle,
  seconds,
  isAllowed,
  disabled = false,
  stepper,
  onSet,
}: SecondsFieldProps) {
  const id = useId();
  /** What is being typed; null while the field only shows the value. */
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const shownTitle = invalid ? invalidTitle : title;

  const commit = (): void => {
    if (draft === null) return;
    const entry = secondsEntry(draft, seconds, isAllowed);
    if (entry.kind === 'invalid') {
      setInvalid(true);
      return;
    }
    setDraft(null);
    if (entry.kind === 'set') onSet(entry.seconds);
  };

  const name = (
    <label className="controls-label" htmlFor={id} title={shownTitle}>
      {label}
    </label>
  );
  const field = (
    <input
      id={id}
      type="text"
      className="controls-seconds"
      inputMode="decimal"
      autoComplete="off"
      placeholder={SYNC_TEXT.offset.none}
      value={draft ?? (seconds === null ? '' : formatOffset(seconds))}
      disabled={disabled}
      aria-invalid={invalid}
      title={shownTitle}
      onFocus={(event) => {
        event.target.select();
      }}
      onChange={(event) => {
        setDraft(event.target.value);
        setInvalid(false);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
        if (event.key !== 'Escape') return;
        setDraft(null);
        setInvalid(false);
      }}
    />
  );
  if (stepper === undefined) {
    return (
      <>
        {name}
        {field}
      </>
    );
  }
  return (
    <div className="stepper-pair">
      {name}
      <div className="stepper" role="group" aria-label={stepper.name}>
        {stepper.before}
        {field}
        {stepper.after}
      </div>
    </div>
  );
}
