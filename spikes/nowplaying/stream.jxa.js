// JXA. Long-lived poller: prints one JSON line per poll instead of paying osascript's startup
// cost on every poll.
//
//   osascript -l JavaScript spikes/nowplaying/stream.jxa.js [intervalMs=250] [seconds=30] [bundleId]
//
// Per poll it sends three Apple events (state, track id, position) and reads the full track
// metadata only when the track id changes. It addresses Spotify by pid, so it cannot launch it.
// It exits on its own when its parent process goes away, so it cannot outlive the app.

ObjC.import('AppKit');
ObjC.bindFunction('getppid', ['int', []]);

function emit(obj) {
  const line = $(JSON.stringify(obj) + '\n');
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(
    line.dataUsingEncoding($.NSUTF8StringEncoding),
  );
}

function findPid(bundleId) {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(bundleId);
  return apps.count > 0 ? apps.objectAtIndex(0).processIdentifier : null;
}

function describeError(e) {
  return {
    number: typeof e.errorNumber === 'number' ? e.errorNumber : null,
    message: String(e.message || e),
  };
}

function readTrack(spotify) {
  const t = spotify.currentTrack;
  return {
    id: t.id(),
    name: t.name(),
    artist: t.artist(),
    album: t.album(),
    albumArtist: t.albumArtist(),
    durationRaw: t.duration(),
    artworkUrl: t.artworkUrl(),
  };
}

function run(argv) {
  const intervalMs = Number(argv[0] || 250);
  const seconds = Number(argv[1] || 30);
  const bundleId = argv[2] || 'com.spotify.client';
  const isSpotify = bundleId === 'com.spotify.client';
  const parent = $.getppid();
  const endAt = Date.now() + seconds * 1000;

  let pid = null;
  let app = null;
  let lastTrackId = null;
  let n = 0;

  emit({ type: 'start', intervalMs, seconds, bundleId, helperStartedAt: Date.now() });

  while (Date.now() < endAt) {
    if ($.getppid() !== parent) break;
    const loopStart = Date.now();
    const found = findPid(bundleId);
    if (found === null) {
      if (pid !== null) lastTrackId = null;
      pid = null;
      app = null;
      emit({ type: 'poll', n: n++, running: false, t: Date.now() });
    } else {
      if (found !== pid) {
        pid = found;
        app = Application(pid);
        lastTrackId = null;
      }
      if (!isSpotify) {
        // Stand-in mode (used to test launch/quit detection without touching Spotify).
        emit({ type: 'poll', n: n++, running: true, pid, t: Date.now() });
      } else {
        try {
          const state = app.playerState();
          let id = null;
          try {
            id = app.currentTrack.id();
          } catch (e) {
            id = null;
          }
          const t0 = Date.now();
          const position = app.playerPosition();
          const t1 = Date.now();
          const sample = { type: 'poll', n: n++, running: true, state, id, position, t0, t1 };
          if (id !== null && id !== lastTrackId) {
            sample.track = readTrack(app);
            lastTrackId = id;
          }
          sample.loopMs = Date.now() - loopStart;
          emit(sample);
        } catch (e) {
          emit({ type: 'poll', n: n++, running: true, error: describeError(e), t: Date.now() });
        }
      }
    }
    const remaining = intervalMs - (Date.now() - loopStart);
    if (remaining > 0) $.NSThread.sleepForTimeInterval(remaining / 1000);
  }
  emit({ type: 'end', polls: n, t: Date.now() });
}
