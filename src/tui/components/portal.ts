/**
 * `Portal`: renders its children at the top of the UI tree instead of in place, so an overlay
 * (dialog, toast stack, palette) positioned `absolute` is placed relative to the whole screen
 * whatever its owner's position in the tree. Context (theme, focus) still flows through.
 */

import type { ReactNode } from 'react';

import { useUiEnv } from '../host/context.js';
import { reconciler } from '../host/reconciler.js';

/** Renders `children` as top-level children of the UI root. */
export function Portal(props: { readonly children?: ReactNode }): ReactNode {
  const env = useUiEnv();
  return reconciler.createPortal(props.children, env.portal, null, null);
}
