/**
 * The library window's side of the bridge: asks for the list, keeps it up with the main
 * process's news, and carries out what the user does to a song. What is held, and how each
 * answer changes it, is in library-state.ts.
 */
import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { LibraryAnswer } from '@shared/library';
import { INITIAL_LIBRARY, reduceLibrary, type LibraryState } from './library-state';

const FAILED: LibraryAnswer = { ok: false, reason: 'failed' };

export interface Library {
  state: LibraryState;
  /** Ask for the list again: after it could not be read. */
  reload: () => void;
  /** Open a song's row, and ask for its videos. */
  open: (trackUri: string) => void;
  close: (trackUri: string) => void;
  /**
   * Carry out `request`, which is about `trackUri`, and take its answer into the list. Answers
   * with it, so that the row can say why nothing happened; a request that went wrong is `failed`.
   */
  act: (trackUri: string, request: () => Promise<LibraryAnswer>) => Promise<LibraryAnswer>;
}

export function useLibrary(): Library {
  const [state, dispatch] = useReducer(reduceLibrary, INITIAL_LIBRARY);
  /** Gone once the window is: an answer that arrives later goes nowhere. */
  const active = useRef(true);
  /** The list is being read; and whether news came meanwhile, so that it is read once more. */
  const reading = useRef({ now: false, stale: false });

  const act = useCallback<Library['act']>(async (trackUri, request) => {
    const answer = await request().catch(() => FAILED);
    if (active.current) dispatch({ type: 'answered', trackUri, answer });
    return answer;
  }, []);

  const reload = useCallback((): void => {
    if (reading.current.now) {
      reading.current.stale = true;
      return;
    }
    reading.current = { now: true, stale: false };
    dispatch({ type: 'asked' });
    // Asked each time: news can come while the list is on its way.
    const stale = (): boolean => reading.current.stale;
    void (async () => {
      // Read once more for as long as news came while it was read.
      do {
        reading.current.stale = false;
        const list = await window.vibes.getLibrary().catch(() => null);
        if (!active.current) break;
        dispatch(list === null ? { type: 'unreadable' } : { type: 'listed', list });
      } while (stale());
      reading.current.now = false;
    })();
  }, []);

  useEffect(() => {
    active.current = true;
    const stop = window.vibes.onLibraryChange(({ trackUri }) => {
      // A song that changed while the list is on its way may be in it as it was before.
      if (trackUri === null || reading.current.now) reload();
      if (trackUri !== null) void act(trackUri, () => window.vibes.getLibrarySong(trackUri));
    });
    reload();
    return () => {
      active.current = false;
      stop();
    };
  }, [act, reload]);

  const open = useCallback<Library['open']>(
    (trackUri) => {
      dispatch({ type: 'opened', trackUri });
      void act(trackUri, () => window.vibes.getLibrarySong(trackUri));
    },
    [act],
  );

  const close = useCallback<Library['close']>((trackUri) => {
    dispatch({ type: 'closed', trackUri });
  }, []);

  return { state, reload, open, close, act };
}
