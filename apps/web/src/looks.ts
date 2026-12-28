import { ModelFailed } from "@knurl/detector-onnx";

/** One look that fails can be an accident. After so many in a row ONNX Runtime itself is broken. */
const FAILED_LOOKS = 3;
/** So long a look may take. Counted in seconds that the page really ran: a phone that slept meanwhile isn't slow. */
const LOOK_SECONDS = 30;

/**
 * Looks at the frames with the model, and loads everything anew when that doesn't work any more: in the middle of a game
 * nobody should have to walk to the phone. Only once, because the old one keeps its memory, and because a phone where it
 * breaks again would go on loading for ever.
 */
export class Looks {
  private failed = 0;
  private used = false;

  constructor(private readonly loadAnew: (why: string) => Promise<void>) {}

  /** `stopped`: the camera stopped, so what happens to this look doesn't matter any more. */
  async take<T>(look: () => Promise<T>, stopped: () => boolean): Promise<T> {
    let timer: ReturnType<typeof setInterval> | undefined;
    let isLate = false;
    try {
      const late = new Promise<never>((_, reject) => {
        let seconds = 0;
        timer = setInterval(() => {
          if (++seconds < LOOK_SECONDS) return;
          isLate = true;
          reject(new Error("the model doesn't answer"));
        }, 1000);
      });
      const found = await Promise.race([look(), late]);
      this.failed = 0;
      return found;
    } catch (e) {
      if (!stopped()) {
        if (e instanceof ModelFailed) this.failed++;
        if (!this.used && (isLate || this.failed >= FAILED_LOOKS)) {
          this.used = true;
          await this.loadAnew(isLate ? "a look didn't end" : `${this.failed} looks in a row failed`);
        }
      }
      throw e;
    } finally {
      clearInterval(timer);
    }
  }
}
