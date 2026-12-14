#!/usr/bin/env node
// M2 spike: before any YouTube quota is spent, what can free sources tell the resolver?
//
// For each track of a probe set (public tracks picked by hand, given the way Spotify's AppleScript
// reports them: title, artist, album, duration in seconds; no ISRC, no Spotify id) it asks:
//   - TheAudioDB, free v1 key "123": searchtrack.php -> strMusicVid, MusicBrainz ids, intDuration (ms).
//   - MusicBrainz: recording search -> artist MBID and recording; artist url-rels -> official YouTube
//     channel(s) and Wikidata QID; the artist's video recordings (video:true) -> the matching one's
//     url-rels -> YouTube link; the audio recording's url-rels and "music video" recording-rels.
//   - Wikidata: P2397 (YouTube channel ID) claims of that QID, with rank and qualifiers; and a plain
//     wbsearchentities by artist name, to see whether the QID could be had without MusicBrainz.
//   - YouTube oEmbed (no key, no quota): is a link found above alive, and on whose channel?
//
//   node spikes/sources/probe.mjs                  # whole probe set (about 15 minutes, 250-400 requests)
//   node spikes/sources/probe.mjs --only 1,17      # some probes, by id
//   node spikes/sources/probe.mjs --no-oembed      # skip the YouTube oEmbed checks
//   node spikes/sources/probe.mjs --failures       # errors, "nothing found", and reverse lookups
//   node spikes/sources/probe.mjs --get <url>...   # one paced request per URL, for exploring
//
// Requests run one at a time with a 10 s timeout. Per host, at most one request every 1.1 s to
// MusicBrainz (rule: 1/s per IP), 2.1 s to TheAudioDB (free key: 30/min), 6.5 s to Wikidata (stays
// under the 10/min tier for unidentified clients), 1 s to YouTube oEmbed. 503 and 429 are retried
// after Retry-After plus backoff, at most 5 times. Every request sends exactly the User-Agent below.
// Pacing is per process: never run two copies at once. Artist-level answers are cached for the
// run, the way the app would cache them per artist.
//
// Writes spikes/sources/results/<timestamp>/ (gitignored): one JSON file per request (url, status,
// headers, timing, body) and summary.json. Prints the coverage table and hit rates.
// Durations in the probe set are rough, from memory; they only break ties between recordings.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const USER_AGENT = 'vibes/0.0.0 (development probe)';
const TIMEOUT_MS = 10_000;
const MAX_RETRIES = 5;

const TADB = 'https://www.theaudiodb.com/api/v1/json/123';
const MB = 'https://musicbrainz.org/ws/2';
const WD = 'https://www.wikidata.org/w/api.php';

const HOSTS = {
  'musicbrainz.org': { source: 'mb', gapMs: 1100 },
  'www.theaudiodb.com': { source: 'tadb', gapMs: 2100 },
  'theaudiodb.com': { source: 'tadb', gapMs: 2100 },
  'www.wikidata.org': { source: 'wd', gapMs: 6500 },
  'www.youtube.com': { source: 'yt', gapMs: 1000 },
};

