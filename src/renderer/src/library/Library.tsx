/**
 * The library window: every song vibes has kept something for, and the user's say in the video of
 * any of them, playing or not (D-066). A list to search and narrow; a row opens in place and
 * shows the song's videos, each with what can be done to it, a field to pin another by its link,
 * and the choice of its cover.
 *
 * There is no player here, so a video is looked at on youtube.com, and nothing is ever laid over
 * one. What is listed and in what order is decided in library-view.ts, what is held in
 * library-state.ts, and every word is in library-text.ts.
 */
import { memo, useDeferredValue, useId, useMemo, useState } from 'react';
import type { LibraryAnswer, LibrarySong, LibrarySongDetail, LibraryVideo } from '@shared/library';
import { isOffsetSeconds } from '@shared/sync';
import { videoIdFromInput } from '../player/video-link';
import { SecondsField } from '../sync/SecondsField';
import { SYNC_TEXT } from '../sync/sync-text';
import {
  countLine,
  describeRefusal,
  FILTER_LABELS,
  LIBRARY_TEXT,
  songStatus,
  videoActions,
  videoFacts,
  videoName,
} from './library-text';
import { countByFilter, LIBRARY_FILTERS, visibleSongs, type LibraryFilter } from './library-view';
import { useLibrary, type Library as LibraryBridge } from './useLibrary';

export function Library() {
  const library = useLibrary();
  const { state, open, close, act } = library;
  const [filter, setFilter] = useState<LibraryFilter>('all');
  const [query, setQuery] = useState('');
  // Typing stays quick however long the list is: the list follows a moment later.
  const deferredQuery = useDeferredValue(query);

  const counts = useMemo(() => countByFilter(state.songs), [state.songs]);
  const listed = useMemo(
    () => visibleSongs(state.songs, filter, deferredQuery),
    [state.songs, filter, deferredQuery],
  );

  return (
    <main className="library">
      <header className="library-bar">
        <input
          type="search"
          className="field library-search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          aria-label={LIBRARY_TEXT.search}
          placeholder={LIBRARY_TEXT.search}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoFocus
        />
        <div className="library-filters" role="group" aria-label={LIBRARY_TEXT.filters}>
          {LIBRARY_FILTERS.map((one) => (
            <button
              key={one}
              type="button"
              aria-pressed={filter === one}
              onClick={() => {
                setFilter(one);
              }}
            >
              {FILTER_LABELS[one]} <span className="library-count">{counts[one]}</span>
            </button>
          ))}
        </div>
      </header>

      {state.status === 'ready' && listed.length > 0 ? (
        <div className="library-songs panel">
          <ul className="library-list scroller">
            {listed.map((song) => (
              <SongRow
                key={song.trackUri}
                song={song}
                isOpen={Object.hasOwn(state.open, song.trackUri)}
                detail={state.open[song.trackUri] ?? null}
                open={open}
                close={close}
                act={act}
              />
            ))}
          </ul>
        </div>
      ) : (
        <Empty library={library} />
      )}

      <footer className="library-foot">
        <span>
          {state.status === 'ready' && countLine(listed.length, state.songs.length, state.more)}
        </span>
        <span>{LIBRARY_TEXT.source}</span>
      </footer>
    </main>
  );
}

/** In place of the list: it is being read, could not be, or has nothing to show. */
function Empty({ library: { state, reload } }: { library: LibraryBridge }) {
  if (state.status === 'failed') {
    return (
      <div className="library-empty panel" role="status">
        <p data-bad="true">{LIBRARY_TEXT.failed}</p>
        <button type="button" className="text-button" onClick={reload}>
          {LIBRARY_TEXT.retry}
        </button>
      </div>
    );
  }
  const text =
    state.status === 'loading'
      ? LIBRARY_TEXT.loading
      : state.songs.length === 0
        ? LIBRARY_TEXT.empty
        : LIBRARY_TEXT.noneListed;
  return (
    <div className="library-empty panel" role="status">
      <p>{text}</p>
    </div>
  );
}

interface SongRowProps {
  song: LibrarySong;
  isOpen: boolean;
  /** The song with its videos, once a row that is open has them. */
  detail: LibrarySongDetail | null;
  open: LibraryBridge['open'];
  close: LibraryBridge['close'];
  act: LibraryBridge['act'];
}

/** Memoized: a keystroke in the search draws only the rows that come or go. */
const SongRow = memo(function SongRow({ song, isOpen, detail, open, close, act }: SongRowProps) {
  const panelId = useId();
  const status = songStatus(song);
  return (
    <li className="library-song" data-open={isOpen}>
      <button
        type="button"
        className="library-row"
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        onClick={() => {
          if (isOpen) close(song.trackUri);
          else open(song.trackUri);
        }}
      >
        <span className="library-name">
          <span>{song.name}</span>
          {song.playing && <span className="library-tag">{LIBRARY_TEXT.playing}</span>}
        </span>
        <span>{song.artist}</span>
        {/* The title has it whole where the window is too narrow for it. */}
        <span className="library-status" data-tone={status.tone} title={status.text}>
          {status.text}
        </span>
      </button>
      {isOpen && (
        <div className="library-panel" id={panelId}>
          {detail === null ? (
            <p className="field-note">{LIBRARY_TEXT.loading}</p>
          ) : (
            <SongPanel song={detail} act={act} />
          )}
        </div>
      )}
    </li>
  );
});

interface SongPanelProps {
  song: LibrarySongDetail;
  act: LibraryBridge['act'];
}

