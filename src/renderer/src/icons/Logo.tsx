/**
 * The logo, the rounded V and the name (D-076), in the colour of the text around it. The drawing is
 * that of `build/icons/vibes-logo-white.svg`, which `Logo.test.ts` holds it to.
 */
import { APP_NAME } from '@shared/app-identity';
import { LETTERS, MARK } from './logo-paths';

export function Logo() {
  return (
    <svg className="logo" viewBox="0 -150 661 153" role="img" aria-label={APP_NAME}>
      <path transform="translate(-6.4 -153.6) scale(1.6)" d={MARK} />
      <g transform="translate(181 0)">
        {LETTERS.map((path) => (
          <path key={path} d={path} />
        ))}
      </g>
    </svg>
  );
}