// prettier-ignore
const PROBES = [
  // Turkish hip hop and pop
  { id: 1, group: 'tr', kinds: ['video', 'tr-chars'], artist: 'Tarkan', title: 'Şımarık', album: 'Ölürüm Sana', duration: 235 },
  { id: 3, group: 'tr', kinds: ['video', 'hiphop'], artist: 'Ezhel', title: 'Geceler', album: 'Müptezhel', duration: 200 },
  { id: 4, group: 'tr', kinds: ['hiphop', 'tr-chars'], artist: 'Ezhel', title: 'Şehrimin Tadı', album: 'Müptezhel', duration: 218 },
  { id: 5, group: 'tr', kinds: ['video', 'hiphop'], artist: 'Ceza', title: 'Suspus', album: 'Rapstar', duration: 250 },
  { id: 6, group: 'tr', kinds: ['video', 'hiphop'], artist: 'Sagopa Kajmer', title: 'Galiba', album: 'Kendi Kendine', duration: 260 },
  { id: 7, group: 'tr', kinds: ['deep-cut', 'hiphop', 'tr-chars'], artist: 'Sagopa Kajmer', title: 'Bir Pesimistin Gözyaşları', album: 'Bir Pesimistin Gözyaşları', duration: 300 },
  { id: 8, group: 'tr', kinds: ['video', 'hiphop', 'tr-chars'], artist: 'Ben Fero', title: 'Demet Akalın', album: 'Demet Akalın', duration: 210 },
  { id: 9, group: 'tr', kinds: ['video', 'hiphop', 'tr-chars'], artist: 'Gazapizm', title: 'Heyecanı Yok', album: 'Heyecanı Yok', duration: 270 },
  { id: 10, group: 'tr', kinds: ['video', 'hiphop', 'tr-chars'], artist: 'Norm Ender', title: 'Mekanın Sahibi', album: 'Mekanın Sahibi', duration: 190 },
  { id: 11, group: 'tr', kinds: ['video', 'long-video', 'hiphop', 'tr-chars'], artist: 'Şanışer', title: 'Susamam', album: 'Susamam', duration: 898 },
  { id: 12, group: 'tr', kinds: ['video', 'hiphop', 'collab'], artist: 'Murda', title: 'Aya', album: 'Aya', duration: 190 },
  { id: 13, group: 'tr', kinds: ['video', 'tr-chars'], artist: 'Kenan Doğulu', title: 'Çakkıdı', album: 'Festival', duration: 220 },
  { id: 14, group: 'tr', kinds: ['video', 'tr-chars'], artist: 'Teoman', title: "İstanbul'da Sonbahar", album: 'Onbir Ayın Sultanı', duration: 270 },
  { id: 15, group: 'tr', kinds: ['video', 'tr-chars'], artist: 'Mabel Matiz', title: 'Öyle Kolaysa', album: 'Maya', duration: 230 },
  { id: 16, group: 'tr', kinds: ['video', 'collab'], artist: 'Mabel Matiz', title: 'Antidepresan', album: 'Antidepresan', duration: 190 },
  { id: 17, group: 'tr', kinds: ['video', 'tr-chars'], artist: 'Hadise', title: 'Düm Tek Tek', album: 'Fast Life', duration: 180 },
  // International
  { id: 18, group: 'intl', kinds: ['video'], artist: 'a-ha', title: 'Take on Me', album: 'Hunting High and Low', duration: 225 },
  { id: 19, group: 'intl', kinds: ['video', 'long-intro'], artist: 'Michael Jackson', title: 'Thriller', album: 'Thriller', duration: 357 },
  { id: 20, group: 'intl', kinds: ['video', 'long-intro'], artist: 'Lady Gaga', title: 'Bad Romance', album: 'The Fame Monster', duration: 294 },
  { id: 21, group: 'intl', kinds: ['video', 'remaster'], artist: 'Queen', title: 'Bohemian Rhapsody - Remastered 2011', album: 'A Night At The Opera', duration: 354 },
  { id: 22, group: 'intl', kinds: ['video', 'feat'], artist: 'Mark Ronson', title: 'Uptown Funk (feat. Bruno Mars)', album: 'Uptown Special', duration: 270 },
  { id: 23, group: 'intl', kinds: ['feat'], artist: 'Daft Punk', title: 'Get Lucky (feat. Pharrell Williams & Nile Rodgers)', album: 'Random Access Memories', duration: 369 },
  { id: 24, group: 'intl', kinds: ['video', 'remix'], artist: 'OMI', title: 'Cheerleader - Felix Jaehn Remix Radio Edit', album: 'Me 4 U', duration: 180 },
  { id: 25, group: 'intl', kinds: ['live'], artist: 'Nirvana', title: 'About A Girl (Live On MTV Unplugged, 1993 / Unedited)', album: 'MTV Unplugged In New York', duration: 217 },
  { id: 26, group: 'intl', kinds: ['deep-cut'], artist: 'Radiohead', title: 'Motion Picture Soundtrack', album: 'Kid A', duration: 419 },
  { id: 27, group: 'intl', kinds: ['visualizer'], artist: 'Billie Eilish', title: 'Getting Older', album: 'Happier Than Ever', duration: 244 },
  { id: 28, group: 'intl', kinds: ['video'], artist: 'Kendrick Lamar', title: 'HUMBLE.', album: 'DAMN.', duration: 177 },
];

// ---------------------------------------------------------------------------------------------
// HTTP: paced per host, one at a time, raw responses on disk.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = join(here, 'results', stamp);
const nextAt = new Map();
const log = [];
let seq = 0;
let current = null; // per-track counters, while a probe runs

async function once(url, label, timeoutMs) {
  const host = new URL(url).host;
  const rule = HOSTS[host];
  if (!rule) throw new Error(`no pacing rule for ${host}`);
  const wait = (nextAt.get(host) ?? 0) - performance.now();
  if (wait > 0) await sleep(wait);
  const started = performance.now();
  const rec = { n: ++seq, source: rule.source, label, url, at: new Date().toISOString() };
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    Object.assign(rec, {
      status: res.status,
      redirected: res.redirected,
      finalUrl: res.url,
      headers: Object.fromEntries(res.headers),
      bytes: text.length,
    });
    try {
      rec.json = JSON.parse(text);
    } catch {
      rec.text = text.slice(0, 4000);
    }
  } catch (e) {
    rec.error = `${e.name}: ${e.message}`;
  }
  rec.ms = Math.round(performance.now() - started);
  nextAt.set(host, performance.now() + rule.gapMs);
  mkdirSync(outDir, { recursive: true });
  const file = `${String(rec.n).padStart(3, '0')}-${rule.source}-${label}.json`;
  writeFileSync(join(outDir, file), JSON.stringify(rec, null, 2));
  log.push({
    n: rec.n,
    source: rec.source,
    label,
    status: rec.status ?? null,
    ms: rec.ms,
    error: rec.error ?? null,
    who: rec.headers?.['x-ratelimit-who'] ?? null,
    probe: current?.id ?? null,
  });
  if (current) {
    current.requests[rule.source] = (current.requests[rule.source] ?? 0) + 1;
    current.networkMs += rec.ms;
  }
  return rec;
}

