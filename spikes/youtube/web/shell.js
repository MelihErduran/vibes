'use strict';
// Points the inner frame at our player page on a different origin, passing the test parameters on.
document.getElementById('host').src = 'klipspike://player/player.html' + location.search;

// Proof of isolation for the report: the inner frame must not be able to reach this window's
// globals, which is where the real app's IPC bridge will live.
window.secretOnlyTheAppPageHas = 'bridge';
