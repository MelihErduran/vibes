/**
 * Reads lyrics as LRCLIB stores them: LRC text with times, or plain text. Pure.
 *
 * LRC is a loose convention rather than a standard. What is understood here: any number of
 * `[mm:ss.xx]` times before a line (a repeated chorus is often written once), `[offset:±ms]`,
 * and times per word (`<mm:ss.xx>`), which are dropped. Any other tag (`[ar:...]`) is left out.
 */
import { MAX_LYRIC_LINES, MAX_LYRIC_LINE_LENGTH, type TimedLine } from '@shared/lyrics';

const TIME = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/u;
const TAG = /^\[([a-z#]+):([^\]]*)\]\s*$/iu;
const WORD_TIME = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/gu;

/** The timed lines, in order; empty when the text has no times. */
export function parseLrc(text: string): TimedLine[] {
  const lines: TimedLine[] = [];
  let offsetMs = 0;
  for (const raw of text.split(/\r?\n/u)) {
    let rest = raw.trim();
    const tag = TAG.exec(rest);
    if (tag?.[1]?.toLowerCase() === 'offset') {
      const ms = Number(tag[2]);
      if (Number.isFinite(ms)) offsetMs = ms;
      continue;
    }
    const times: number[] = [];
    for (let time = TIME.exec(rest); time !== null; time = TIME.exec(rest)) {
      const fraction = time[3] === undefined ? 0 : Number(`0.${time[3]}`);
      times.push(Number(time[1]) * 60 + Number(time[2]) + fraction);
      rest = rest.slice(time[0].length).trimStart();
    }
    const words = cleanLine(rest.replace(WORD_TIME, ''));
    for (const at of times) lines.push({ at, text: words });
  }
  // A positive offset means "show the words sooner". Array.prototype.sort keeps ties in order.
  return lines
    .map(({ at, text: words }) => ({ at: Math.max(0, at - offsetMs / 1000), text: words }))
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_LYRIC_LINES);
}

/** Text without times: trimmed, with one empty line between verses and none at either end. */
export function plainLines(text: string): string[] {
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = cleanLine(raw);
    if (line !== '' || (lines.length > 0 && lines.at(-1) !== '')) lines.push(line);
  }
  if (lines.at(-1) === '') lines.pop();
  return lines.slice(0, MAX_LYRIC_LINES);
}

function cleanLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().slice(0, MAX_LYRIC_LINE_LENGTH);
}
