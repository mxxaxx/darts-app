// Joins the camera scorer, live video and voice caller to a game.
import type { ComponentChildren } from "preact";
import type { GameState } from "../supabase/functions/game/engine.ts";
import type { Game } from "./api";
import type { CallerEvent } from "./events";
import type { LiveGame } from "./useGame";

export interface Media { announce: (e: CallerEvent) => void; settings: ComponentChildren }
export function useMedia(_row: Game, _s: GameState, _me: string, _live: LiveGame): Media {
  return { announce: () => {}, settings: null };
}
export function MediaView(_: { m: Media; my: boolean }) { return null; }
