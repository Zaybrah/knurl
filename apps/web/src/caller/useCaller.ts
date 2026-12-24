import type { GameState } from "@knurl/rules";
import { useCallback, useEffect, useRef, useState } from "react";
import { callsFor } from "./calls";
import { CallTiming } from "./callTiming";
import { english } from "./phrasebook";
import { hush, localVoice, speak, speechAvailable } from "./speech";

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
 * The on-device voice for a language: undefined while the browser has not listed its voices yet (Chrome
 * lists them a moment after loading), null when it has none on this device.
 */
function useLocalVoice(lang: string): SpeechSynthesisVoice | null | undefined {
  const [voice, setVoice] = useState<SpeechSynthesisVoice | null | undefined>(undefined);
  useEffect(() => {
    if (!speechAvailable()) return;
    const synth = window.speechSynthesis;
    const update = () => {
      const voices = synth.getVoices();
      if (voices.length > 0) setVoice(localVoice(voices, lang));
    };
    update();
    synth.addEventListener("voiceschanged", update);
    return () => synth.removeEventListener("voiceschanged", update);
  }, [lang]);
  return voice;
}

/**
 * The score caller on the TV: off until switched on (browsers only play sound after a tap anyway), and
 * remembered on this device. It speaks when the game moves on, with a voice on this device only, never
 * while the page is hidden, and not about what happened while it was disconnected. `cameras`: how many of them
 * can see the board.
 */
export function useCaller(gameId: string | null, game: GameState | null, connected: boolean, cameras: number) {
  const [settings, setSettings] = useState<CallerSettings>(load);
  const [timing] = useState(() => new CallTiming());
  // The game as it was when the connection dropped: still shown until the server sends the current one.
  const stale = useRef<GameState | null>(null);
  const book = english;
  const voice = useLocalVoice(book.lang);

  useEffect(() => {
    if (!gameId || !game) return timing.forget();
    // A visit played while the TV was disconnected is old news: the first state after reconnecting is a
    // first sight, like on load, so it is not called late.
    if (!connected) {
      timing.forget();
      stale.current = game;
      return;
    }
    if (game === stale.current) return;
    stale.current = null;
    // Also while silent, so nothing builds up to be said later.
    timing.see(gameId, game, cameras > 1, {
      calls: (before, now) => (settings.enabled && voice ? callsFor(before, now, settings.finishes, book) : []),
      speak: (phrases) => void (voice && speak(phrases, voice)),
    });
  }, [gameId, game, connected, cameras, settings, book, voice, timing]);

  // Quiet the moment the TV page is out of sight, and when it goes away.
  useEffect(() => {
    const onHide = () => document.visibilityState !== "visible" && hush();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      timing.forget();
      hush();
    };
  }, [timing]);

  const update = useCallback(
    (next: CallerSettings) => {
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        // storage blocked: the setting lasts until the page is closed
      }
      if (next.enabled && !settings.enabled && voice) speak([book.callerOn()], voice);
      if (!next.enabled) hush();
      setSettings(next);
    },
    [settings.enabled, book, voice],
  );

  /** "none": speech without a voice on this device, so the caller cannot be switched on. */
  const availability = !speechAvailable() || voice === undefined ? "hidden" : voice === null ? "none" : "ready";
  return { settings, update, availability };
}
