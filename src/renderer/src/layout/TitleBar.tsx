/**
 * The row at the top of the normal window, which has no title bar of its own (src/main/window.ts):
 * macOS's three buttons are at its left end, vibes's other windows at its right, and the window is
 * dragged by the rest.
 */
import { IconButton } from '../icons/IconButton';

export function TitleBar() {
  return (
    <div className="title-bar">
      <IconButton
        icon="library"
        word="Library…"
        onClick={() => {
          window.vibes.openLibrary();
        }}
      />
      <IconButton
        icon="settings"
        word="Settings…"
        onClick={() => {
          window.vibes.openSettings();
        }}
      />
    </div>
  );
}
