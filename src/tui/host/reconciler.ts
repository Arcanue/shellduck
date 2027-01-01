/**
 * The react-reconciler 0.34 host config: React's mutations become UiNode tree edits, and every
 * edit tells the root what it damaged and whether layout must run again.
 *
 * Scheduling: a ConcurrentRoot where every update outside a transition is a discrete (sync-lane)
 * update. A burst of `setState` calls in one task commits once, in a microtask, and the host's
 * `dispatch`, `render` and `paint` flush pending work synchronously, so a key press is committed,
 * laid out and painted in the same turn (input beats animation: report 03 §4.0).
 */

import { createContext } from 'react';
import createReconciler, { type HostConfig } from 'react-reconciler';

import type { HostElementType } from '../../hub/contracts/index.js';
import { KIND_OF_TYPE, UiNode, type AnyProps } from './node.js';
import { MeasureMode } from './yoga.js';

/** What the host config needs from the root that owns a container. */
export interface HostRoot {
  readonly container: UiNode;
  /** A node was created (before it is attached). */
  created(node: UiNode): void;
  /**
   * A node got new props (every element of a re-rendered component does). `repaint`: its look
   * changed for a reason that is not in the props (hidden or shown again).
   */
  updated(node: UiNode, prev: AnyProps, repaint?: boolean): void;
  /** A text node's content (or a span's style) changed. */
  textChanged(owner: UiNode): void;
  /** A subtree is about to be detached (its old area must repaint). */
  removing(node: UiNode): void;
  /** A node was attached somewhere. */
  attached(node: UiNode): void;
  /** commitMount: autoFocus and focus scopes. */
  mounted(node: UiNode): void;
  /** A commit finished. */
  committed(): void;
  /** Text measurement for yoga (text, loose and input nodes). */
  measure(node: UiNode, width: number, widthMode: MeasureMode): { width: number; height: number };
}

interface HostContext {
  readonly inText: boolean;
}

// react-reconciler/constants values (0.34). The subpath has no package "exports" entry, so importing
// it breaks plain Node ESM; the values are part of the reconciler's stable host-config API.
/** Root tag for createContainer. */
export const ConcurrentRoot = 1;
const NoEventPriority = 0;
const DiscreteEventPriority = 2;
const DefaultEventPriority = 32;

const OUTSIDE_TEXT: HostContext = Object.freeze({ inText: false });
const INSIDE_TEXT: HostContext = Object.freeze({ inText: true });

let currentPriority: number = NoEventPriority;
/** Depth of `deferred` calls: only there do updates get the default (scheduled) lane. */
let deferring = 0;

/** The node that owns layout for `node`'s text (bumped and re-measured when it changes). */
function noteTextChange(root: HostRoot, node: UiNode): void {
  const owner = node.textOwner();
  if (owner !== undefined) root.textChanged(owner);
}

function attachMeasure(root: HostRoot, node: UiNode): void {
  if (node.kind === 'text' || node.kind === 'loose' || node.kind === 'input') {
    node.yoga!.setMeasureFunc((width, widthMode) => root.measure(node, width, widthMode));
  }
}

function insertChild(root: HostRoot, parent: UiNode, child: UiNode, before: UiNode | null): void {
  parent.insert(child, before);
  if (child.kind === 'raw' || child.kind === 'span') noteTextChange(root, parent);
  root.attached(child);
}

function removeChild(root: HostRoot, parent: UiNode, child: UiNode): void {
  root.removing(child);
  const wasText = child.kind === 'raw' || child.kind === 'span';
  parent.remove(child, true);
  if (wasText) noteTextChange(root, parent);
}

type Config = HostConfig<
  HostElementType,
  AnyProps,
  HostRoot,
  UiNode,
  UiNode,
  never,
  never,
  never,
  never,
  UiNode,
  HostContext,
  never,
  ReturnType<typeof setTimeout>,
  -1,
  null,
  null,
  null,
  never,
  never,
  never
>;

