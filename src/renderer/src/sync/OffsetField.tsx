import { useId, useState } from 'react';
import { offsetEntry } from './sync-actions';
import { SYNC_TEXT, formatOffset } from './sync-text';

interface OffsetFieldProps {
  /** The offset in force; null for a video that has none, or no video. */
  seconds: number | null;
  disabled: boolean;
  onSet: (seconds: number) => void;
}

/**
 * The offset in force, and a place to type another. Carried out on Return or on leaving the
 * field; something that is not an offset is refused and marked, and Escape puts back the one in
 * force. While nothing is being typed the field follows the offset, so nudges show in it.
 */
export function OffsetField({ seconds, disabled, onSet }: OffsetFieldProps) {
  const id = useId();
  /** What is being typed; null while the field only shows the offset. */
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const title = invalid ? SYNC_TEXT.offset.invalid : SYNC_TEXT.offset.title;

  const commit = (): void => {
    if (draft === null) return;
    const entry = offsetEntry(draft, seconds);
    if (entry.kind === 'invalid') {
      setInvalid(true);
      return;
    }
    setDraft(null);
    if (entry.kind === 'set') onSet(entry.seconds);
  };

  return (
    <>
      <label className="controls-label" htmlFor={id} title={title}>
        {SYNC_TEXT.offset.label}
      </label>
      <input
        id={id}
        type="text"
        className="controls-offset"
        inputMode="decimal"
        autoComplete="off"
        placeholder={SYNC_TEXT.offset.none}
        value={draft ?? (seconds === null ? '' : formatOffset(seconds))}
        disabled={disabled}
        aria-invalid={invalid}
        title={title}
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
    </>
  );
}
