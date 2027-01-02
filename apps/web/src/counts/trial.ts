import { startModel } from "../computerTest/computer";
import { currentModel, USUAL } from "../whichModel";
import { CountsHere, type Model } from "./computer";
import { ComputerForPhone } from "./phone";
import type { Who, WhyWho } from "./whoLooks";

/** What is only loaded for who tries a computer that looks for a camera phone: see inAddress.ts. */
export { ComputerPanel, CountsHerePanel } from "../components/ComputerPanel";

const SIDE = 640;

export function computerFor(room: string, changed: (by: Who, why: WhyWho) => void): ComputerForPhone | null {
  const asked = new URLSearchParams(location.search).get("computer");
  if (asked === null) return null;
  return new ComputerForPhone({ room, asked: Number(asked), model: () => currentModel().file, changed });
}

async function start(): Promise<Model> {
  return { ...(await startModel({ inputSize: SIDE })), file: USUAL.file, side: SIDE };
}
export const countsHereFor = (room: string): CountsHere | null =>
  new URLSearchParams(location.search).has("counts") ? new CountsHere({ room, start }) : null;
