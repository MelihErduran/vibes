#!/usr/bin/env node
// Makes the certificate `npm run package` signs vibes with on this Mac: `npm run signing:create`,
// once per Mac (docs/DECISIONS.md, D-055).
//
// macOS ties two things to an app's signature: the permission to control Spotify, and access to
// the key that encrypts the stored YouTube key. An ad-hoc signature changes with every build, so
// macOS would ask for both again each time. A certificate of one's own stays the same.
//
// It is self-signed and free, and lives in the login keychain. It is not marked as trusted, so it
// proves nothing to anyone: a build signed with it is for this Mac only. Sharing builds needs an
// Apple Developer ID. The private key is made in a temporary directory that is deleted, is marked
// as not exportable, and may be used by `codesign` only; the first time it is, macOS asks for
// the login password ("Always Allow" ends the questions).
//
// To undo it: delete "vibes local signing" in Keychain Access, in the login keychain.

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SIGNING_IDENTITY = 'vibes local signing';

/** The SHA-1 of the certificate, which `codesign` takes as an identity; null if there is none. */
export function signingIdentityHash() {
  // Without -v: a certificate that is not trusted is left out of the valid ones, and works.
  const found = execFileSync('/usr/bin/security', ['find-identity', '-p', 'codesigning'], {
    encoding: 'utf8',
  });
  const line = found.split('\n').find((l) => l.includes(`"${SIGNING_IDENTITY}"`));
  return line?.match(/\b[0-9A-F]{40}\b/)?.[0] ?? null;
}

function create() {
  const existing = signingIdentityHash();
  if (existing !== null) {
    console.log(`"${SIGNING_IDENTITY}" is already in the keychain (${existing}).`);
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'vibes-signing-'));
  try {
    const file = (name) => join(dir, name);
    // The system's own OpenSSL: the keychain cannot read what newer ones export by default.
    const openssl = (...args) => execFileSync('/usr/bin/openssl', args, { stdio: 'pipe' });
    writeFileSync(
      file('request.cnf'),
      [
        '[req]',
        'distinguished_name = name',
        'x509_extensions = extensions',
        'prompt = no',
        '[name]',
        `CN = ${SIGNING_IDENTITY}`,
        '[extensions]',
        'basicConstraints = critical, CA:false',
        'keyUsage = critical, digitalSignature',
        'extendedKeyUsage = critical, codeSigning',
      ].join('\n'),
    );
    const password = randomBytes(18).toString('hex');
    writeFileSync(file('password'), password, { mode: 0o600 });
    openssl(
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-sha256'],
      ...['-config', file('request.cnf'), '-keyout', file('key.pem'), '-out', file('cert.pem')],
    );
    openssl(
      ...['pkcs12', '-export', '-inkey', file('key.pem'), '-in', file('cert.pem')],
      ...['-name', SIGNING_IDENTITY, '-passout', `file:${file('password')}`],
      ...['-out', file('identity.p12')],
    );
    execFileSync('/usr/bin/security', [
      ...['import', file('identity.p12'), '-f', 'pkcs12', '-P', password, '-x'],
      ...['-k', join(homedir(), 'Library/Keychains/login.keychain-db'), '-T', '/usr/bin/codesign'],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const hash = signingIdentityHash();
  if (hash === null) throw new Error('The certificate was imported but cannot be found.');
  console.log(`Made "${SIGNING_IDENTITY}" (${hash}) in the login keychain.`);
  console.log('`npm run package` signs with it from now on.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) create();
