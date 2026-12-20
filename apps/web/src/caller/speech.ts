/** Whether this browser can speak at all. Without it the caller is simply not offered. */
export const speechAvailable = () =>
  typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

/**
 * A voice that runs on this device for the language, or null. Network voices (Chrome's "Google UK
 * English", Edge's "Online (Natural)") would send every phrase, player names included, to a speech
 * service, so they are never used.
 */
export function localVoice(voices: readonly SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice | null {
  const local = voices.filter((v) => v.localService);
  const base = lang.split("-")[0]!.toLowerCase();
  const tag = (v: SpeechSynthesisVoice) => v.lang.replace("_", "-").toLowerCase();
  return local.find((v) => tag(v) === lang.toLowerCase()) ?? local.find((v) => tag(v).split("-")[0] === base) ?? null;
}

/**
 * Says the phrases in order with the given on-device voice. A phrase being spoken is finished first, but
 * phrases still waiting from an earlier call are dropped: the caller never talks over itself and never
 * falls behind the game. Nothing is said while the page is hidden.
 */
export function speak(phrases: readonly string[], voice: SpeechSynthesisVoice): void {
  if (phrases.length === 0 || !speechAvailable() || document.visibilityState !== "visible") return;
  const synth = window.speechSynthesis;
  if (synth.pending) synth.cancel();
  for (const text of phrases) {
    const u = new SpeechSynthesisUtterance(text);
    u.voice = voice;
    u.lang = voice.lang;
    synth.speak(u);
  }
}

/** Stops speaking and drops anything waiting. */
export function hush(): void {
  if (speechAvailable()) window.speechSynthesis.cancel();
}
