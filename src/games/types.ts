import type { ComponentType } from 'react';

export type Category = 'arcade' | 'board' | 'puzzle' | 'quick';

export const CATEGORY_LABELS: Record<Category, string> = {
  arcade: 'Arcade',
  board: 'Board · versus',
  puzzle: 'Puzzles',
  quick: 'Quick · versus',
};

export interface GameProps {
  /** Return to the main menu. Call on `q` / esc from the game's own start or result screen. */
  onExit: () => void;
}

export interface GameDef {
  id: string;
  title: string;
  /** One single-width glyph. */
  icon: string;
  /** Hex color used for the game's accent in the menu. */
  color: string;
  category: Category;
  /** One line shown in the menu list. */
  tagline: string;
  /** 1–3 sentences shown in the menu preview. */
  description: string;
  /** Short controls summary for the menu preview. */
  controls: string;
  /** Played against an opponent (the local bot, or a real Claude model in the direct legacy CLI). */
  vsClaude: boolean;
  component: ComponentType<GameProps>;
}