async function get(url, label = 'get', { timeoutMs = TIMEOUT_MS } = {}) {
  for (let attempt = 0; ; attempt++) {
    const rec = await once(url, label, timeoutMs);
    if ((rec.status === 503 || rec.status === 429) && attempt < MAX_RETRIES) {
      const host = new URL(url).host;
      const retryAfter = Number(rec.headers['retry-after']) || 1;
      const until = performance.now() + retryAfter * 1000 + Math.min(8000, 1000 * 2 ** attempt);
      nextAt.set(host, Math.max(nextAt.get(host) ?? 0, until));
      if (current) current.retries++;
      continue;
    }
    rec.attempts = attempt + 1;
    return rec;
  }
}

// ---------------------------------------------------------------------------------------------
// Pure helpers: normalising, title variants, YouTube URL forms.

/** Compare form: NFD, no combining marks, ı -> i, lower case, punctuation to spaces. */
const norm = (s) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ı/g, 'i')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** "Song (feat. X) - Remastered 2011" -> { base: 'Song', tags: ['feat. X', 'Remastered 2011'] } */
function splitTitle(title) {
  const tags = [];
  let base = title;
  const dash = base.match(/^(.*?)\s+-\s+(.*)$/);
  if (dash) {
    base = dash[1];
    tags.push(dash[2]);
  }
  base = base.replace(/\s*[([]([^)\]]*)[)\]]/g, (_, inner) => {
    tags.push(inner);
    return '';
  });
  base = base.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i, (m) => {
    tags.push(m.trim());
    return '';
  });
  return { base: base.trim(), tags };
}

const isLive = (s) => /\blive\b|\bcanl[ıi]\b/i.test(s);
const isRemix = (s) => /\bremix\b|\bmix\b|\brework\b/i.test(s);
/** Tags that make a different recording (live, remix); feat./remaster/edit tags do not. */
const versionTags = (tags) => tags.filter((t) => isLive(t) || isRemix(t));

const lucene = (s) => s.replace(/[\\"]/g, '\\$&'); // inside a phrase, only " and \ are special

function youtubeVideo(url) {
  if (!url) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    const host = u.hostname.replace(/^(www|m|music)\./, '');
    let id = null;
    if (host === 'youtu.be') id = u.pathname.slice(1);
    else if (host === 'youtube.com')
      id = u.searchParams.get('v') ?? u.pathname.match(/^\/(?:embed|v|shorts)\/([^/?]+)/)?.[1];
    if (!id) return null;
    return { id, valid: /^[\w-]{11}$/.test(id), form: `${u.protocol}//${u.hostname}` };
  } catch {
    return null;
  }
}

function youtubeChannel(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
    const p = u.pathname;
    const uc = p.match(/^\/channel\/(UC[\w-]{22})/);
    if (uc) return { form: 'channel', id: uc[1], host: u.hostname };
    if (p.startsWith('/user/')) return { form: 'user', id: null, host: u.hostname };
    if (p.startsWith('/c/')) return { form: 'c', id: null, host: u.hostname };
    if (p.startsWith('/@')) return { form: 'handle', id: null, host: u.hostname };
    if (p.startsWith('/playlist')) return { form: 'playlist', id: null, host: u.hostname };
    if (u.searchParams.get('v')) return { form: 'video', id: null, host: u.hostname };
    return { form: 'other', id: null, host: u.hostname };
  } catch {
    return null;
  }
}

const isYouTube = (url) => /^https?:\/\/([\w-]+\.)?(youtube\.com|youtu\.be)\//i.test(url);

// ---------------------------------------------------------------------------------------------
// Sources

const cache = { tadbArtist: new Map(), mbArtist: new Map(), mbVideos: new Map() };
Object.assign(cache, { wdClaims: new Map(), wdSearch: new Map(), oembed: new Map() });

async function theAudioDb(p, title) {
  const out = { hit: false, variant: null };
  const variants = [...new Set([p.title, title.base])];
  for (const [i, t] of variants.entries()) {
    const q = `s=${encodeURIComponent(p.artist)}&t=${encodeURIComponent(t)}`;
    const rec = await get(`${TADB}/searchtrack.php?${q}`, `searchtrack-${i}`);
    out.status = rec.status ?? rec.error;
    const tracks = rec.json?.track;
    out.shape =
      tracks === null ? 'track:null' : Array.isArray(tracks) ? `track[${tracks.length}]` : 'other';
    const tr = Array.isArray(tracks) ? tracks[0] : null;
    if (!tr) continue;
    const video = youtubeVideo(tr.strMusicVid);
    Object.assign(out, {
      hit: true,
      variant: i === 0 ? 'raw' : 'base',
      track: tr.strTrack,
      artist: tr.strArtist,
      titleMatch: norm(splitTitle(tr.strTrack).base) === norm(title.base),
      artistMatch: norm(tr.strArtist) === norm(p.artist),
      musicVid: tr.strMusicVid,
      videoId: video?.id ?? null,
      videoForm: video?.form ?? null,
      durationMs: tr.intDuration === null ? null : Number(tr.intDuration),
      mbRecording: tr.strMusicBrainzID,
      mbArtist: tr.strMusicBrainzArtistID,
      idArtist: tr.idArtist,
    });
    break;
  }
  if (!out.hit) {
    if (!cache.tadbArtist.has(p.artist)) {
      const rec = await get(`${TADB}/search.php?s=${encodeURIComponent(p.artist)}`, 'artist');
      const a = rec.json?.artists?.[0] ?? null;
      cache.tadbArtist.set(p.artist, a && { name: a.strArtist, mbid: a.strMusicBrainzID });
    }
    out.artistKnown = cache.tadbArtist.get(p.artist);
  }
  return out;
}

