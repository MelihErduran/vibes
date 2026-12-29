import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export interface IconButtonProps {
  icon: IconName;
  /** What the button is called: its name for assistive technology, and first in the tooltip. */
  word: string;
  /** What it does, on the tooltip's second line, where the word does not say it all. */
  sentence?: string;
  /** It stays down while what it stands for shows. */
  pressed?: boolean;
  /** It opens something in place, which is open now or not. */
  expanded?: boolean;
  disabled?: boolean;
  className?: string;
  onClick: () => void;
  /** Over the icon: a mark. */
  children?: ReactNode;
}

/** A button with an icon in place of its word, which shows when the mouse rests on it. */
export function IconButton({
  icon,
  word,
  sentence,
  pressed,
  expanded,
  disabled,
  className,
  onClick,
  children,
}: IconButtonProps) {
  return (
    <button
      type="button"
      className={className === undefined ? 'icon' : `icon ${className}`}
      aria-label={word}
      aria-pressed={pressed}
      aria-expanded={expanded}
      disabled={disabled}
      title={sentence === undefined ? word : `${word}\n${sentence}`}
      onClick={onClick}
    >
      <Icon name={icon} />
      {children}
    </button>
  );
}
