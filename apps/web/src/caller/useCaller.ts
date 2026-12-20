import type { GameState } from "@knurl/rules";
import { useCallback, useEffect, useRef, useState } from "react";
import { callsFor } from "./calls";
import { english } from "./phrasebook";
import { hush, speak, speechAvailable } from "./speech";

export interface CallerSettings {
  enabled: boolean;
  /** Also say what a player requires when they start a visit on a finish. */
  finishes: boolean;
}

const KEY = "knurl.caller";
const OFF: CallerSettings = { enabled: false, finishes: true };

function load(): CallerSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<CallerSettings> | null;
    return { enabled: saved?.enabled === true, finishes: saved?.finishes !== false };
  } catch {
    return OFF;
  }
}

/**
 * The score caller on the TV: off until switched on (browsers only play sound after a tap anyway), and
 * remembered on this device. It speaks when the game moves on, never for a game it is just seeing.
 */
export function useCaller(gameId: string | null, game: GameState | null) {
  const [settings, setSettings] = useState<CallerSettings>(load);
  const seen = useRef<{ id: string; game: GameState } | null>(null);
  const book = english;

  useEffect(() => {
    if (!gameId || !game) {
      seen.current = null;
      return;
    }
    const before = seen.current?.id === gameId ? seen.current.game : null;
    seen.current = { id: gameId, game };
    if (settings.enabled) speak(callsFor(before, game, settings.finishes, book), book.lang);
  }, [gameId, game, settings, book]);

  // Quiet while the TV page is out of sight, and when it goes away.
  useEffect(() => {
    const onHide = () => document.hidden && hush();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      hush();
    };
  }, []);

  const update = useCallback(
    (next: CallerSettings) => {
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        // storage blocked: the setting lasts until the page is closed
      }
      if (next.enabled && !settings.enabled) speak([book.callerOn()], book.lang);
      if (!next.enabled) hush();
      setSettings(next);
    },
    [settings.enabled, book],
  );

  return { settings, update, available: speechAvailable() };
}
