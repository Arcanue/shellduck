/** One question that is answered by typing: a title, the field, Save. Esc leaves it as it was. */

import { useState, type ReactElement } from 'react';

import { Box, h } from '../../../tui/index.js';
import { useHubUi } from './context.js';
import { Field, MenuButton, PondBackdrop, useArrows } from './kit.js';
import type { DuckLook } from '../scene/ducks.js';
import { DuckBackdrop, StageFrame } from './stage.js';

export interface TextPageProps {
  readonly title: string;
  readonly line?: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly maxLength: number;
  /** Takes the text, or says in a few words why not. */
  readonly onSave: (text: string) => string | undefined;
  /** Characters that may be typed (default: any). */
  readonly allow?: RegExp;
  /** The duck behind it (default: only the pond). */
  readonly look?: DuckLook;
}

export function TextPage(props: TextPageProps): ReactElement {
  const ui = useHubUi();
  const arrows = useArrows();
  const [draft, setDraft] = useState(props.value);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const save = (): void => {
    const why = props.onSave(draft.trim());
    if (why === undefined) ui.back();
    else {
      ui.cue('ui.error');
      setProblem(why);
    }
  };
  const type = (text: string): void => {
    setProblem(undefined);
    setDraft(props.allow === undefined ? text : [...text].filter((ch) => props.allow!.test(ch)).join(''));
  };
  const line = problem ?? props.line;
  return h(
    StageFrame,
    {
      title: props.title,
      ...(line !== undefined ? { line } : {}),
      ...(props.look !== undefined ? { look: props.look, backdrop: h(DuckBackdrop, { look: props.look }) } : { backdrop: h(PondBackdrop, { horizon: 0.5 }) }),
      hints: [{ chip: arrows.enter, label: 'Save', onPress: save }, { chip: 'Esc', label: 'Cancel', action: 'nav.back' }],
    },
    h(
      Box,
      { columnGap: 1, height: 3 },
      h(Field, { value: draft, onChange: type, onSubmit: save, maxLength: props.maxLength, autoFocus: true, focusId: 'text.field', width: Math.max(22, Math.min(34, props.maxLength + 6)), ...(props.placeholder !== undefined ? { placeholder: props.placeholder } : {}) }),
      h(MenuButton, { label: 'Save', primary: true, focusId: 'text.save', width: 14, onPress: save }),
    ),
  );
}
