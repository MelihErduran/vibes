import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { PLAYER_HOST_ORIGIN } from '@shared/app-identity';
import {
  describePlayerError,
  commandEnvelope,
  parseHostEvent,
  type HostCommand,
  type HostStatus,
} from '@shared/player-protocol';
import type { PlayerFault } from './stage-plan';

export interface PlayerError extends PlayerFault {
  message: string;
}

export interface PlayerHost {
  /** Put this on the <iframe> that shows the player host page. */
  frameRef: RefObject<HTMLIFrameElement | null>;
  /** True once the host page is running and listening. */
  ready: boolean;
  status: HostStatus | null;
  /**
   * The last error the player reported for the video it was last told to load. Null before
   * any error, and again from the next `load` or `stop`: an error belongs to one video.
   */
  error: PlayerError | null;
  /** Sends a command and returns its number: statuses with a lower `seq` were read before it. */
  send: (command: HostCommand) => number;
  /**
   * The video the host was last told to load: null before the first load and after a `stop`.
   * For effects and event handlers; it is not state, so reading it does not re-render.
   */
  loadedVideo: () => string | null;
}

/**
 * Talks to the player host page inside an iframe.
 *
 * The host runs YouTube's script, so it is treated as untrusted: a message is accepted only
 * if it comes from our frame, from the host's origin, and has exactly the expected shape.
 *
 * The host's error event does not say which video failed, so every command goes through `send`,
 * which remembers the last video it asked for, and each error is pinned on that video.
 */
export function usePlayerHost(): PlayerHost {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const loadedRef = useRef<string | null>(null);
  const seqRef = useRef(0);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<HostStatus | null>(null);
  const [error, setError] = useState<PlayerError | null>(null);

  const post = useCallback((command: HostCommand, seq: number) => {
    frameRef.current?.contentWindow?.postMessage(
      commandEnvelope({ seq, command }),
      PLAYER_HOST_ORIGIN,
    );
  }, []);

  const send = useCallback(
    (command: HostCommand) => {
      if (command.type === 'load' || command.type === 'stop') {
        loadedRef.current = command.type === 'load' ? command.videoId : null;
        setError(null);
      }
      seqRef.current += 1;
      post(command, seqRef.current);
      return seqRef.current;
    },
    [post],
  );

  const loadedVideo = useCallback(() => loadedRef.current, []);

  useEffect(() => {
    const frame = frameRef.current;

    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== PLAYER_HOST_ORIGIN || event.source !== frame?.contentWindow) return;
      const message = parseHostEvent(event.data);
      if (!message) return;
      switch (message.type) {
        case 'ready':
          setReady(true);
          break;
        case 'status':
          setStatus(message.status);
          break;
        case 'error':
          setError({
            code: message.code,
            message: describePlayerError(message.code),
            videoId: loadedRef.current,
          });
          break;
      }
    };

    // The host announces itself when it starts. If it started before this listener existed,
    // asking again once the frame has loaded covers the gap. (A handshake, not a command for
    // the player, so it goes straight out.)
    const onFrameLoad = () => {
      post({ type: 'hello' }, 0);
    };

    window.addEventListener('message', onMessage);
    frame?.addEventListener('load', onFrameLoad);
    post({ type: 'hello' }, 0);
    return () => {
      window.removeEventListener('message', onMessage);
      frame?.removeEventListener('load', onFrameLoad);
    };
  }, [post]);

  return { frameRef, ready, status, error, send, loadedVideo };
}
