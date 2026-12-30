import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, parseTheme, THEME_NAMES, themeFrom } from './theme';

const NOT_THEMES = [
  undefined,
  null,
  true,
  'blue',
  [],
  {},
  { name: 'blue' },
  { own: '#112233' },
  { name: 'light', own: '#112233' },
  { name: 'Blue', own: '#112233' },
  { name: ['blue'], own: '#112233' },
  { name: 'own', own: 'red' },
  { name: 'own', own: '#123' },
  { name: 'own', own: '#11223344' },
  { name: 'own', own: '#11223g' },
  { name: 'own', own: 'url(#112233)' },
  { name: 'own', own: 0x112233 },
];

describe('a theme on the bridge', () => {
  it('is taken as a whole or not at all', () => {
    for (const name of THEME_NAMES)
      expect(parseTheme({ name, own: '#1a2B3c', extra: 1 })).toEqual({ name, own: '#1a2B3c' });
    for (const bad of NOT_THEMES) expect(parseTheme(bad)).toBeNull();
  });
});

describe('a stored theme', () => {
  it('comes back as it was', () => {
    for (const name of THEME_NAMES)
      expect(themeFrom({ name, own: '#102030' })).toEqual({ name, own: '#102030' });
  });

  it('is the album art where there is none, or one that is not known', () => {
    expect(DEFAULT_THEME.name).toBe('album-art');
    for (const bad of [undefined, null, 'blue', 7, [], {}, { name: 'light' }, { name: 1 }])
      expect(themeFrom(bad)).toEqual(DEFAULT_THEME);
    expect(themeFrom({ name: 'own', own: 'red' })).toEqual(DEFAULT_THEME);
    expect(themeFrom({ name: 'own' })).toEqual(DEFAULT_THEME);
  });

  it('keeps the half that can be read', () => {
    expect(themeFrom({ name: 'light', own: '#102030' })).toEqual({
      name: 'album-art',
      own: '#102030',
    });
    expect(themeFrom({ name: 'rose', own: 'red' })).toEqual({ ...DEFAULT_THEME, name: 'rose' });
  });
});
