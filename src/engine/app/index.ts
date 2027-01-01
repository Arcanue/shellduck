/**
 * App layer: wires the engine layers to a real terminal. `sudocade play`, `sudocade doctor` and (Phase 1)
 * the hub sit on top of it; nothing below imports it.
 *
 * - `play.ts`      the standalone runner: one game beside the sidebar strip (F2 opens the panel)
 * - `layout.ts`    viewport and sidebar split (pure)
 * - `sidebar.ts`   the sessions sidebar placeholder
 * - `caps.ts`      TerminalCaps → surface, input and measurement caps
 * - `seats.ts`     the seats of a quick local match (solo, or you against bots)
 * - `talk.ts`      what the opponent says, and when (table talk)
 * - `theme.ts`     the default duck theme
 * - `doctor.ts`    the `sudocade doctor` report (pure)
 * - `bench.ts`     the `--bench` meter and the headless bench
 *
 * May import every other engine layer (engine.md §2: app is the composition root).
 */

export { BENCH_DURATION_MS, BENCH_FPS, BENCH_WARMUP_MS, BENCH_HEADLESS_SIZE, createBenchMeter, headlessBenchCaps, percentile, processCpu, runHeadlessBench } from './bench.js';
export type { BenchMeter, BenchMeterOptions, BenchReport, CpuSample, HeadlessBenchOptions, Spread } from './bench.js';
export { inputCapsOf, measureUnicodeOf, surfaceCapsOf, wantsLook } from './caps.js';
export { DOCTOR_REPORT_VERSION, DOCTOR_WRAP, GLYPH_TIER_MEANING, TIER_MEANING, doctorReport, doctorTips, formatBenchLines, formatDoctorReport, hangingWrap } from './doctor.js';
export type { DoctorInputs, DoctorReport } from './doctor.js';
export { SIDEBAR_PANEL_MAX, SIDEBAR_PANEL_MIN, SIDEBAR_PANEL_SHARE, SIDEBAR_STRIP_COLS, playLayout, sidebarPanelCols } from './layout.js';
export type { PlayLayout, SidebarMode, SidebarSetting } from './layout.js';
export { ACTION_SIDEBAR, APP_KEYMAP, playGame, quantizerFor, randomSeed, routeAppEvent, signalExitCode } from './play.js';
export type { AppEventRoute, PlayGameOptions, PlayHandle, PlayOutcome, PlayRefusal } from './play.js';
export { BOT_LEVELS, DEFAULT_BOT_NAME, FALLBACK_BOT_LEVEL, LOCAL_OPPONENT, canSeatProvider, defaultSeats, providerSeatProblems, seatName, seatsFor } from './seats.js';
export type { DefaultSeatsOptions, OpponentChoice } from './seats.js';
export { SIDEBAR_EMPTY_TEXT, SIDEBAR_TITLE, SIDEBAR_TOGGLE_CHIP, drawSidebar, wrapWords } from './sidebar.js';
export { createTalker, tableFor, talkerFor, talkingSeat } from './talk.js';
export type { Table, TableOptions, Talker, TalkerOptions } from './talk.js';
export { createQuickChat, quickChatRows, type QuickChat } from './quick-chat.js';
export { DUCK_THEME, DUCK_THEME_TOKENS } from './theme.js';
