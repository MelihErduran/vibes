/**
 * The fixture report (`npm run fixtures:report`, scripts/fixtures-report.mjs) as plain text for a
 * terminal: one block per fixture track, saying what the resolver picks when its recording is
 * replayed and why, so that the scorer can be tuned against it without spending quota, and so
 * that the owner can read it to confirm the right answers (fixtures.ts, `expect`).
 *
 * Each block: the fixture's id and how it compares with `expect`; the track as Spotify gave it
 * (the fixture tracks are committed test data, D-029, so naming them here is fine); the
 * recording; the verdict; the pick, with a youtu.be link, its title, channel, kind, score,
 * confidence and every reason with its points; the next candidates, one line each; and, for a
 * wrong pick, where the expected video ended up. With `all`, every candidate the resolution saw.
 *
 * Pure: the replays come in as arguments.
 */
import { describeTrack } from './capture';
import type { FixtureEntry } from './fixtures';
import type { Recording } from './recording';
import { acceptance, judge, type Judgement, type ReplayOutcome } from './replay';
import { days, plural } from './record';
import type { CandidateLine } from './runner';

export type ReportEntry =
  | { fixture: FixtureEntry; recording: Recording; ageMs: number; outcome: ReplayOutcome }
  | { fixture: FixtureEntry; recording: null; why: string };

export interface ReportOptions {
  /** List every candidate scored, not only the kept ones. */
  all: boolean;
  /** The command that records one fixture again, for the hint under an incomplete recording. */
  recordCommand: string;
}

/** The widest label ("INCOMPLETE") and a space. */
const LABEL_WIDTH = 11;
const INDENT = ' '.repeat(2 + LABEL_WIDTH);

const JUDGEMENT_TEXT: Readonly<Record<Judgement, string>> = {
  right: 'RIGHT',
  wrong: 'WRONG',
  unlabelled: 'not labelled yet',
};

export function formatReport(entries: readonly ReportEntry[], options: ReportOptions): string {
  const blocks = entries.map((entry, index) =>
    formatEntry(entry, `${String(index + 1)}/${String(entries.length)}`, options),
  );
  return [...blocks, formatSummary(entries)].join('\n\n') + '\n';
}

function formatEntry(entry: ReportEntry, number: string, options: ReportOptions): string {
  const { fixture } = entry;
  const lines: string[] = [];
  const row = (label: string, text: string): void => {
    lines.push(`  ${label.padEnd(LABEL_WIDTH)}${text}`);
  };
  const more = (text: string): void => {
    lines.push(`${INDENT}${text}`);
  };

  if (entry.recording === null) {
    lines.push(`${number}  ${fixture.id}  (not replayed)`);
    row('Spotify', describeTrack(fixture.track));
    row('Recording', `none usable: ${entry.why}`);
    more(`Make it: ${options.recordCommand} --only ${fixture.id}`);
    return lines.join('\n');
  }

  const { recording, outcome } = entry;
  const judgement = judge(outcome, fixture.expect);
  lines.push(`${number}  ${fixture.id}  ${JUDGEMENT_TEXT[judgement]}`);
  row('Spotify', describeTrack(fixture.track));
  if (fixture.kinds.length > 0) row('Kinds', fixture.kinds.join(', '));
  row('Expect', describeExpect(fixture));
  const { spent } = recording;
  row(
    'Recorded',
    `${utc(recording.recordedAt)} (${days(entry.ageMs)} ago), region ${recording.region ?? 'none'}; ` +
      `${plural(spent.searches, 'search', 'searches')}, ${plural(spent.units, 'unit')}, ${plural(spent.freeRequests, 'free request')}`,
  );

  if (outcome.misses.length > 0) {
    row('INCOMPLETE', `${plural(outcome.misses.length, 'request')} the recording cannot answer:`);
    for (const miss of outcome.misses) more(`${miss.kind}: ${miss.detail}`);
    more(`Record it again: ${options.recordCommand} --only ${fixture.id}`);
  }
  row('Verdict', describeVerdict(outcome));
  if (outcome.freeFailures.length > 0) {
    row(
      'Free',
      outcome.freeFailures.map((f) => `${f.source} could not answer (${f.kind})`).join('; '),
    );
  }

  if (outcome.pick !== null) {
    row('Pick', headline(outcome.pick));
    more(identity(outcome.pick));
    for (const reason of outcome.pick.reasons) more(`  ${reasonLine(reason)}`);
  }
  if (outcome.others.length > 0) {
    outcome.others.forEach((line, index) => {
      const text = `${String(index + 2)}. ${headline(line)}  ${identity(line)}`;
      if (index === 0) row('Next', text);
      else more(text);
    });
  }

  if (judgement === 'wrong' && fixture.expect?.verdict === 'video') {
    for (const id of fixture.expect.videoIds) row('Expected', whereIs(id, outcome.ranking));
  }

  const shown = new Set([outcome.pick?.videoId, ...outcome.others.map((line) => line.videoId)]);
  const rest = outcome.ranking.filter((line) => !shown.has(line.videoId));
  if (options.all) {
    row('Ranking', `${plural(outcome.ranking.length, 'candidate')} scored, best first:`);
    outcome.ranking.forEach((line, index) => {
      more(`${String(index + 1).padStart(2)}. ${headline(line)}  ${identity(line)}`);
      for (const reason of line.reasons) more(`      ${reasonLine(reason)}`);
    });
  } else if (rest.length > 0) {
    row('Also seen', `${plural(rest.length, 'more candidate')} below these (--all lists them)`);
  }
  return lines.join('\n');
}

