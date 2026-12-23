/**
 * Engine contracts: the types and tiny pure helpers every engine layer, game and hub module codes
 * against. Nothing here does I/O or holds state; implementations live in the sibling directories
 * (`term/`, `input/`, `render/`, `loop/`, `game/`). See docs/architecture/engine.md.
 *
 * Changing a contract changes the API other builders depend on: keep changes additive, and bump
 * WRITER_PROTOCOL_VERSION or a game's `simAbi` where the comments say so.
 */

export * from './audio.js';
export * from './caps.js';
export * from './color.js';
export * from './controls-settings.js';
export * from './fixed.js';
export * from './game.js';
export * from './geometry.js';
export * from './glyph.js';
export * from './input.js';
export * from './keymap.js';
export * from './loop.js';
export * from './present.js';
export * from './provider.js';
export * from './registry.js';
export * from './rng.js';
export * from './surface.js';
export * from './talk.js';
export * from './terminal.js';
export * from './theme.js';
