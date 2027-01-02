/** A browser that hears late that the graphics chip is done. */
import type { Browser, BrowserContext, BrowserType } from "@playwright/test";

/** A chip in software. This browser hears from it at once. */
export const withChip = (type: BrowserType): Promise<Browser> =>
  type.launch({ args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"] });

/** Until this makes its pages as late as Firefox before 164. `orders` in the page: how many empty orders the chip got. */
export const late = (ctx: BrowserContext): Promise<unknown> =>
  ctx.addInitScript(() => {
    type Waits = (...all: unknown[]) => Promise<unknown>;
    const { GPUQueue, GPUBuffer } = window as unknown as Record<string, { prototype: Record<string, Waits> }>;
    const page = Object.assign(window, { orders: 0 });
    let done: (() => void)[] = [];
    const look = () => {
      for (const say of done.splice(0)) say();
    };
    setInterval(look, 100);
    for (const [on, name] of [
      [GPUQueue, "onSubmittedWorkDone"],
      [GPUBuffer, "mapAsync"],
    ] as const) {
      const before = on!.prototype[name]!;
      on!.prototype[name] = async function (...all) {
        const value = await before.apply(this, all);
        await new Promise<void>((say) => (done = [...done, say]));
        return value;
      };
    }
    const submit = GPUQueue!.prototype.submit!;
    GPUQueue!.prototype.submit = function (...all) {
      if ((all[0] as unknown[]).length === 0) page.orders++;
      const value = submit.apply(this, all);
      queueMicrotask(look);
      return value;
    };
  });