const hostConfig: Config = {
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  isPrimaryRenderer: false,
  warnsIfNotActing: false,
  rendererVersion: '0.1.0',
  rendererPackageName: 'sudocade-tui',
  extraDevToolsConfig: null,
  supportsMicrotasks: true,
  scheduleMicrotask: (fn) => queueMicrotask(fn as () => void),
  scheduleTimeout: (fn, delay) => setTimeout(fn, delay),
  cancelTimeout: (id) => clearTimeout(id),
  noTimeout: -1,
  bindToConsole: (method, args) => (console as unknown as Record<string, (...a: unknown[]) => void>)[method]!.bind(console, ...args),

  getRootHostContext: () => OUTSIDE_TEXT,
  getChildHostContext: (parent, type) => (type === 'sudocade-text' ? INSIDE_TEXT : parent.inText ? INSIDE_TEXT : OUTSIDE_TEXT),

  createInstance(type, props, root, hostContext) {
    const kind = KIND_OF_TYPE[type];
    if (kind === undefined) throw new Error(`Unknown host element <${String(type)}>`);
    if (hostContext.inText && type !== 'sudocade-text') throw new Error(`<${type}> cannot be placed inside <sudocade-text>; put text inside boxes, not boxes inside text`);
    const node = new UiNode(hostContext.inText ? 'span' : kind, type, props);
    creatorRoot.set(node, root);
    attachMeasure(root, node);
    root.created(node);
    return node;
  },
  createTextInstance(text, root, hostContext) {
    const node = hostContext.inText ? new UiNode('raw', '#text', {}, text) : new UiNode('loose', '#text', {}, text);
    creatorRoot.set(node, root);
    attachMeasure(root, node);
    root.created(node);
    return node;
  },
  appendInitialChild(parent, child) {
    parent.insert(child, null);
    if (child.kind === 'raw' || child.kind === 'span') noteTextChange(rootOf(parent), parent);
  },
  finalizeInitialChildren: (_node, _type, props) => props.autoFocus === true || props.focusScope === true,
  shouldSetTextContent: () => false,
  getPublicInstance: (node) => node,
  prepareForCommit: () => null,
  resetAfterCommit: (root) => root.committed(),
  preparePortalMount: () => undefined,
  getInstanceFromNode: () => null,
  beforeActiveInstanceBlur: () => undefined,
  afterActiveInstanceBlur: () => undefined,
  prepareScopeUpdate: () => undefined,
  getInstanceFromScope: () => null,
  detachDeletedInstance: () => undefined,

  appendChild: (parent, child) => insertChild(rootOf(parent), parent, child, null),
  appendChildToContainer: (root, child) => insertChild(root, root.container, child, null),
  insertBefore: (parent, child, before) => insertChild(rootOf(parent), parent, child, before as UiNode),
  insertInContainerBefore: (root, child, before) => insertChild(root, root.container, child, before as UiNode),
  removeChild: (parent, child) => removeChild(rootOf(parent), parent, child as UiNode),
  removeChildFromContainer: (root, child) => removeChild(root, root.container, child as UiNode),
  clearContainer(root) {
    for (const c of [...root.container.children]) removeChild(root, root.container, c);
  },
  resetTextContent: () => undefined,
  commitTextUpdate(node, _old, text) {
    node.text = text;
    noteTextChange(rootOf(node), node);
  },
  commitMount: (node) => rootOf(node).mounted(node),
  commitUpdate(node, _type, prev, next) {
    node.props = next;
    rootOf(node).updated(node, prev);
  },
  hideInstance(node) {
    node.hidden = true;
    rootOf(node).updated(node, node.props, true);
    if (node.kind === 'span') noteTextChange(rootOf(node), node);
  },
  unhideInstance(node) {
    node.hidden = false;
    rootOf(node).updated(node, node.props, true);
    if (node.kind === 'span') noteTextChange(rootOf(node), node);
  },
  hideTextInstance(node) {
    node.hidden = true;
    noteTextChange(rootOf(node), node);
  },
  unhideTextInstance(node, text) {
    node.hidden = false;
    node.text = text;
    noteTextChange(rootOf(node), node);
  },

  NotPendingTransition: null,
  HostTransitionContext: createContext<null>(null) as never,
  setCurrentUpdatePriority: (p) => {
    currentPriority = p;
  },
  getCurrentUpdatePriority: () => currentPriority,
  // Every update is discrete (sync lane: the root flushes it before the next paint), including
  // those React schedules from passive effects at default priority, so a frame never shows a
  // half-applied state and tests need no act(). `deferred` opts out; transitions keep their lanes.
  resolveUpdatePriority: () => (deferring > 0 ? DefaultEventPriority : currentPriority > DefaultEventPriority ? currentPriority : DiscreteEventPriority),
  resetFormInstance: () => undefined,
  requestPostPaintCallback: () => undefined,
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent: () => undefined,
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1.1,
  maySuspendCommit: () => false,
  maySuspendCommitOnUpdate: () => false,
  maySuspendCommitInSyncRender: () => false,
  preloadInstance: () => true,
  startSuspendingCommit: () => undefined as never,
  suspendInstance: () => undefined,
  suspendOnActiveViewTransition: () => undefined,
  waitForCommitToBeReady: () => null,
  getSuspendedCommitReason: () => null,
};

// Every node remembers the root that created it (React passes the container to the create calls
// only; mutations get the node alone).
const creatorRoot = new WeakMap<UiNode, HostRoot>();

function rootOf(node: UiNode): HostRoot {
  const root = creatorRoot.get(node);
  if (root === undefined) throw new Error('UI node was not created by a UI root');
  return root;
}

/** The reconciler instance shared by every UI root. */
export const reconciler = createReconciler(hostConfig);

/** Runs `fn` as a discrete event (its updates are sync-lane) and returns its result. */
export function discrete<T>(fn: () => T): T {
  const previous = currentPriority;
  currentPriority = DiscreteEventPriority;
  try {
    return fn();
  } finally {
    currentPriority = previous;
  }
}

/** Runs `fn` with default (non-urgent) priority, e.g. for bulk background updates. */
export function deferred<T>(fn: () => T): T {
  deferring++;
  try {
    return fn();
  } finally {
    deferring--;
  }
}
