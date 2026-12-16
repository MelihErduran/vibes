// electron-builder's signing step for `npm run package` (`mac.sign` in electron-builder.yml): signs
// with this Mac's own certificate when it has one (scripts/signing-identity.mjs), ad hoc when not.
//
// It has to be a step of its own because electron-builder only looks for certificates macOS
// trusts, and a self-signed one is not. Everything else about the signature (hardened runtime,
// entitlements) is as electron-builder worked it out.

import { signAsync } from '@electron/osx-sign';
import { SIGNING_IDENTITY, signingIdentityHash } from './signing-identity.mjs';

export default async function sign(options) {
  const hash = signingIdentityHash();
  if (hash === null) {
    console.log(
      '  • signing ad hoc: macOS will ask for its permissions again after this build. ' +
        '`npm run signing:create` makes a certificate that ends that.',
    );
    return signAsync({ ...options, identity: '-' });
  }
  console.log(`  • signing with "${SIGNING_IDENTITY}"`);
  const { optionsForFile } = options;
  return signAsync({
    ...options,
    identity: hash,
    identityValidation: false,
    // No timestamp from Apple's server: it is for builds that are shared, and needs the network.
    optionsForFile: (file) => ({ ...optionsForFile?.(file), timestamp: 'none' }),
  });
}
