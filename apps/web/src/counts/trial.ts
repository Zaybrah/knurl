import { startModel } from "../computerTest/computer";
import { currentModel, USUAL } from "../whichModel";
import { CountsHere, type Model } from "./computer";
import { ComputerForPhone } from "./phone";
import type { Who, WhyWho } from "./whoLooks";

/** What is only loaded for a computer that looks for camera phones, and on a phone with such a computer in the room. */
export { ComputerQuestion, CountsHerePanel, saidText, WhereItCounts, WhoSign } from "../components/ComputerPanel";

const SIDE = 640;

export function computerFor(room: string, changed: (by: Who, why: WhyWho) => void): ComputerForPhone {
  const asked = Number(new URLSearchParams(location.search).get("computer")) || null;
  return new ComputerForPhone({ room, asked, model: () => currentModel().file, changed });
}

async function start(): Promise<Model> {
  return { ...(await startModel({ inputSize: SIDE })), file: USUAL.file, side: SIDE };
}
export const countsHereFor = (room: string): CountsHere | null =>
  new URLSearchParams(location.search).has("counts") ? new CountsHere({ room, start }) : null;
