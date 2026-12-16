import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { PLAYER_HOST_ORIGIN } from '@shared/app-identity';
import {
  describePlayerError,
  commandEnvelope,
  parseHostEvent,
  type HostStatus,
  type NumberedCommand,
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
  /** The last status, for what the window shows. The sync lock uses `onStatus` instead. */
  status: HostStatus | null;
  /** The quality YouTube chose for the video, in its own words; null until it has said. */
  quality: string | null;
  /**
   * The last error the player reported for the video it was last told to load. Null before
   * any error, and again from the next `load` or `stop`: an error belongs to one video.
   */
  error: PlayerError | null;
  /**
   * Posts a command with the number it was given: the sync lock numbers its commands, and
   * statuses with a lower `seq` were read before it (src/shared/player-protocol.ts).
   */
  send: (command: NumberedCommand) => void;
  /**
   * Calls `listener` with every status the host reports, one by one and in the order they came,
   * straight from the message handler. React state may merge two statuses that come close
   * together into one render; the sync lock must see each. Returns a function that stops
   * listening.
   */
  onStatus: (listener: (status: HostStatus) => void) => () => void;
}

/**
 * Talks to the player host page inside an iframe.
 *
 * The host runs YouTube's script, so it is treated as untrusted: a message is accepted only
 * if it comes from our frame, from the host's origin, and has exactly the expected shape.
 *
 * The host's error event does not say which video failed, so every command goes through `send`,
 * which remembers the last video it asked for, and each error is pinned on that video.
 *
 * `controls`: whether the player shows YouTube's own. It cannot change during the component's
 * life, because the player is created with it (Root.tsx starts the app again instead).
 */
export function usePlayerHost(controls: boolean): PlayerHost {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const loadedRef = useRef<string | null>(null);
  const [statusListeners] = useState(() => new Set<(status: HostStatus) => void>());
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<HostStatus | null>(null);
  const [quality, setQuality] = useState<string | null>(null);
  const [error, setError] = useState<PlayerError | null>(null);

  const post = useCallback((numbered: NumberedCommand) => {
    frameRef.current?.contentWindow?.postMessage(commandEnvelope(numbered), PLAYER_HOST_ORIGIN);
  }, []);

  const send = useCallback(
    (numbered: NumberedCommand) => {
      const { command } = numbered;
      if (command.type === 'load' || command.type === 'stop') {
        loadedRef.current = command.type === 'load' ? command.videoId : null;
        setError(null);
        setQuality(null);
      }
      post(numbered);
    },
    [post],
  );

  const onStatus = useCallback(
    (listener: (status: HostStatus) => void) => {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
    [statusListeners],
  );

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
          for (const listener of statusListeners) listener(message.status);
          setStatus(message.status);
          break;
        case 'quality':
          setQuality(message.quality);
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

    // The host is ready once it has had this and answered. It is sent now, in case the page is
    // already there, and when the page has loaded. (A handshake, not a command for the player: it
    // is numbered 0 and goes straight out.)
    const onFrameLoad = () => {
      post({ seq: 0, command: { type: 'hello', controls } });
    };

    window.addEventListener('message', onMessage);
    frame?.addEventListener('load', onFrameLoad);
    onFrameLoad();
    return () => {
      window.removeEventListener('message', onMessage);
      frame?.removeEventListener('load', onFrameLoad);
    };
  }, [controls, post, statusListeners]);

  return { frameRef, ready, status, quality, error, send, onStatus };
}
