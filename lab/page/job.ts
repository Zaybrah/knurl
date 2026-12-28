import { useRef, useState } from "react";
import type { LabInfo } from "../src/server";
import { get } from "./api";
import { look } from "./look";

export type Model = LabInfo["models"][number];

/** A model that is looking. One at a time: two would only wait for each other. */
export interface Job {
  model: Model;
  set: string;
  /** It has seen them all before, and only checks whether it still sees the same. */
  again: boolean;
  seen: number;
  all: number;
  /** Null while that would be a guess. */
  minutesLeft: number | null;
}

/** Before that the time that is left is a guess. */
const PHOTOS_TO_GUESS = 20;

export function useJob(done: () => void): {
  job: Job | null;
  says: { set: string; text: string } | null;
  start: (model: Model, set: string, again?: boolean) => void;
  stop: () => void;
} {
  const [job, setJob] = useState<Job | null>(null);
  const [says, setSays] = useState<{ set: string; text: string } | null>(null);
  const goes = useRef(false);
  const start = (model: Model, set: string, again = false) => {
    if (goes.current) return;
    goes.current = true;
    setSays(null);
    setJob({ model, set, again, seen: 0, all: 0, minutesLeft: null });
    void run(model, set, again)
      .catch((e: Error) => setSays({ set, text: `${model.name} couldn't go on: ${e.message}` }))
      .finally(() => {
        goes.current = false;
        setJob(null);
        done();
      });
  };
  const run = async (model: Model, set: string, again: boolean) => {
    const { all, left } = await get<{ all: string[]; left: string[] }>("/api/pictures", { set, model: model.sha256 });
    const pictures = again ? all : left;
    const before = all.length - pictures.length;
    let began = 0;
    const { seen, different } = await look(model.sha256, pictures, ({ seen }) => {
      // The first one also starts the model.
      if (seen === 1) began = performance.now();
      const each = (performance.now() - began) / Math.max(1, seen - 1);
      const minutesLeft = seen < PHOTOS_TO_GUESS ? null : Math.ceil((each * (pictures.length - seen)) / 60_000);
      setJob({ model, set, again, seen: before + seen, all: all.length, minutesLeft });
      return goes.current;
    });
    if (!again) return;
    const text = different
      ? `${model.name} saw something else in ${different} of ${seen} photos. The first look stays.`
      : `${model.name} saw exactly the same again in ${seen} photos.`;
    setSays({ set, text });
  };
  // Between two photos.
  const stop = () => void (goes.current = false);
  return { job, says, start, stop };
}
