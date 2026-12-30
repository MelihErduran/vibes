import type { CSSProperties } from 'react';
import { THEME_NAMES, type Theme } from '@shared/theme';
import { themeColours } from '../art/theme-colours';
import { THEME_LABELS, THEME_TEXT } from './settings-text';

/**
 * What colours every window (D-079): a tile for each theme, drawn with the theme's own colours,
 * and a field for a colour of one's own. Choosing a colour chooses that theme too.
 *
 * The field is not a controlled input: it says every shade the mouse passes over, and only this
 * page changes the colour, so there is nothing to put back into it.
 */
export function ThemePicker({ theme }: { theme: Theme }) {
  return (
    <>
      <div className="themes" role="radiogroup" aria-label={THEME_TEXT.heading}>
        {THEME_NAMES.map((name) => {
          const colours = themeColours({ name, own: theme.own });
          return (
            <label key={name} className="theme">
              <input
                type="radio"
                name="theme"
                checked={theme.name === name}
                onChange={() => {
                  window.vibes.setTheme({ name, own: theme.own });
                }}
              />
              <span
                className="theme-tile"
                data-theme={name}
                style={
                  colours === null
                    ? undefined
                    : ({
                        '--accent': colours.accent,
                        '--base': colours.base,
                        '--glow': colours.glow,
                      } as CSSProperties)
                }
              />
              {THEME_LABELS[name]}
            </label>
          );
        })}
      </div>
      <label className="field-row">
        <input
          type="color"
          className="field-colour"
          defaultValue={theme.own}
          onChange={(event) => {
            window.vibes.setTheme({ name: 'own', own: event.target.value });
          }}
        />
        {THEME_TEXT.own}
      </label>
      <p className="field-help">{THEME_TEXT.help}</p>
    </>
  );
}
