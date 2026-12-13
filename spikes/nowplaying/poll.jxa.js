// JXA (JavaScript for Automation). One poll of the Spotify desktop app, printed as one JSON object.
//
//   osascript -l JavaScript spikes/nowplaying/poll.jxa.js            # address Spotify by pid (default)
//   osascript -l JavaScript spikes/nowplaying/poll.jxa.js by-name    # address it by bundle id
//
// It must never launch Spotify. Two ways to guarantee that are compared in the spike:
//   by-pid  : look the process up with NSRunningApplication and send Apple events to that pid.
//             An event addressed to a pid cannot launch anything, even if Spotify quits mid-poll.
//   by-name : Application(bundleId).running() first, then address it by bundle id. Has a tiny
//             window where Spotify could quit between the check and the first Apple event.
//
// `t0`/`t1` are epoch milliseconds taken immediately before and after the position read, so the
// caller knows when `position` was true no matter how long osascript took to start.

ObjC.import('AppKit');

const BUNDLE_ID = 'com.spotify.client';

function findPid() {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(BUNDLE_ID);
  return apps.count > 0 ? apps.objectAtIndex(0).processIdentifier : null;
}

function describeError(e) {
  return {
    number: typeof e.errorNumber === 'number' ? e.errorNumber : null,
    message: String(e.message || e),
  };
}

function readTrack(spotify) {
  try {
    const t = spotify.currentTrack;
    return {
      id: t.id(),
      name: t.name(),
      artist: t.artist(),
      album: t.album(),
      albumArtist: t.albumArtist(),
      durationRaw: t.duration(),
      artworkUrl: t.artworkUrl(),
      spotifyUrl: t.spotifyUrl(),
    };
  } catch (e) {
    return { error: describeError(e) };
  }
}

function run(argv) {
  const byName = argv[0] === 'by-name';
  let spotify;
  if (byName) {
    spotify = Application(BUNDLE_ID);
    if (!spotify.running()) return JSON.stringify({ running: false, mode: 'by-name' });
  } else {
    const pid = findPid();
    if (pid === null) return JSON.stringify({ running: false, mode: 'by-pid' });
    spotify = Application(pid);
  }

  try {
    const state = spotify.playerState();
    const t0 = Date.now();
    const position = spotify.playerPosition();
    const t1 = Date.now();
    return JSON.stringify({
      running: true,
      mode: byName ? 'by-name' : 'by-pid',
      state,
      position,
      t0,
      t1,
      track: readTrack(spotify),
    });
  } catch (e) {
    return JSON.stringify({
      running: true,
      mode: byName ? 'by-name' : 'by-pid',
      error: describeError(e),
    });
  }
}
