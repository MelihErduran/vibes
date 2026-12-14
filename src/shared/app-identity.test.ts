import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APP_BUNDLE_ID,
  APP_CONTACT_URL,
  APP_UI_ORIGIN,
  PLAYER_HOST_ORIGIN,
  appReferer,
  appUserAgent,
  originOf,
} from './app-identity';

describe('appReferer', () => {
  it('is https://<bundle id>/ in lowercase', () => {
    expect(appReferer('Com.Example.MyApp')).toBe('https://com.example.myapp/');
    expect(appReferer()).toBe(`https://${APP_BUNDLE_ID}/`);
  });

  it('is a valid URL whose host is exactly the bundle id', () => {
    expect(new URL(appReferer()).host).toBe(APP_BUNDLE_ID);
  });
});

describe('appUserAgent', () => {
  it('is name/version (contact), the form MusicBrainz and Wikimedia ask for', () => {
    expect(appUserAgent('1.2.3')).toBe(`vibes/1.2.3 (${APP_CONTACT_URL})`);
  });

  it('carries a contact that is an https URL and nothing but printable ASCII', () => {
    expect(new URL(APP_CONTACT_URL).protocol).toBe('https:');
    // A header value: no line breaks, nothing outside ASCII.
    expect(appUserAgent('0.0.0')).toMatch(/^[\x20-\x7e]+$/);
  });
});

describe('bundle id', () => {
  it('matches appId in electron-builder.yml', () => {
    const yml = readFileSync(resolve('electron-builder.yml'), 'utf8');
    const appId = /^appId:\s*(\S+)\s*$/m.exec(yml)?.[1];
    expect(appId).toBe(APP_BUNDLE_ID);
  });
});

describe('originOf', () => {
  it('handles the custom scheme, where URL.origin is "null"', () => {
    expect(new URL('vibes://app/index.html').origin).toBe('null');
    expect(originOf('vibes://app/index.html')).toBe('vibes://app');
    expect(originOf('vibes://player/')).toBe('vibes://player');
  });

  it('keeps the port and drops path, query, and fragment', () => {
    expect(originOf('http://localhost:5173/src/main.tsx?x=1#y')).toBe('http://localhost:5173');
    expect(originOf('https://www.youtube.com/embed/abc')).toBe('https://www.youtube.com');
  });

  it('returns null for things without a host', () => {
    expect(originOf('not a url')).toBeNull();
    expect(originOf('file:///Users/someone/index.html')).toBeNull();
    expect(originOf('data:text/html,hi')).toBeNull();
    expect(originOf('about:blank')).toBeNull();
  });

  it('tells the UI and the player host apart', () => {
    expect(originOf(`${APP_UI_ORIGIN}/index.html`)).toBe(APP_UI_ORIGIN);
    expect(originOf(`${PLAYER_HOST_ORIGIN}/host.js`)).toBe(PLAYER_HOST_ORIGIN);
    expect(APP_UI_ORIGIN).not.toBe(PLAYER_HOST_ORIGIN);
  });
});
