/**
 * Renders the whole shell offscreen with fake services, for unit tests: `renderShell('games',
 * { width: 120, height: 36 })` gives the test UI (keys, clicks, text), the fake services and the
 * fake host's command log. Keymaps are the engine defaults plus the shell's, like the real host.
 */

import { DEFAULT_KEYMAPS } from '../../../engine/input/index.js';
import type { ColorDepth, GlyphTier } from '../../../engine/contracts/index.js';
import type { HubCommand, SectionId } from '../../contracts/index.js';
import { h } from '../../../tui/index.js';
import { renderUi, type TestUi } from '../../../tui/testing/render.js';
import { HubShell, SHELL_KEYMAPS, type HubShellProps } from '../shell.js';
import { connectFakeHost, type FakeServices, type FakeServicesOptions } from './fakes.js';
import { shellStory, storySetup } from './story.js';

export interface RenderShellOptions {
  readonly width?: number;
  readonly height?: number;
  readonly tier?: GlyphTier;
  readonly colorDepth?: ColorDepth;
  readonly reducedMotion?: boolean;
  /** Start on a page: the section, then the path inside it ('games/game/snake', 'settings/look'). */
  readonly at?: string;
  /** Extra fake-service options merged over the story's. */
  readonly services?: FakeServicesOptions;
  /** Extra shell props. */
  readonly props?: Partial<HubShellProps>;
  /** Jumps resolve on the next microtask instead of at once. */
  readonly asyncJumps?: boolean;
}

/** A rendered shell. */
export interface RenderedShell {
  readonly ui: TestUi;
  readonly services: FakeServices;
  readonly props: HubShellProps;
  /** Every command the shell (or anyone) sent on the bus. */
  readonly commands: readonly HubCommand[];
  /** Commands of one type. */
  sent<T extends HubCommand['type']>(type: T): Extract<HubCommand, { type: T }>[];
  /** Whether the overlay-open callback last said open. */
  readonly overlayOpen: boolean;
  /** The screen text (paints first). */
  text(): string;
  /** Screen rows (paints first, so updates from outside React, such as registry changes, show). */
  lines(): string[];
  /** The first cell showing `needle` (paints first). */
  find(needle: string): { readonly x: number; readonly y: number } | undefined;
  /** Unmounts and disconnects the fake host. */
  done(): void;
}

/** Renders the story `name` (see story.ts) at a size. */
export function renderShell(name: string, options: RenderShellOptions = {}): RenderedShell {
  const story = shellStory(name);
  const { services, props: storyProps } = storySetup(story, options.services ?? {});
  const host = connectFakeHost(services, options.asyncJumps === true ? { asyncJumps: true } : {});
  let overlayOpen = false;
  const [section, ...path] = (options.at ?? '').split('/').filter((p) => p !== '');
  const props: HubShellProps = { ...storyProps, ...(section !== undefined ? { section: section as SectionId, path } : {}), ...options.props, onOverlayChange: (open) => void (overlayOpen = open) };
  const ui = renderUi(h(HubShell, props), {
    width: options.width ?? 120,
    height: options.height ?? 36,
    keymaps: [...DEFAULT_KEYMAPS, ...SHELL_KEYMAPS],
    now: services.now,
    ...(options.tier !== undefined ? { tier: options.tier } : {}),
    ...(options.colorDepth !== undefined ? { colorDepth: options.colorDepth } : {}),
    ...(options.reducedMotion !== undefined ? { reducedMotion: options.reducedMotion } : {}),
  });
  story.after?.(services);
  return {
    ui,
    services,
    props,
    get commands() {
      return host.commands;
    },
    sent: <T extends HubCommand['type']>(type: T) => host.commands.filter((c): c is Extract<HubCommand, { type: T }> => c.type === type),
    get overlayOpen() {
      return overlayOpen;
    },
    text: () => ui.text(),
    lines: () => {
      ui.paint();
      return ui.lines();
    },
    find: (needle) => {
      ui.paint();
      return ui.find(needle);
    },
    done() {
      ui.unmount();
      host.disconnect();
    },
  };
}
