/** The demo's place on screen, told to the host. */

import { useEffect, useRef } from 'react';

import type { Rect } from '../../../engine/contracts/index.js';

/** Tells the host where the preview is, and that it is gone on unmount. */
export function usePreviewCommand(send: (gameId: string | undefined, rect: Rect | undefined) => void, gameId: string | undefined, rect: Rect | undefined): void {
  const sendRef = useRef(send);
  sendRef.current = send;
  const key = gameId === undefined || rect === undefined ? '' : `${gameId}@${rect.x},${rect.y},${rect.width},${rect.height}`;
  useEffect(() => {
    if (key === '') return;
    sendRef.current(gameId, rect);
  }, [key]);
  useEffect(() => () => sendRef.current(undefined, undefined), []);
}
