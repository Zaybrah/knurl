/** One short sound: there is a picture. A low one: the next turn. A long low one: the board isn't in view. */
const SOUNDS = {
  picture: [{ hz: 1320, from: 0, ms: 90 }],
  turn: [
    { hz: 440, from: 0, ms: 160 },
    { hz: 330, from: 0.18, ms: 260 },
  ],
  lost: [{ hz: 220, from: 0, ms: 900 }],
} as const;
const LOUD = 0.5;

/** They only play after somebody pressed something in this page: browsers don't allow it before that. */
export class Sounds {
  private context: AudioContext | null = null;

  /** In the press itself. */
  allow(): void {
    try {
      // On an iPhone this also plays with silent mode on, in a browser that knows it.
      const { audioSession } = navigator as { audioSession?: { type: string } };
      if (audioSession) audioSession.type = "playback";
      this.context ??= new AudioContext();
      void this.context.resume();
    } catch {
      // Then the screen says all of it.
    }
  }

  play(of: keyof typeof SOUNDS): void {
    const { context } = this;
    if (!context) return;
    void context.resume().catch(() => undefined);
    for (const { hz, from, ms } of SOUNDS[of]) {
      const [tone, gain] = [context.createOscillator(), context.createGain()];
      const [start, end] = [context.currentTime + from, context.currentTime + from + ms / 1000];
      tone.frequency.value = hz;
      tone.type = "triangle";
      // Without a start and an end that swell it ticks.
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(LOUD, start + 0.01);
      gain.gain.setValueAtTime(LOUD, end - 0.03);
      gain.gain.linearRampToValueAtTime(0, end);
      tone.connect(gain).connect(context.destination);
      tone.start(start);
      tone.stop(end);
    }
  }

  close(): void {
    void this.context?.close().catch(() => undefined);
    this.context = null;
  }
}