function describeExpect(fixture: FixtureEntry): string {
  const expectation = fixture.expect;
  if (expectation === null) return 'not labelled yet';
  if (expectation.verdict === 'no-video') return 'no video';
  return expectation.videoIds.map(link).join(', ');
}

function describeVerdict(outcome: ReplayOutcome): string {
  const { verdict } = outcome;
  switch (verdict.status) {
    case 'video':
      return 'a video';
    case 'no-video':
      return `no video: ${verdict.reason}${verdict.detail === null ? '' : ` (${verdict.detail})`}`;
    case 'unsettled':
      return `did not settle (${verdict.stage})`;
  }
}

/** `https://youtu.be/<id>  music-video  score 87  confidence 0.92`, and a rejection if any. */
function headline(line: CandidateLine): string {
  const rejected = line.rejected === null ? '' : `  rejected: ${line.rejected}`;
  return `${link(line.videoId)}  ${line.kind}  score ${String(line.score)}  confidence ${line.confidence.toFixed(2)}${rejected}`;
}

/** `"Title" · Channel · 3:45 · search #1, musicbrainz`. */
function identity(line: CandidateLine): string {
  const parts = [
    line.title === null ? '(no facts)' : JSON.stringify(line.title),
    line.channelTitle ?? '(unknown channel)',
  ];
  if (line.durationSeconds !== null) parts.push(minutes(line.durationSeconds));
  const from = line.sources.map((source) =>
    source === 'youtube-search' && line.searchRank !== null
      ? `search #${String(line.searchRank + 1)}`
      : source,
  );
  if (from.length > 0) parts.push(from.join(', '));
  return parts.join(' · ');
}

function reasonLine(reason: CandidateLine['reasons'][number]): string {
  const points = reason.points > 0 ? `+${String(reason.points)}` : String(reason.points);
  const detail = reason.detail === null ? '' : `  ${reason.detail}`;
  return `${points.padStart(5)}  ${reason.code}${detail}`;
}

/** Where an expected video ended up in the ranking. */
function whereIs(videoId: string, ranking: readonly CandidateLine[]): string {
  const index = ranking.findIndex((line) => line.videoId === videoId);
  const line = ranking[index];
  if (line === undefined) {
    return `${link(videoId)}: not among the ${plural(ranking.length, 'candidate')} the resolver saw`;
  }
  const rejected = line.rejected === null ? '' : `, rejected: ${line.rejected}`;
  return `${link(videoId)}: ranked ${String(index + 1)} of ${String(ranking.length)}, ${line.kind}, score ${String(line.score)}${rejected}`;
}

function formatSummary(entries: readonly ReportEntry[]): string {
  const replayed = entries.filter((entry) => entry.recording !== null);
  const incomplete = replayed.filter((entry) => entry.outcome.misses.length > 0);
  const result = acceptance(
    entries.map((entry) => ({
      expect: entry.fixture.expect,
      judgement: entry.recording === null ? null : judge(entry.outcome, entry.fixture.expect),
    })),
  );
  const lines = [
    `Summary: ${plural(entries.length, 'fixture')}, ${String(replayed.length)} replayed offline` +
      (replayed.length < entries.length
        ? ` (${String(entries.length - replayed.length)} without a usable recording)`
        : '') +
      `, ${String(result.labelled)} labelled.`,
  ];
  if (incomplete.length > 0) {
    lines.push(
      `Incomplete recordings: ${incomplete.map((entry) => entry.fixture.id).join(', ')}. Record them again.`,
    );
  }
  const target = `at least ${String(result.needed)} of ${String(result.fixtures)} right`;
  if (result.checkable) {
    lines.push(
      `${result.met ? 'Target met' : 'Target NOT met'}: ${String(result.right)} of ${String(result.fixtures)} right (${target}).`,
    );
  } else {
    lines.push(
      `Right so far: ${String(result.right)} of ${String(result.judged)} labelled and replayed. ` +
        `The target (${target}) is checked once every fixture is labelled and recorded.`,
    );
  }
  return lines.join('\n');
}

function link(videoId: string): string {
  return `https://youtu.be/${videoId}`;
}

/** `2026-12-14 18:02 UTC`. */
function utc(at: number): string {
  return `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

function minutes(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, '0')}`;
}
