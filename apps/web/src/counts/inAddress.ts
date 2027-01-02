import { startModel } from "../computerTest/computer";
import { currentModel, USUAL } from "../whichModel";
import { CountsHere, type Model } from "./computer";
import { ComputerForPhone } from "./phone";
import type { Who, WhyWho } from "./whoLooks";

/**
 * A computer that looks for a camera phone is only there with something behind the address, to try it on a real evening:
 * /r/K7QP2M/scoreboard?counts on the computer, and /r/K7QP2M/camera?computer=47 on the phone, with the number that the computer
 * shows. The phone still asks before anything goes to it.
 */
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