function creditMatches(recording, artist) {
  const want = norm(artist);
  return (recording['artist-credit'] ?? []).find(
    (c) => norm(c.artist.name) === want || norm(c.name) === want,
  );
}

function pickRecording(recordings, title, duration, artistId) {
  const want = norm(title.base);
  const tags = versionTags(title.tags).map(norm);
  const scored = recordings
    .filter((r) => (r['artist-credit'] ?? []).some((c) => c.artist.id === artistId))
    .filter((r) => norm(splitTitle(r.title).base) === want)
    .map((r) => {
      const text = norm(`${r.title} ${r.disambiguation ?? ''}`);
      const versionOk = tags.length
        ? tags.every((t) => t.split(' ').some((w) => w.length > 3 && text.includes(w)))
        : !isLive(text) && !isRemix(text);
      const exact = norm(r.title) === want;
      const dur = r.length ? Math.abs(r.length / 1000 - duration) : 999;
      return { r, versionOk, exact, dur };
    })
    .sort(
      (a, b) =>
        Number(b.versionOk) - Number(a.versionOk) ||
        Number(b.exact) - Number(a.exact) ||
        a.dur - b.dur,
    );
  return { best: scored[0] ?? null, candidates: scored.length };
}

async function mbArtistFromSearch(p) {
  const q = `artist:"${lucene(p.artist)}" OR alias:"${lucene(p.artist)}"`;
  const rec = await get(
    `${MB}/artist?query=${encodeURIComponent(q)}&limit=5&fmt=json`,
    'artist-search',
  );
  const artists = rec.json?.artists ?? [];
  const exact = artists.filter(
    (a) =>
      norm(a.name) === norm(p.artist) ||
      (a.aliases ?? []).some((x) => norm(x.name) === norm(p.artist)),
  );
  return {
    status: rec.status ?? rec.error,
    chosen: exact[0] ?? null,
    exactCount: exact.length,
    top: artists.slice(0, 5).map((a) => ({
      id: a.id,
      name: a.name,
      score: a.score,
      type: a.type ?? null,
      country: a.country ?? null,
      disambiguation: a.disambiguation ?? '',
    })),
  };
}

async function mbArtistRels(mbid) {
  if (cache.mbArtist.has(mbid)) return cache.mbArtist.get(mbid);
  const rec = await get(`${MB}/artist/${mbid}?inc=url-rels&fmt=json`, 'artist-urlrels');
  const j = rec.json ?? {};
  const rels = j.relations ?? [];
  const youtube = rels
    .filter((r) => r.url && isYouTube(r.url.resource))
    .map((r) => ({
      type: r.type,
      url: r.url.resource,
      ended: r.ended,
      attributes: r.attributes,
      ...youtubeChannel(r.url.resource),
    }));
  const wikidata = rels.find((r) => r.type === 'wikidata')?.url.resource ?? null;
  const out = {
    status: rec.status ?? rec.error,
    name: j.name,
    type: j.type ?? null,
    country: j.country ?? null,
    disambiguation: j.disambiguation ?? '',
    relCount: rels.length,
    youtube,
    qid: wikidata?.match(/(Q\d+)$/)?.[1] ?? null,
  };
  cache.mbArtist.set(mbid, out);
  return out;
}

async function mbArtistVideos(mbid) {
  if (cache.mbVideos.has(mbid)) return cache.mbVideos.get(mbid);
  const q = `arid:${mbid} AND video:true`;
  const rec = await get(
    `${MB}/recording?query=${encodeURIComponent(q)}&limit=100&fmt=json`,
    'artist-videos',
  );
  const out = {
    status: rec.status ?? rec.error,
    count: rec.json?.count ?? null,
    list: (rec.json?.recordings ?? []).map((r) => ({
      id: r.id,
      title: r.title,
      disambiguation: r.disambiguation ?? '',
      length: r.length ?? null,
      'artist-credit': r['artist-credit'],
    })),
  };
  cache.mbVideos.set(mbid, out);
  return out;
}

