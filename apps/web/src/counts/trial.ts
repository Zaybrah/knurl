import { startModel } from "../computerTest/computer";
import { currentModel, USUAL } from "../whichModel";
import { CountsHere, type Model } from "./computer";
import { ComputerForPhone } from "./phone";
import type { Who, WhyWho } from "./whoLooks";

/** What is only loaded for a computer that looks for camera phones, and on a phone with such a computer in the room. */
export { ComputerQuestion, saidText, WhereItCounts, WhoSign } from "../components/ComputerPanel";
export { barSays, CountsPanel } from "../components/CountsPanel";

const SIDE = 640;

export function computerFor(room: string, changed: (by: Who, why: WhyWho) => void): ComputerForPhone {
  const asked = Number(new URLSearchParams(location.search).get("computer")) || null;
  return new ComputerForPhone({ room, asked, model: () => currentModel().file, changed });
}

/** Of these looks, the middle one. Not the first: that one still makes the programs for the chip. */
const LOOKS = 7;
async function speedOf({ detector, chip }: Pick<Model, "detector" | "chip">): Promise<number> {
  const blank = Object.assign(document.createElement("canvas"), { width: SIDE, height: SIDE });
  blank.getContext("2d");
  const times: number[] = [];
  for (let i = 0; i < LOOKS; i++) {
    const at = performance.now();
    const work = () => detector.find(blank, { x: 0, y: 0, size: SIDE });
    await (chip ? chip.during(work) : work());
    if (i > 0) times.push(performance.now() - at);
  }
  return times.sort((a, b) => a - b)[Math.floor(times.length / 2)]!;
}
async function start(): Promise<Model> {
  const model = await startModel({ inputSize: SIDE });
  return { ...model, file: USUAL.file, side: SIDE, ms: await speedOf(model) };
}
export const countsHere = (room: string): CountsHere => new CountsHere({ room, start });
