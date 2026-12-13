import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { PLAYER_HOST_ORIGIN } from '@shared/app-identity';
import {
  describePlayerError,
  envelope,
  parseHostEvent,
  type HostCommand,
  type HostStatus,
} from '@shared/player-protocol';

export interface PlayerError {
  code: number;
  message: string;
}

export interface PlayerHost {
  /** Put this on the <iframe> that shows the player host page. */
  frameRef: RefObject<HTMLIFrameElement | null>;
  /** True once the host page is running and listening. */
  ready: boolean;
  status: HostStatus | null;
  error: PlayerError | null;
  send: (command: HostCommand) => void;
}

/**
 * Talks to the player host page inside an iframe.
 *
 * The host runs YouTube's script, so it is treated as untrusted: a message is accepted only
 * if it comes from our frame, from the host's origin, and has exactly the expected shape.
 */
export function usePlayerHost(): PlayerHost {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<HostStatus | null>(null);
  const [error, setError] = useState<PlayerError | null>(null);

  const send = useCallback((command: HostCommand) => {
    frameRef.current?.contentWindow?.postMessage(envelope(command), PLAYER_HOST_ORIGIN);
  }, []);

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
          setError({ code: message.code, message: describePlayerError(message.code) });
          break;
      }
    };

    // The host announces itself when it starts. If it started before this listener existed,
    // asking again once the frame has loaded covers the gap.
    const onFrameLoad = () => {
      send({ type: 'hello' });
    };

    window.addEventListener('message', onMessage);
    frame?.addEventListener('load', onFrameLoad);
    send({ type: 'hello' });
    return () => {
      window.removeEventListener('message', onMessage);
      frame?.removeEventListener('load', onFrameLoad);
    };
  }, [send]);

  return { frameRef, ready, status, error, send };
}
