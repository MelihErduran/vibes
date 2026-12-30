import { useEffect, useState } from 'react';
import { acceleratorFor, type Hotkey, type HotkeyCommand } from '@shared/hotkeys';
import {
  HOTKEY_LABELS,
  hotkeyButton,
  hotkeyNote,
  NOT_A_SHORTCUT,
  RECORDING,
} from './settings-text';

interface HotkeyFieldProps {
  command: HotkeyCommand;
  hotkey: Hotkey;
}

/**
 * One shortcut: click it, then press the keys. Escape or clicking elsewhere leaves it as it was,
 * and Delete takes it away. While it listens the global hotkeys are off, or pressing one of them
 * would act instead of being recorded.
 */
export function HotkeyField({ command, hotkey }: HotkeyFieldProps) {
  const [recording, setRecording] = useState(false);
  const [refused, setRefused] = useState(false);

  useEffect(() => {
    if (!recording) return;
    window.vibes.recordHotkey(true);
    return () => {
      window.vibes.recordHotkey(false);
    };
  }, [recording]);

  const label = HOTKEY_LABELS[command];
  const note = recording && refused ? NOT_A_SHORTCUT : hotkeyNote(hotkey);

  return (
    <div className="field-row">
      <button
        type="button"
        className="text-button hotkey"
        data-recording={recording}
        aria-label={`Shortcut for ${label}`}
        onClick={(event) => {
          // A button clicked with the mouse does not always get the keyboard on macOS.
          event.currentTarget.focus();
          setRefused(false);
          setRecording(true);
        }}
        onBlur={() => {
          setRecording(false);
        }}
        onKeyDown={(event) => {
          if (!recording) return;
          event.preventDefault();
          event.stopPropagation();
          const plain = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
          if (plain && event.code === 'Escape') {
            setRecording(false);
            return;
          }
          if (plain && (event.code === 'Backspace' || event.code === 'Delete')) {
            window.vibes.setHotkey(command, null);
            setRecording(false);
            return;
          }
          const pressed = acceleratorFor(event);
          if (pressed === null) return;
          if (pressed.accelerator === null) {
            setRefused(true);
            return;
          }
          window.vibes.setHotkey(command, pressed.accelerator);
          setRecording(false);
        }}
      >
        {recording ? RECORDING : hotkeyButton(hotkey)}
      </button>
      {note !== null && (
        <span className="field-note" data-bad="true" role="status">
          {note}
        </span>
      )}
    </div>
  );
}
