import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";
import type { Comparison, Result } from "../src/result";
import type { Progress, SetInfo } from "../src/server";
import { get } from "./api";

/** The set and the turn that are open. In the address, so the browser's own Back works. */
export interface Route {
  set: string | null;
  turn: string | null;
}

export const hrefOf = (set: string, turn?: string): string =>
  `#/${[set, ...(turn === undefined ? [] : [turn])].map(encodeURIComponent).join("/")}`;

export function useRoute(): Route {
  const hash = useSyncExternalStore(
    (changed) => {
      addEventListener("hashchange", changed);
      return () => removeEventListener("hashchange", changed);
    },
    () => location.hash,
  );
  const [, set, turn] = hash.split("/");
  try {
    return { set: set ? decodeURIComponent(set) : null, turn: turn ? decodeURIComponent(turn) : null };
  } catch {
    return { set: null, turn: null };
  }
}

const key = (set: string, model: string) => `${model} ${set}`;

/** How far each model is with each set. `nth` goes up when a model has looked. */
export function useProgress(
  sets: SetInfo[],
  models: string[],
  nth: number,
): (set: string, model: string) => Progress | null {
  const [known, setKnown] = useState<ReadonlyMap<string, Progress>>(new Map());
  const asked = models.join();
  useEffect(() => {
    let live = true;
    for (const { name } of sets)
      for (const model of asked.split(",").filter(Boolean))
        void get<Progress>("/api/progress", { set: name, model }).then(
          (p) => live && setKnown((k) => new Map(k).set(key(name, model), p)),
          () => undefined,
        );
    return () => {
      live = false;
    };
  }, [sets, asked, nth]);
  return (set, model) => known.get(key(set, model)) ?? null;
}

export interface Loaded {
  /** What this is about: an answer that comes late can be about another choice. */
  of: string;
  results: Result[];
  comparison: (Comparison & { title: string; reason: string }) | null;
}

/** The results of one or two models that have both seen all of the set. */
export function useResults(set: string | null, models: string[]): Loaded | null {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const of = set === null || models.length === 0 ? null : key(set, models.join());
  useEffect(() => {
    if (of === null || set === null) return;
    let live = true;
    const all = of.slice(0, of.indexOf(" ")).split(",");
    const [first, second] = all;
    void Promise.all([
      Promise.all(all.map((model) => get<Result>("/api/result", { set, model }))),
      second ? get<NonNullable<Loaded["comparison"]>>("/api/comparison", { set, first: first!, second }) : null,
    ]).then(
      ([results, comparison]) => live && setLoaded({ of, results, comparison }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [of, set]);
  return loaded && loaded.of === of ? loaded : null;
}

export function useSize(ref: RefObject<Element | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, [ref]);
  return size;
}

/** The size of a photo, null while it loads, and "gone" when it can't be loaded. */
export function useImage(src: string): { width: number; height: number } | "gone" | null {
  const [state, setState] = useState<{ src: string; is: { width: number; height: number } | "gone" } | null>(null);
  useEffect(() => {
    let live = true;
    const image = new Image();
    const is = (now: { width: number; height: number } | "gone") => live && setState({ src, is: now });
    image.onload = () => is({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => is("gone");
    image.src = src;
    return () => {
      live = false;
    };
  }, [src]);
  return state?.src === src ? state.is : null;
}
