import { ModelFailed } from "@knurl/detector-onnx";
import { NoFile } from "./onnxRuntime";

/** So long a look may take. Counted in seconds that the page really ran: a phone that slept meanwhile isn't slow. */
const LOOK_SECONDS = 30;
/** So often everything is loaded anew: each time costs the memory of one more ONNX Runtime (see onnxRuntime.ts). */
export const MOST_ANEW = 2;
/** Without a connection it tries again after this long. That doesn't count: nothing was loaded. */
const AGAIN_MS = 5000;

class TooLate extends Error {}

/**
 * Looks at the frames with the model. When ONNX Runtime broke, everything is loaded anew and it looks again: in the middle
 * of a game nobody should have to walk to the phone. The second time only the processor is used, because the graphics card
 * failed twice then. After that nothing looks any more (see runOf), and people can still tap.
 */
export class Looks {
  private triedAt = -Infinity;

  /** `broke`: how often, for as long as the page is open. */
  constructor(
    private readonly loadAnew: (why: Error, onlyProcessor: boolean) => Promise<void>,
    private readonly broke = { times: 0 },
  ) {}

  /** `stopped`: the camera stopped, so what happens to this look doesn't matter any more. */
  async take<T>(look: () => Promise<T>, stopped: () => boolean): Promise<T> {
    for (;;) {
      try {
        return await inTime(look());
      } catch (e) {
        const isBroken = e instanceof ModelFailed || e instanceof TooLate;
        if (!isBroken || stopped() || this.broke.times >= MOST_ANEW) throw e;
        if (performance.now() - this.triedAt < AGAIN_MS) throw e;
        this.broke.times++;
        try {
          await this.loadAnew(e, this.broke.times > 1);
        } catch (why) {
          if (why instanceof NoFile) {
            this.broke.times--;
            this.triedAt = performance.now();
          }
          throw e;
        }
      }
    }
  }
}

async function inTime<T>(look: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setInterval> | undefined;
  const late = new Promise<never>((_, reject) => {
    let seconds = 0;
    timer = setInterval(() => ++seconds >= LOOK_SECONDS && reject(new TooLate("the model doesn't answer")), 1000);
  });
  try {
    return await Promise.race([look, late]);
  } finally {
    clearInterval(timer);
  }
}
