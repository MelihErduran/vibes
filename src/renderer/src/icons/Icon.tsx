/**
 * The main window's icons: line drawings on one grid of 18 px, in one line weight and in the
 * colour of the text around them (styles.css, `.icon`).
 */
import type { ReactNode } from 'react';

export type IconName =
  | 'adjust'
  | 'cover'
  | 'lyrics'
  | 'mini'
  | 'full'
  | 'exit'
  | 'down'
  | 'on-top'
  | 'back'
  | 'library'
  | 'settings';

const ICONS: Readonly<Record<IconName, ReactNode>> = {
  adjust: (
    <>
      <path d="M2.5 5.5h6M13.5 5.5h2M2.5 12.5h2M9.5 12.5h6" />
      <circle cx="11" cy="5.5" r="2.25" />
      <circle cx="7" cy="12.5" r="2.25" />
    </>
  ),
  cover: (
    <>
      <rect x="1.75" y="3.5" width="11" height="11" rx="2" />
      <path d="M12.75 4.7a4.7 4.7 0 0 1 0 8.6" />
      <path d="M4.4 11.6l2.1-2.5 1.5 1.6 1.1-1.1 1.6 2" />
    </>
  ),
  lyrics: (
    <>
      <path d="M4.75 2.75h8.5a2.25 2.25 0 0 1 2.25 2.25v5.5a2.25 2.25 0 0 1-2.25 2.25H9.2L6 15.5v-2.75H4.75A2.25 2.25 0 0 1 2.5 10.5V5a2.25 2.25 0 0 1 2.25-2.25z" />
      <path d="M5.9 6.4h6.2M5.9 9.2h3.7" />
    </>
  ),
  mini: (
    <>
      <path d="M8 14.25H4.5a2 2 0 0 1-2-2v-6.5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2V8" />
      <rect className="icon-solid" x="9.75" y="9.75" width="6.5" height="4.9" rx="1.2" />
    </>
  ),
  full: <path d="M10.75 2.75h4.5v4.5M15 3l-4.5 4.5M7.25 15.25h-4.5v-4.5M3 15l4.5-4.5" />,
  exit: <path d="M15.25 7.25h-4.5v-4.5M11 7l4.5-4.5M2.75 10.75h4.5v4.5M7 11l-4.5 4.5" />,
  down: <path d="M4 7l5 5 5-5" />,
  'on-top': <path d="M6.25 2.75h5.5M7 2.75v4.5l-2.25 2.5v1.25h8.5V9.75L11 7.25v-4.5M9 11v4.5" />,
  back: (
    <>
      <rect x="2.5" y="3.75" width="13" height="10.5" rx="2" />
      <path d="M2.75 7.25h12.5" />
      <path d="M4.9 5.5h.01M6.9 5.5h.01" />
    </>
  ),
  library: (
    <>
      <path d="M2.75 4.5h8M2.75 8.25h5.5M2.75 12h4" />
      <circle cx="10.25" cy="13.25" r="1.9" />
      <path d="M12.15 13.25V6.75l3.35-1v2.5l-3.35 1" />
    </>
  ),
  settings: (
    <>
      <circle cx="9" cy="9" r="2.3" />
      <path d="M7.7 2.5h2.6l.45 1.85 1.3.75 1.85-.55 1.3 2.25L13.8 8.15v1.7l1.4 1.35-1.3 2.25-1.85-.55-1.3.75-.45 1.85H7.7l-.45-1.85-1.3-.75-1.85.55-1.3-2.25L4.2 9.85v-1.7L2.8 6.8l1.3-2.25 1.85.55 1.3-.75z" />
    </>
  ),
};

/** Says nothing to assistive technology: the button around it has the word. */
export function Icon({ name }: { name: IconName }) {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}
