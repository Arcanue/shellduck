/**
 * The visual test harness: run the real app in a pseudo-terminal that impersonates a chosen
 * terminal, see what it drew, check it restored the terminal. Test-only code: nothing in the
 * shipped app imports this. Usage and the recording format: scripts/harness/README.md.
 */

export { findChrome, htmlSizeHint, htmlToPng, type ShotOptions, type ShotResult } from './chrome.js';
export {
  HarnessAssertionError,
  compareRegions,
  diffLines,
  expectNoViolations,
  expectRegion,
  expectRestored,
  expectSameRegion,
  expectText,
  type RegionDiff,
} from './expect.js';
export { DEFAULT_PALETTE, blockRects, htmlPageSize, paletteColor, screenToHtml, type HtmlOptions } from './html.js';
export { ModeTracker, RESTORE_MODES, modeIsDefault, trackModes, type ModeState, type SgrState } from './modes.js';
export { HARNESS_DIR, PTYRUN_PATH, REPO_ROOT, ptySupported, pythonCommand } from './paths.js';
export {
  HarnessTimeoutError,
  PtySession,
  TERMINAL_PROFILES,
  dslQuote,
  frameText,
  ptyrunArgs,
  spawnPty,
  type ClickOptions,
  type PtyOptions,
  type TerminalProfileName,
  type WaitOptions,
} from './pty.js';
export {
  BURST_GAP_MS,
  RECORDING_VERSION,
  allIndexesOf,
  eventsOf,
  exitOf,
  findFrames,
  formatStats,
  indexOfBytes,
  parseEvent,
  parseRecording,
  recordingFromEvents,
  recordingStats,
  streamBytes,
  type BytesEvent,
  type ExitEvent,
  type Frame,
  type FrameMethod,
  type MarkEvent,
  type Recording,
  type RecordingEvent,
  type RecordingStats,
  type StartEvent,
  type ViolationEvent,
} from './recording.js';
export { formatReplayPoint, parseReplayPoint, replay, replayMarks, resolveReplayPoint, type ReplayPoint } from './replay.js';
export { checkRestore, escapeBytes, type RestoreOptions, type RestoreReport } from './restore.js';
export { formatRunSummary, runScenario, safeName, type RunOptions, type RunResult } from './run.js';
export { HeadlessScreen, ScreenSnapshot, type CellColor, type HeadlessScreenOptions, type ScreenCell } from './screen.js';
