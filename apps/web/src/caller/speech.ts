/** Whether this browser can speak. Without it the caller is simply not offered. */
export const speechAvailable = () =>
  typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

function voiceFor(lang: string): SpeechSynthesisVoice | undefined {
  const voices = window.speechSynthesis.getVoices();
  const base = lang.split("-")[0]!;
  return voices.find((v) => v.lang === lang) ?? voices.find((v) => v.lang.startsWith(base));
}

/**
 * Says the phrases in order. A phrase being spoken is finished first, but phrases still waiting from an
 * earlier call are dropped: the caller never talks over itself and never falls behind the game.
 */
export function speak(phrases: readonly string[], lang: string): void {
  if (phrases.length === 0 || !speechAvailable()) return;
  const synth = window.speechSynthesis;
  if (synth.pending) synth.cancel();
  const voice = voiceFor(lang);
  for (const text of phrases) {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    if (voice) u.voice = voice;
    synth.speak(u);
  }
}

/** Stops speaking and drops anything waiting. */
export function hush(): void {
  if (speechAvailable()) window.speechSynthesis.cancel();
}
