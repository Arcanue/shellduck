import { createContext, useContext } from 'react';
import type { SessionStatus } from '../core/status.js';

export interface AppState {
  /** True while the "Claude is done" alert covers the game: games must freeze. */
  paused: boolean;
  sessions: SessionStatus[];
}

export const AppContext = createContext<AppState>({ paused: false, sessions: [] });

export const usePaused = (): boolean => useContext(AppContext).paused;
export const useSessions = (): SessionStatus[] => useContext(AppContext).sessions;
