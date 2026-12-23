/** Renders one part of the hub (a dialog, a card) without the shell around it. */

import type { ReactElement } from 'react';

import { h } from '../../../tui/index.js';
import { renderUi, type TestUi, type TestUiOptions } from '../../../tui/testing/render.js';
import { memoryDuckPort } from '../duck.js';
import { HubUiContext, type HubUi } from '../ui/context.js';

const nothing = (): void => undefined;

/** `ui` is what the part gets from the shell; what it does not need does nothing. */
export function renderPart(part: ReactElement, options: TestUiOptions = {}, ui: Partial<HubUi> = {}): TestUi & { rerender(next: ReactElement): void } {
  const size = { width: options.width ?? 80, height: options.height ?? 24 };
  const value: HubUi = { size, live: true, hour: 12, duck: memoryDuckPort({ name: 'Pip', level: 1, stage: 'Duckling', xp: 0, xpToNext: 60 }), cheering: false, tab: nothing, stepTab: nothing, enterPage: () => false, pageFocus: { current: undefined }, go: nothing, back: nothing, play: nothing, playNew: nothing, options: nothing, jump: nothing, help: nothing, hatch: nothing, quit: nothing, cue: nothing, resume: nothing, jumpUrgent: nothing, toggleMute: nothing, memory: new Map(), fields: { current: 0 }, ...ui };
  const wrap = (el: ReactElement): ReactElement => h(HubUiContext.Provider, { value }, el);
  const rendered = renderUi(wrap(part), options);
  return Object.assign(rendered, { rerender: (next: ReactElement) => rendered.render(wrap(next)) });
}
