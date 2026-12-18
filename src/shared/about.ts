/**
 * Who made vibes and on what terms: the About window's address, and the version of the terms of
 * use and privacy policy (PRIVACY.md) that the first-run setup asks the user to accept (D-068).
 */

/** The part of the page's address, after the `#`, that makes it the About window's. */
export const ABOUT_HASH = 'about';

/**
 * The version of PRIVACY.md the user is asked to accept. Raise it, with the file's own version,
 * whenever vibes starts to read, keep or send anything the policy does not describe: everyone is
 * then asked to accept it again before vibes goes on (YouTube's Developer Policies, III.E.3.c).
 */
export const TERMS_VERSION = 1;
