/**
 * Builders for the sources' tests: an `Http` that answers from a function and remembers what it
 * was asked, and made-up ids in the shapes the services use. Test support only; nothing in the
 * app imports it.
 *
 * Every name, title and id in these tests is invented. Bodies for the free sources follow the
 * shapes recorded by the spike (spikes/sources/probe.mjs), trimmed; YouTube bodies are written by
 * hand in the documented shape, because YouTube API data may not be kept (CLAUDE.md).
 */
import type { Http, HttpAnswer, HttpRequest } from './http';
import type { SourceFailure, SourceResult } from './types';

export interface FakeHttp extends Http {
  /** Every request, in order. */
  readonly requests: HttpRequest[];
  /** The URLs asked, parsed. */
  urls(): URL[];
}

export function fakeHttp(
  respond: (
    url: URL,
    request: HttpRequest,
  ) => SourceResult<HttpAnswer> | Promise<SourceResult<HttpAnswer>>,
): FakeHttp {
  const requests: HttpRequest[] = [];
  return {
    requests,
    urls: () => requests.map((request) => new URL(request.url)),
    get(request) {
      requests.push(request);
      return Promise.resolve(respond(new URL(request.url), request));
    },
  };
}

/** An answer from the host. */
export function reply(
  body: unknown,
  status = 200,
  retryAfterMs: number | null = null,
): SourceResult<HttpAnswer> {
  return { ok: true, value: { status, body, retryAfterMs } };
}

/** No answer at all. */
export function noReply(failure: SourceFailure): SourceResult<HttpAnswer> {
  return { ok: false, failure };
}

/** A YouTube channel id: `UC` and 22 more characters. */
export function channelId(name: string): string {
  return `UC${name
    .replace(/[^\w-]/gu, '')
    .padEnd(22, '0')
    .slice(0, 22)}`;
}

/** A MusicBrainz id, made up: the digit repeated in the shape of a UUID. */
export function mbid(digit: number): string {
  const d = String(digit % 10);
  return `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
}
