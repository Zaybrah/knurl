/**
 * A browser rebuilds the parts of ONNX Runtime that are used a lot, some time after they were first used. That takes the most
 * memory of all, and an iPhone closes a page that needs too much (see docs/decisions/0010-builds-of-onnx-runtime.md). In
 * WebKit on a PC such a peak was over 2 seconds after the start. So the second model waits a little, and doesn't start in the
 * middle of it.
 */
const CALM_MS = 3000;
/** Between two looks while the page waits for the second model. Nothing counts then. */
const REST_MS = 400;

export class CalmStart {
  /** When the first look was done in the ONNX Runtime that runs now. */
  private since: number | null = null;

  looked(at: number): void {
    this.since ??= at;
  }

  /** ONNX Runtime was loaded anew, so it begins again. */
  anew(): void {
    this.since = null;
  }

  isCalm(at: number): boolean {
    return this.since !== null && at - this.since >= CALM_MS;
  }
}

export const rest = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, REST_MS));
