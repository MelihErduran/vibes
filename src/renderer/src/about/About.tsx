/**
 * The About window (src/main/about-window.ts): the version, where what vibes shows comes from,
 * the credits, and the policies, each a link the main process opens by name. Every word is in
 * about-text.ts.
 */
import { useEffect, useState } from 'react';
import type { AppInfo } from '@shared/ipc';
import { Logo } from '../icons/Logo';
import {
  ABOUT_TEXT,
  CREDIT_LINKS,
  POLICY_LINKS,
  PROJECT_LINKS,
  versionLine,
  type AboutLink,
} from './about-text';

export function About() {
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    let active = true;
    void window.vibes.getAppInfo().then((value) => {
      if (active) setInfo(value);
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="settings about scroller">
      <section className="about-head">
        <h1>
          <Logo />
        </h1>
        <p>{ABOUT_TEXT.tagline}</p>
        <p className="field-note">{info === null ? '\u00a0' : versionLine(info)}</p>
      </section>
      <section className="panel">
        <h2>YouTube</h2>
        <p>{ABOUT_TEXT.youtube}</p>
        <Links links={POLICY_LINKS} />
      </section>
      <section className="panel">
        <h2>Credits</h2>
        <p>{ABOUT_TEXT.credits}</p>
        <Links links={CREDIT_LINKS} />
      </section>
      <section className="panel">
        <p>{ABOUT_TEXT.notAffiliated}</p>
        <p>{ABOUT_TEXT.license}</p>
        <Links links={PROJECT_LINKS} />
      </section>
    </main>
  );
}

function Links({ links }: { links: readonly AboutLink[] }) {
  return (
    <ul className="about-links">
      {links.map(({ label, topic }) => (
        <li key={topic}>
          <button
            type="button"
            className="link"
            onClick={() => {
              window.vibes.openHelp(topic);
            }}
          >
            {label}
          </button>
        </li>
      ))}
    </ul>
  );
}