function relsSummary(j) {
  const rels = j?.relations ?? [];
  return {
    youtube: rels
      .filter((r) => r.url && isYouTube(r.url.resource))
      .map((r) => ({ type: r.type, url: r.url.resource, video: youtubeVideo(r.url.resource) })),
    musicVideo: rels
      .filter((r) => r.type === 'music video' && r.recording)
      .map((r) => ({
        direction: r.direction,
        id: r.recording.id,
        title: r.recording.title,
        video: r.recording.video,
      })),
    urlTypes: [...new Set(rels.filter((r) => r.url).map((r) => r.type))],
  };
}

async function musicBrainz(p, title) {
  const out = { artistVia: null, recording: null };
  const q = `recording:"${lucene(title.base)}" AND artist:"${lucene(p.artist)}"`;
  const rec = await get(
    `${MB}/recording?query=${encodeURIComponent(q)}&limit=25&fmt=json`,
    'rec-search',
  );
  out.searchStatus = rec.status ?? rec.error;
  let recordings = rec.json?.recordings ?? [];
  out.searchCount = rec.json?.count ?? null;
  let credit = recordings.map((r) => creditMatches(r, p.artist)).find(Boolean);
  if (credit) {
    out.artistVia = 'recording-search';
    out.artistId = credit.artist.id;
  } else {
    const s = await mbArtistFromSearch(p);
    out.artistSearch = s;
    if (s.chosen) {
      out.artistVia = 'artist-search';
      out.artistId = s.chosen.id;
      const q2 = `recording:"${lucene(title.base)}" AND arid:${s.chosen.id}`;
      const rec2 = await get(
        `${MB}/recording?query=${encodeURIComponent(q2)}&limit=25&fmt=json`,
        'rec-search-arid',
      );
      recordings = rec2.json?.recordings ?? [];
    }
  }
  if (!out.artistId) return out;

  const audio = pickRecording(
    recordings.filter((r) => !r.video),
    title,
    p.duration,
    out.artistId,
  );
  out.audioCandidates = audio.candidates;
  if (audio.best) {
    const r = audio.best.r;
    out.recording = {
      id: r.id,
      title: r.title,
      disambiguation: r.disambiguation ?? '',
      length: r.length ?? null,
    };
    out.recordingVersionOk = audio.best.versionOk;
  }

  out.artist = await mbArtistRels(out.artistId);
  const videos = await mbArtistVideos(out.artistId);
  out.artistVideoCount = videos.count;
  let video = pickRecording(
    videos.list.map((v) => ({ ...v, video: true })),
    title,
    p.duration,
    out.artistId,
  ).best;
  out.videoVia = video ? 'artist-videos' : null;
  if ((!video || !video.exact) && videos.count > videos.list.length) {
    // The artist has more video recordings than one page: ask for this title only.
    const q3 = `recording:"${lucene(title.base)}" AND arid:${out.artistId} AND video:true`;
    const rec3 = await get(
      `${MB}/recording?query=${encodeURIComponent(q3)}&limit=25&fmt=json`,
      'video-search',
    );
    const better = pickRecording(rec3.json?.recordings ?? [], title, p.duration, out.artistId).best;
    if (better && (!video || better.exact)) {
      video = better;
      out.videoVia = 'video-search';
    }
  }

  if (out.recording) {
    const look = await get(
      `${MB}/recording/${out.recording.id}?inc=url-rels+recording-rels&fmt=json`,
      'audio-rels',
    );
    out.audioRels = relsSummary(look.json);
    const mv = out.audioRels.musicVideo.find((m) => m.video);
    if (!video && mv) {
      video = { r: { id: mv.id, title: mv.title, disambiguation: '' } };
      out.videoVia = 'music-video-rel';
    }
  }
  if (video) {
    const look = await get(
      `${MB}/recording/${video.r.id}?inc=url-rels+recording-rels&fmt=json`,
      'video-rels',
    );
    out.videoRecording = {
      id: video.r.id,
      title: video.r.title,
      disambiguation: video.r.disambiguation,
    };
    out.videoRels = relsSummary(look.json);
  }
  return out;
}

async function wikidata(qid, artist) {
  const out = {};
  if (qid) {
    if (!cache.wdClaims.has(qid)) {
      const url = `${WD}?action=wbgetclaims&entity=${qid}&property=P2397&format=json`;
      const rec = await get(url, 'wbgetclaims');
      const claims = rec.json?.claims?.P2397 ?? [];
      cache.wdClaims.set(qid, {
        status: rec.status ?? rec.error,
        error: rec.json?.error?.code ?? null,
        claims: claims.map((c) => ({
          value: c.mainsnak?.datavalue?.value ?? null,
          snaktype: c.mainsnak?.snaktype,
          rank: c.rank,
          qualifiers: Object.fromEntries(
            Object.entries(c.qualifiers ?? {}).map(([prop, snaks]) => [
              prop,
              snaks.map((s) => {
                const v = s.datavalue?.value;
                return v?.id ?? v?.time ?? v?.text ?? v?.amount ?? v ?? s.snaktype;
              }),
            ]),
          ),
        })),
      });
    }
    out.claims = cache.wdClaims.get(qid);
  }
  if (!cache.wdSearch.has(artist)) {
    const url = `${WD}?action=wbsearchentities&search=${encodeURIComponent(artist)}&language=en&type=item&limit=5&format=json`;
    const rec = await get(url, 'wbsearchentities');
    cache.wdSearch.set(
      artist,
      (rec.json?.search ?? []).map((s) => ({
        id: s.id,
        label: s.label,
        description: s.description ?? null,
      })),
    );
  }
  out.search = cache.wdSearch.get(artist);
  out.searchTopIsMbQid = qid ? out.search[0]?.id === qid : null;
  out.searchHasMbQid = qid ? out.search.some((s) => s.id === qid) : null;
  return out;
}

