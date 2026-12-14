/**
 * Copies the user's own data out of a damaged database that `database.ts` has moved aside, into
 * the new one: pins, "wrong video" rejections and settings. Everything else in the file is a
 * cache that fills again as songs play, so it is left behind.
 *
 * Best effort by design. The file is opened read-only; each table is read row by row until the
 * first unreadable page, and what was read before it is kept; a row that does not decode is
 * skipped. Nothing here throws.
 *
 * The queries name schema version 1's columns (`schema.ts`). A migration that renames them must
 * update these, or salvage quietly finds nothing.
 */
import Database from 'better-sqlite3';
import { isId, isText, isTime, parseJson } from './decode';
import { trackQueryFromRow, type Row } from './rows';
import type { JsonValue, Store } from './store';

export interface Salvaged {
  pins: number;
  rejections: number;
  settings: number;
}

const PINS = `
  SELECT uri, kind, name, artist, album, album_artist, duration_seconds, pinned_video_id, pinned_at
  FROM tracks WHERE pinned_video_id IS NOT NULL`;

const REJECTIONS = `
  SELECT t.uri, t.kind, t.name, t.artist, t.album, t.album_artist, t.duration_seconds,
         r.video_id, r.rejected_at
  FROM rejections r JOIN tracks t ON t.uri = r.track_uri`;

const SETTINGS = `SELECT key, value FROM settings`;

export function salvageUserData(file: string, into: Store): Salvaged {
  const salvaged: Salvaged = { pins: 0, rejections: 0, settings: 0 };
  let db: Database.Database;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
  } catch {
    return salvaged;
  }
  try {
    into.transaction(() => {
      eachRow(db, PINS, (row) => {
        const track = trackQueryFromRow(row);
        const { pinned_video_id: videoId, pinned_at: at } = row;
        if (!track.ok || !isId(videoId) || !isTime(at)) return;
        into.pinVideo(track.value, videoId as string, at as number);
        salvaged.pins += 1;
      });
      eachRow(db, REJECTIONS, (row) => {
        const track = trackQueryFromRow(row);
        const { video_id: videoId, rejected_at: at } = row;
        if (!track.ok || !isId(videoId) || !isTime(at)) return;
        into.rejectVideo(track.value, videoId as string, at as number);
        salvaged.rejections += 1;
      });
      eachRow(db, SETTINGS, (row) => {
        const value = parseJson(row.value);
        if (!isId(row.key) || !isText(row.value) || value === undefined) return;
        into.setSetting(row.key as string, value as JsonValue);
        salvaged.settings += 1;
      });
    });
  } catch {
    // The new database could not commit, so nothing was copied.
    return { pins: 0, rejections: 0, settings: 0 };
  } finally {
    db.close();
  }
  return salvaged;
}

/** Calls `handle` for each row `sql` reads, until the first error, which ends the table. */
function eachRow(db: Database.Database, sql: string, handle: (row: Row) => void): void {
  try {
    for (const row of db.prepare<[], Row>(sql).iterate()) handle(row);
  } catch {
    // An unreadable page, or a table that is not there. Keep what was read.
  }
}
