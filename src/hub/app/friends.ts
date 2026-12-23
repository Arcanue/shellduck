/** Words for friends on the same Wi-Fi, shared by the Friends pages and the table. */

import { cleanUntrustedText, type ColorRef, type LanFriendView, type LanSnapshot } from '../contracts/index.js';
import { longAge } from './format.js';
import { useServices, useTicker } from './hooks.js';

/** A name from another computer, safe to print: no controls, at most 24 code points, never empty. */
export function nameOf(text: string): string {
  const clean = cleanUntrustedText(text, 24);
  return clean === '' ? 'Somebody' : clean;
}

/** "4:05" for a time left in ms. */
export function clockText(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** What a friend is doing, in a word or two. */
export function friendState(f: LanFriendView, now: number): string {
  if (!f.online) return f.lastSeenAt === null ? 'not online' : `seen ${longAge(now - f.lastSeenAt)}`;
  if (f.waiting) return 'not answering';
  if (f.table === undefined) return 'online';
  return f.table.playing ? 'playing' : f.table.open ? 'hosting' : 'table full';
}

/** "2 wins, 1 loss, 0 draws". */
export function recordText(r: NonNullable<LanFriendView['record']>): string {
  const n = (k: number, one: string, many: string): string => `${k} ${k === 1 ? one : many}`;
  return `${n(r.wins, 'win', 'wins')}, ${n(r.losses, 'loss', 'losses')}, ${n(r.draws, 'draw', 'draws')}`;
}

export type LanNotice = NonNullable<LanSnapshot['notice']>;
export const NOTICE_TONE: Readonly<Record<LanNotice['tone'], ColorRef>> = { info: 'text.secondary', success: 'status.success', error: 'status.warning' };

/** The service's latest line ("Pip left the table.") while it is news: for `ms`. */
export function useNotice(snap: LanSnapshot, ms: number): LanNotice | undefined {
  const now = useServices().now();
  const news = snap.notice !== undefined && now - snap.notice.at < ms ? snap.notice : undefined;
  useTicker(1000, news !== undefined);
  return news;
}

/** A friend hosts a table with a free seat. */
export const canSit = (f: LanFriendView): boolean => f.online && f.table?.open === true;
