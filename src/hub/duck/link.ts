/**
 * The agent link: what the duck does when a Claude or Codex session changes state (research 04
 * §6.9), and the Prompt Return bonus.
 *
 * - A session starts to need you (permission or input): the duck perks up and says who is
 *   waiting; the time of the alert is remembered for that session.
 * - A session finishes: the duck cheers and says who is done.
 * - A session stops with an error: the duck frets.
 * - A reaction lasts REACTION_MS, or until its session leaves the state it was about. The steady
 *   signs (`!`, `✓`) stay the shell's, from the session counts, as before.
 * - **Prompt Return.** A jump to a session that works (`JumpEvent` 'finished', `result.ok`) within
 *   60 s of that session's needs-you alert pays 5 XP (rules.ts `promptReturn`). Once per alert: the
 *   alert is used up by the jump, and it is also over when the session stops needing you. A session
 *   that already needed you when the hub started raised no alert here, so it pays nothing.
 */

import type { JumpEvent, SessionChange, SessionRegistry, SessionView } from '../contracts/index.js';
import { needsYou, projectName } from '../contracts/index.js';
import type { DuckProgress, DuckReaction } from './progress.js';

/** How long the duck holds a reaction. */
export const REACTION_MS = 8_000;

/** What the link needs. */
export interface DuckLinkDeps {
  readonly registry: Pick<SessionRegistry, 'subscribe' | 'list'> & { onJump?(listener: (event: JumpEvent) => void): () => void };
  readonly progress: Pick<DuckProgress, 'promptReturn' | 'setReaction'>;
  /** Epoch ms. */
  readonly now: () => number;
  /** Runs `fn` after `ms`; returns the cancel function (default: an unref'd timer). */
  readonly later?: (fn: () => void, ms: number) => () => void;
}

/** The running link. */
export interface DuckLink {
  /** Needs-you alerts still open: session key → when the alert was raised. */
  alerts(): ReadonlyMap<string, number>;
  dispose(): void;
}

/** The line and kind for a session that just changed state, if the duck reacts to it. */
export function reactionFor(view: SessionView, kind: DuckReaction['kind']): DuckReaction {
  const project = projectName(view.record.cwd);
  // Said on My Duck, in the line under its name.
  const line = kind === 'needs-you' ? `${project} is waiting on you. J hops over.` : kind === 'done' ? `${project} finished. Take a bow, then a look.` : `${project} tripped. Sessions knows more.`;
  return { kind, key: view.key, project, line };
}

const RANK: Readonly<Record<DuckReaction['kind'], number>> = { 'needs-you': 3, error: 2, done: 1 };

/** True while `view` is still in the state `reaction` is about. */
function stillTrue(reaction: DuckReaction, view: SessionView | undefined): boolean {
  if (view === undefined) return false;
  if (reaction.kind === 'needs-you') return needsYou(view.shown);
  return reaction.kind === 'done' ? view.shown === 'done' : view.shown === 'error';
}

/** Connects the duck to the session registry. */
export function createDuckLink(deps: DuckLinkDeps): DuckLink {
  const later =
    deps.later ??
    ((fn: () => void, ms: number): (() => void) => {
      const t = setTimeout(fn, ms);
      (t as { unref?: () => void }).unref?.();
      return () => clearTimeout(t);
    });
  const alertAt = new Map<string, number>();
  let previous = new Map<string, SessionView['shown']>(deps.registry.list().map((v) => [v.key, v.shown]));
  let showing: DuckReaction | undefined;
  let cancel: (() => void) | undefined;

  const show = (reaction: DuckReaction | undefined): void => {
    cancel?.();
    cancel = undefined;
    showing = reaction;
    deps.progress.setReaction(reaction);
    if (reaction !== undefined) {
      cancel = later(() => {
        cancel = undefined;
        if (showing === reaction) show(undefined);
      }, REACTION_MS);
    }
  };

  const onChange = (change: SessionChange): void => {
    const now = deps.now();
    const views = deps.registry.list();
    const byKey = new Map(views.map((v) => [v.key, v]));
    let next: DuckReaction | undefined;
    const offer = (r: DuckReaction): void => {
      if (next === undefined || RANK[r.kind] > RANK[next.kind]) next = r;
    };
    for (const key of change.alerts) {
      const v = byKey.get(key);
      if (v === undefined) continue;
      if (needsYou(v.shown)) {
        alertAt.set(key, now);
        offer(reactionFor(v, 'needs-you'));
      } else if (v.shown === 'error') offer(reactionFor(v, 'error'));
    }
    for (const v of views) {
      const before = previous.get(v.key);
      if (v.shown === 'done' && before !== undefined && before !== 'done' && !v.seen) offer(reactionFor(v, 'done'));
    }
    // An alert is over once its session stops needing you: a later jump is no Prompt Return.
    for (const key of [...alertAt.keys()]) {
      const v = byKey.get(key);
      if (v === undefined || !needsYou(v.shown)) alertAt.delete(key);
    }
    previous = new Map(views.map((v) => [v.key, v.shown]));
    if (next !== undefined) show(next);
    else if (showing !== undefined && !stillTrue(showing, byKey.get(showing.key))) show(undefined);
  };

  const offChange = deps.registry.subscribe(onChange);
  const offJump = deps.registry.onJump?.((event) => {
    if (event.type !== 'finished' || !event.result.ok) return;
    const at = alertAt.get(event.key);
    if (at === undefined) return;
    // Used up whether it pays or not: one alert, one chance.
    alertAt.delete(event.key);
    const view = deps.registry.list().find((v) => v.key === event.key);
    deps.progress.promptReturn(at, deps.now(), view !== undefined ? projectName(view.record.cwd) : undefined);
    if (showing !== undefined && showing.key === event.key && showing.kind === 'needs-you') show(undefined);
  });

  return {
    alerts: () => alertAt,
    dispose() {
      offChange();
      offJump?.();
      cancel?.();
      cancel = undefined;
    },
  };
}