async function oembed(videoId) {
  if (!videoId) return null;
  if (!cache.oembed.has(videoId)) {
    const watch = `https://www.youtube.com/watch?v=${videoId}`;
    const rec = await get(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(watch)}&format=json`,
      'oembed',
    );
    cache.oembed.set(videoId, {
      status: rec.status ?? rec.error,
      title: rec.json?.title ?? null,
      author: rec.json?.author_name ?? null,
      authorUrl: rec.json?.author_url ?? null,
      body: rec.json ? undefined : rec.text?.slice(0, 80),
    });
  }
  return cache.oembed.get(videoId);
}

// ---------------------------------------------------------------------------------------------
// Probe run and report

async function probe(p, { withOembed }) {
  current = { id: p.id, requests: {}, retries: 0, networkMs: 0 };
  const started = performance.now();
  const title = splitTitle(p.title);
  const tadb = await theAudioDb(p, title);
  const mb = await musicBrainz(p, title);
  const wd = await wikidata(mb.artist?.qid ?? null, p.artist);
  const yt = {};
  if (withOembed) {
    yt.tadb = await oembed(tadb.videoId);
    const mbVideo = mb.videoRels?.youtube.find((y) => y.video)?.video.id;
    yt.mb = await oembed(mbVideo);
  }
  const stats = { ...current, wallMs: Math.round(performance.now() - started) };
  current = null;
  return { ...p, base: title.base, tags: title.tags, tadb, mb, wd, yt, stats };
}

function channelIds(r) {
  const mbIds = new Set(
    (r.mb.artist?.youtube ?? []).filter((y) => y.id && y.type === 'youtube').map((y) => y.id),
  );
  const mbMusic = new Set(
    (r.mb.artist?.youtube ?? []).filter((y) => y.id && y.type !== 'youtube').map((y) => y.id),
  );
  const mbOther = (r.mb.artist?.youtube ?? [])
    .filter((y) => !y.id)
    .map((y) => `${y.type}:${y.form}`);
  const wdIds = new Set(
    (r.wd.claims?.claims ?? []).filter((c) => c.rank !== 'deprecated').map((c) => c.value),
  );
  return { mbIds, mbMusic, mbOther, wdIds, all: new Set([...mbIds, ...mbMusic, ...wdIds]) };
}

function row(r) {
  const ch = channelIds(r);
  const mbYt = r.mb.videoRels?.youtube.find((y) => y.video);
  const audioYt = r.mb.audioRels?.youtube.length ?? 0;
  const y = (b) => (b ? 'Y' : '-');
  const tadbCell = r.tadb.hit
    ? `${r.tadb.videoId ? 'V' : 'T'}${r.tadb.titleMatch && r.tadb.artistMatch ? '' : '?'}${r.yt.tadb ? `(${r.yt.tadb.status})` : ''}`
    : r.tadb.artistKnown
      ? 'a'
      : '-';
  return {
    id: r.id,
    grp: r.group,
    kinds: r.kinds.filter((k) => k !== 'hiphop').join(','),
    track: `${r.artist} - ${r.title}`.slice(0, 44),
    tadb: tadbCell,
    mbArt:
      r.mb.artistVia === 'recording-search' ? 'Y' : r.mb.artistVia === 'artist-search' ? 'Y*' : '-',
    mbRec: y(r.mb.recording),
    mbVid: r.mb.videoRecording ? (mbYt ? `V${r.yt.mb ? `(${r.yt.mb.status})` : ''}` : 'r') : '-',
    audYt: audioYt ? String(audioYt) : '-',
    chMB: `${ch.mbIds.size}${ch.mbOther.length ? `+${ch.mbOther.length}h` : ''}`,
    chWD: r.mb.artist?.qid ? String(ch.wdIds.size) : 'noQ',
    wdName:
      r.wd.searchTopIsMbQid === null
        ? '-'
        : r.wd.searchTopIsMbQid
          ? 'top'
          : r.wd.searchHasMbQid
            ? 'top5'
            : 'no',
    req: `${r.stats.requests.tadb ?? 0}/${r.stats.requests.mb ?? 0}/${r.stats.requests.wd ?? 0}/${r.stats.requests.yt ?? 0}`,
    retry: r.stats.retries,
    s: (r.stats.wallMs / 1000).toFixed(1),
  };
}

function printTable(rows) {
  const cols = Object.keys(rows[0]);
  const width = Object.fromEntries(
    cols.map((c) => [c, Math.max(c.length, ...rows.map((r) => String(r[c]).length))]),
  );
  const line = (r) => cols.map((c) => String(r[c]).padEnd(width[c])).join(' | ');
  console.log(line(Object.fromEntries(cols.map((c) => [c, c]))));
  console.log(cols.map((c) => '-'.repeat(width[c])).join('-|-'));
  for (const r of rows) console.log(line(r));
}

function rates(results) {
  const pct = (n, d) => (d ? `${n}/${d} (${Math.round((100 * n) / d)}%)` : '0/0');
  const out = {};
  for (const grp of ['tr', 'intl', 'all']) {
    const rs = results.filter((r) => grp === 'all' || r.group === grp);
    const artists = [...new Map(rs.map((r) => [r.artist, r])).values()];
    const n = rs.length;
    const count = (f) => rs.filter(f).length;
    out[grp] = {
      tracks: n,
      tadbTrackFound: pct(
        count((r) => r.tadb.hit),
        n,
      ),
      tadbVideoLink: pct(
        count((r) => r.tadb.videoId),
        n,
      ),
      tadbVideoAlive: pct(
        count((r) => r.yt.tadb?.status === 200),
        n,
      ),
      mbArtistFound: pct(
        count((r) => r.mb.artistId),
        n,
      ),
      mbRecordingFound: pct(
        count((r) => r.mb.recording),
        n,
      ),
      mbVideoRecording: pct(
        count((r) => r.mb.videoRecording),
        n,
      ),
      mbVideoYouTubeLink: pct(
        count((r) => r.mb.videoRels?.youtube.some((y) => y.video)),
        n,
      ),
      anyFreeVideoLink: pct(
        count((r) => r.tadb.videoId || r.mb.videoRels?.youtube.some((y) => y.video)),
        n,
      ),
      artists: artists.length,
      artistChannelViaMB: pct(
        artists.filter((r) => channelIds(r).mbIds.size).length,
        artists.length,
      ),
      artistChannelViaWD: pct(
        artists.filter((r) => channelIds(r).wdIds.size).length,
        artists.length,
      ),
      artistChannelAny: pct(artists.filter((r) => channelIds(r).all.size).length, artists.length),
      artistHasQid: pct(artists.filter((r) => r.mb.artist?.qid).length, artists.length),
      wdNameSearchTopIsQid: pct(
        artists.filter((r) => r.wd.searchTopIsMbQid).length,
        artists.filter((r) => r.mb.artist?.qid).length,
      ),
    };
  }
  return out;
}

async function runProbes(only, withOembed) {
  const set = only ? PROBES.filter((p) => only.includes(p.id)) : PROBES;
  const results = [];
  for (const p of set) {
    process.stdout.write(`probe ${p.id} ...`);
    const r = await probe(p, { withOembed });
    process.stdout.write(` ${r.stats.wallMs} ms\n`);
    results.push(r);
  }
  // Labels for Wikidata qualifier values (QIDs), in one batched request.
  const qids = new Set();
  for (const r of results)
    for (const c of r.wd.claims?.claims ?? [])
      for (const vals of Object.values(c.qualifiers))
        for (const v of vals) if (/^Q\d+$/.test(v)) qids.add(v);
  const props = new Set(
    results.flatMap((r) => (r.wd.claims?.claims ?? []).flatMap((c) => Object.keys(c.qualifiers))),
  );
  let labels = {};
  const ids = [...qids, ...props].slice(0, 50);
  if (ids.length) {
    const rec = await get(
      `${WD}?action=wbgetentities&ids=${ids.join('|')}&props=labels&languages=en&format=json`,
      'labels',
    );
    labels = Object.fromEntries(
      Object.entries(rec.json?.entities ?? {}).map(([k, v]) => [k, v.labels?.en?.value ?? null]),
    );
  }
  const rows = results.map(row);
  const summary = {
    stamp,
    userAgent: USER_AGENT,
    rates: rates(results),
    labels,
    rows,
    results,
    log,
  };
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
  printTable(rows);
  console.log(
    '\ntadb: V video link, T track without link, ? title/artist mismatch, a only the artist known, (status) oEmbed' +
      '\nmbArt: Y via recording search, Y* via artist search; mbVid: V video recording with a YouTube link, r without' +
      '\naudYt: YouTube links on the audio recording; chMB: UC ids from MB youtube rels (+n other URL forms)' +
      '\nchWD: P2397 values (non-deprecated); wdName: rank of the MB QID in wbsearchentities by name' +
      '\nreq: tadb/mb/wd/yt requests (artist-level calls cached in-run); s: wall seconds incl. pacing\n',
  );
  console.log(JSON.stringify(summary.rates, null, 2));
  const by = {};
  for (const l of log) {
    const k = `${l.source} ${l.status ?? l.error}${l.who ? ` ${l.who}` : ''}`;
    by[k] = (by[k] ?? 0) + 1;
  }
  console.log('\nresponses:', by, '\nlabels:', labels);
  console.log(`\n${log.length} requests; raw responses in ${outDir}`);
}

async function runFailures() {
  const cases = [
    [
      'tadb',
      `${TADB}/searchtrack.php?s=${encodeURIComponent('Zzqx Nonexistent')}&t=Nothing`,
      'nothing',
    ],
    ['tadb', `${TADB}/searchtrack.php?s=Tarkan&t=`, 'empty-title'],
    ['tadb', `${TADB}/search.php?s=${encodeURIComponent('Zzqx Nonexistent')}`, 'artist-nothing'],
    ['tadb', `${TADB}/track-mb.php?i=00000000-0000-0000-0000-000000000000`, 'track-mb-nothing'],
    [
      'tadb',
      'https://www.theaudiodb.com/api/v1/json/0/searchtrack.php?s=a-ha&t=Take%20on%20Me',
      'bad-key',
    ],
    ['tadb', `${TADB}/nope.php`, 'unknown-endpoint'],
    [
      'tadb',
      'https://theaudiodb.com/api/v1/json/123/searchtrack.php?s=a-ha&t=Take%20on%20Me',
      'no-www',
    ],
    ['tadb', `${TADB}/searchtrack.php?s=a-ha&t=Take%20on%20Me`, 'timeout', 5],
    [
      'mb',
      `${MB}/recording?query=${encodeURIComponent('recording:"zzqx nothing" AND artist:"zzqx"')}&fmt=json`,
      'search-nothing',
    ],
    [
      'mb',
      `${MB}/recording?query=${encodeURIComponent('recording:"unbalanced')}&fmt=json`,
      'search-bad-syntax',
    ],
    ['mb', `${MB}/recording/00000000-0000-0000-0000-000000000000?fmt=json`, 'lookup-404'],
    ['mb', `${MB}/recording/not-an-mbid?fmt=json`, 'lookup-bad-id'],
    [
      'mb',
      `${MB}/url?resource=${encodeURIComponent('https://www.youtube.com/channel/UCnxZBLfmnZwjh8vSg6Kt-Dg')}&inc=artist-rels&fmt=json`,
      'url-reverse',
    ],
    [
      'mb',
      `${MB}/url?resource=${encodeURIComponent('https://www.youtube.com/channel/UCzzzzzzzzzzzzzzzzzzzzzz')}&fmt=json`,
      'url-reverse-404',
    ],
    // Reverse lookups the resolver could use on YouTube search results: is this video URL known to
    // MusicBrainz, and as what? Up to 100 resource= parameters fit in one request.
    [
      'mb',
      `${MB}/url?resource=${encodeURIComponent('https://www.youtube.com/watch?v=djV11Xbc914')}&inc=recording-rels+artist-rels&fmt=json`,
      'url-video',
    ],
    [
      'mb',
      `${MB}/url?resource=${encodeURIComponent('https://www.youtube.com/watch?v=djV11Xbc914')}&resource=${encodeURIComponent('https://www.youtube.com/watch?v=FkKShvCPrRc')}&inc=recording-rels&fmt=json`,
      'url-video-multi',
    ],
    // MBID -> QID without asking MusicBrainz (TheAudioDB returns artist MBIDs): P434 search.
    [
      'wd',
      `${WD}?action=query&list=search&srsearch=${encodeURIComponent('haswbstatement:P434=9f1421c7-948a-4c4c-8ef4-6cbdf5d243ac')}&format=json`,
      'p434-search',
    ],
    [
      'wd',
      `${WD}?action=wbgetclaims&entity=Q999999999999&property=P2397&format=json`,
      'claims-no-entity',
    ],
    ['wd', 'https://www.wikidata.org/wiki/Special:EntityData/Q485771.json', 'entitydata'],
    ['wd', 'https://www.wikidata.org/wiki/Special:EntityData/Q999999999999.json', 'entitydata-404'],
    [
      'yt',
      `https://www.youtube.com/oembed?url=${encodeURIComponent('https://www.youtube.com/watch?v=zzzzzzzzzzz')}&format=json`,
      'oembed-404',
    ],
  ];
  for (const [, url, label, timeoutMs] of cases) {
    const r = await get(url, label, { timeoutMs: timeoutMs ?? TIMEOUT_MS });
    const body = r.json ? JSON.stringify(r.json) : (r.text ?? '');
    console.log(
      `${label.padEnd(18)} ${String(r.status ?? r.error).padEnd(4)} ${String(r.ms).padStart(5)} ms` +
        ` ${r.headers?.['content-type'] ?? ''}${r.redirected ? ` -> ${r.finalUrl}` : ''}` +
        `\n    ${body.slice(0, 220).replace(/\s+/g, ' ')}`,
    );
  }
  console.log(`\nraw responses in ${outDir}`);
}

const args = process.argv.slice(2);
if (args[0] === '--get') {
  for (const url of args.slice(1)) {
    const r = await get(url);
    console.log(
      JSON.stringify({ n: r.n, status: r.status, ms: r.ms, attempts: r.attempts, error: r.error }),
    );
  }
  console.log(outDir);
} else if (args[0] === '--failures') {
  await runFailures();
} else {
  const i = args.indexOf('--only');
  const only = i >= 0 ? args[i + 1].split(',').map(Number) : null;
  await runProbes(only, !args.includes('--no-oembed'));
}