/** A song's videos and choices. One action at a time: the next waits for the answer. */
function SongPanel({ song, act }: SongPanelProps) {
  const { trackUri } = song;
  const coverId = useId();
  const [busy, setBusy] = useState(false);
  /** Why the last action did nothing. */
  const [problem, setProblem] = useState<string | null>(null);

  const run = (request: () => Promise<LibraryAnswer>): Promise<LibraryAnswer> => {
    setBusy(true);
    setProblem(null);
    return act(trackUri, request).then((answer) => {
      setBusy(false);
      if (!answer.ok) setProblem(describeRefusal(answer.reason));
      return answer;
    });
  };

  return (
    <>
      {song.videos.length === 0 ? (
        <p className="field-note">{LIBRARY_TEXT.noVideos}</p>
      ) : (
        <>
          <p className="field-note library-source">{LIBRARY_TEXT.videosSource}</p>
          <ul className="library-videos">
            {song.videos.map((video) => (
              <VideoRow
                key={video.videoId}
                trackUri={trackUri}
                video={video}
                busy={busy}
                run={run}
              />
            ))}
          </ul>
        </>
      )}
      <PinForm trackUri={trackUri} busy={busy} run={run} />
      <p className="field-row">
        <input
          id={coverId}
          type="checkbox"
          checked={song.showsCover}
          disabled={busy}
          onChange={(event) => {
            const cover = event.target.checked;
            void run(() => window.vibes.setLibraryCover(trackUri, cover));
          }}
        />
        <label htmlFor={coverId}>{LIBRARY_TEXT.cover}</label>
      </p>
      {problem !== null && (
        <p className="field-note" data-bad="true" role="status">
          {problem}
        </p>
      )}
    </>
  );
}

interface VideoRowProps {
  trackUri: string;
  video: LibraryVideo;
  busy: boolean;
  run: (request: () => Promise<LibraryAnswer>) => Promise<LibraryAnswer>;
}

function VideoRow({ trackUri, video, busy, run }: VideoRowProps) {
  const { videoId, offset } = video;
  const actions = videoActions(video);
  return (
    <li className="library-video" data-standing={video.standing}>
      <div className="library-video-text">
        <span className="library-video-name">{videoName(video)}</span>
        <span className="library-video-facts">{videoFacts(video)}</span>
      </div>
      <div className="library-video-actions">
        {actions.use !== null && (
          <button
            type="button"
            className="text-button text-button-small"
            disabled={busy}
            onClick={() => {
              void run(() => window.vibes.pinInLibrary(trackUri, videoId));
            }}
          >
            {actions.use}
          </button>
        )}
        {actions.unpin && (
          <button
            type="button"
            className="text-button text-button-small"
            disabled={busy}
            onClick={() => {
              void run(() => window.vibes.unpinInLibrary(trackUri));
            }}
          >
            Unpin
          </button>
        )}
        <button
          type="button"
          className="text-button text-button-small"
          disabled={busy}
          onClick={() => {
            const turnedDown = actions.turnDown === 'Wrong video';
            void run(() => window.vibes.turnDownInLibrary(trackUri, videoId, turnedDown));
          }}
        >
          {actions.turnDown}
        </button>
        <button
          type="button"
          className="text-button text-button-small"
          onClick={() => {
            window.vibes.openOnYouTube(videoId);
          }}
        >
          Open on YouTube
        </button>
        <span className="library-offset">
          {/* Keyed by the value in force too: an answer puts it back into a field left edited. */}
          <SecondsField
            key={`${offset.origin} ${String(offset.seconds)}`}
            label={LIBRARY_TEXT.offset}
            title={LIBRARY_TEXT.offsetTitle}
            invalidTitle={SYNC_TEXT.offset.invalid}
            isAllowed={isOffsetSeconds}
            seconds={offset.origin === 'loose' ? null : offset.seconds}
            disabled={busy}
            onSet={(seconds) => {
              void run(() => window.vibes.setLibraryOffset(trackUri, videoId, seconds));
            }}
          />
          {offset.origin === 'user' && (
            <button
              type="button"
              className="text-button text-button-small"
              disabled={busy}
              title={SYNC_TEXT.reset.title}
              onClick={() => {
                void run(() => window.vibes.setLibraryOffset(trackUri, videoId, null));
              }}
            >
              {SYNC_TEXT.reset.label}
            </button>
          )}
        </span>
      </div>
    </li>
  );
}

interface PinFormProps {
  trackUri: string;
  busy: boolean;
  run: (request: () => Promise<LibraryAnswer>) => Promise<LibraryAnswer>;
}

/**
 * Paste a YouTube link (or a video id) and press Return, or "Pin", to pin that video to the song.
 * The text is checked here first, for an answer without a round trip; the main process checks it
 * again, and with a key asks YouTube whether the video can be played here.
 */
function PinForm({ trackUri, busy, run }: PinFormProps) {
  const [draft, setDraft] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  return (
    <form
      className="field-row"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const videoId = videoIdFromInput(draft);
        if (videoId === null) {
          setNote(describeRefusal('not-a-video'));
          return;
        }
        setNote(null);
        setChecking(true);
        void run(() => window.vibes.pinInLibrary(trackUri, videoId)).then((answer) => {
          setChecking(false);
          if (answer.ok) setDraft('');
        });
      }}
    >
      <input
        className="field field-wide"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setNote(null);
        }}
        readOnly={busy}
        aria-label={LIBRARY_TEXT.pin.label}
        aria-invalid={note !== null}
        placeholder={LIBRARY_TEXT.pin.placeholder}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
      />
      <button type="submit" className="text-button" disabled={busy || draft.trim() === ''}>
        Pin
      </button>
      {(note !== null || checking) && (
        <span className="field-note" data-bad={note !== null} role="status">
          {note ?? LIBRARY_TEXT.pin.checking}
        </span>
      )}
    </form>
  );
}
