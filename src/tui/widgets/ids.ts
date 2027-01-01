/** Focus ids for widgets: the caller's, or a stable generated one. */

import { useId } from 'react';

/** `focusId` when given, else a stable id unique within the root. */
export function useFocusId(focusId: string | undefined): string {
  const generated = useId();
  return focusId ?? `sudocade${generated}`;
}
