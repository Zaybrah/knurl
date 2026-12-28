import { modelAt } from "./see";

/** build.mjs fills this in: what this page looks with. */
declare const __DETECTOR__: string;

export interface Looked {
  seen: number;
  /** Photos in which the model saw something else than the first time. */
  different: number;
}

/**
 * Lets a model look at pictures, one at a time. Each look is saved at once, so it can stop and go on later. `then` is called
 * after each, and stops it by giving false.
 */
export async function look(model: string, pictures: string[], then: (done: Looked) => boolean): Promise<Looked> {
  const { see, close } = await modelAt(`/model/${model}`);
  const done: Looked = { seen: 0, different: 0 };
  try {
    for (const picture of pictures) {
      const seen = await see(await (await ok(fetch(`/picture/${picture}`))).blob());
      const query = new URLSearchParams({ model, picture, detector: __DETECTOR__ });
      const saved = await ok(fetch(`/api/seen?${query}`, { method: "PUT", body: JSON.stringify(seen) }));
      done.seen++;
      if (((await saved.json()) as { was: string }).was === "different") done.different++;
      if (!then(done)) break;
    }
  } finally {
    await close();
  }
  return done;
}

export async function ok(answer: Promise<Response>): Promise<Response> {
  const res = await answer;
  if (!res.ok) throw new Error(await res.text());
  return res;
}
