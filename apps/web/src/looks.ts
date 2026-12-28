import { ModelFailed } from "@knurl/detector-onnx";

/** So long a look may take. Counted in seconds that the page really ran: a phone that slept meanwhile isn't slow. */
const LOOK_SECONDS = 30;

/**
 * Looks at the frames with the model, and loads everything anew when ONNX Runtime broke: in the middle of a game nobody
 * should have to walk to the phone. Only once, because the old one keeps its memory, and because a phone where it breaks
 * again would go on loading for ever. After that nothing looks any more (see runOf), and people can still tap.
 */
export class Looks {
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
      return await Promise.race([look(), late]);
    } catch (e) {
      if (!this.used && !stopped() && (isLate || e instanceof ModelFailed)) {
        this.used = true;
        await this.loadAnew(isLate ? "a look didn't end" : "a look failed");
      }
      throw e;
    } finally {
      clearInterval(timer);
    }
  }
}
