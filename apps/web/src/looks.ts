import { ModelFailed } from "@knurl/detector-onnx";
import { NoFile } from "./onnxRuntime";

/** So long a look may take. Counted in seconds that the page really ran: a phone that slept meanwhile isn't slow. */
const LOOK_SECONDS = 30;
/** So often everything is loaded anew: each time costs the memory of one more ONNX Runtime (see onnxRuntime.ts). */
export const MOST_ANEW = 2;
/** Without a connection it tries again after this long. That doesn't count: nothing was loaded. */
const AGAIN_MS = 5000;

class TooLate extends Error {}

/** For as long as the page is open: how often it broke, and the loading that goes on now. */
export interface Broke {
  times: number;
  loading: Promise<void> | null;
}

/**
 * Looks at the frames with the model. When ONNX Runtime broke, everything is loaded anew and it looks again: in the middle
 * of a game nobody should have to walk to the phone. The second time only the processor is used, because the graphics card
 * failed twice then. After that nothing looks any more (see runOf), and people can still tap.
 */
export class Looks {
  private triedAt = -Infinity;

  constructor(
    private readonly loadAnew: (why: Error, onlyProcessor: boolean) => Promise<void>,
    private readonly broke: Broke = { times: 0, loading: null },
  ) {}

  /** `stopped`: the camera stopped, so what happens to this look doesn't matter any more. */
  async take<T>(look: () => Promise<T>, stopped: () => boolean): Promise<T> {
    for (;;) {
      // The camera can have stopped and started again meanwhile.
      await this.broke.loading;
      try {
        return await inTime(look());
      } catch (e) {
        const isBroken = e instanceof ModelFailed || e instanceof TooLate;
        if (!isBroken || stopped()) throw e;
        if (this.broke.loading) continue;
        if (this.broke.times >= MOST_ANEW) throw e;
        if (performance.now() - this.triedAt < AGAIN_MS) throw e;
        this.broke.times++;
        const loading = this.loadAnew(e, this.broke.times > 1);
        this.broke.loading = loading.catch(() => undefined);
        try {
          await loading;
        } catch (why) {
          if (why instanceof NoFile) {
            this.broke.times--;
            this.triedAt = performance.now();
          }
          throw e;
        } finally {
          this.broke.loading = null;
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
