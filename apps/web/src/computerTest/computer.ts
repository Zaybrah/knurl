import { Detector } from "@knurl/detector-onnx";
import { modelFile } from "../modelFiles";
import { currentRuns, loadRuntime, settleBuild, startAny } from "../onnxRuntime";
import { deviceNow } from "../speedTest";
import { USUAL } from "../whichModel";
import { ChipWait, type Chip, type Wait } from "./chipWait";
import { Incoming, inRoom, onComputer, type FromComputer, type Still } from "./link";

export interface ComputerState {
  model: "loading" | "ready" | "failed";
  why: string;
  phone: "none" | "connected" | "gone";
  looks: number;
  /** This code doesn't work any more. */
  noRoom: boolean;
  /** This server doesn't pass on what the two need to find each other. */
  isOff: boolean;
  /** Null on the processor. */
  wait: Wait | null;
}

/** The same model as a phone, and in the same way. */
export async function startModel(
  options: Partial<Parameters<typeof Detector.create>[0]>,
): Promise<{ detector: Detector; chip: ChipWait | null }> {
  settleBuild();
  const model = await modelFile(USUAL.url, USUAL.sha256);
  let ort!: Awaited<ReturnType<typeof loadRuntime>>;
  const detector = await startAny(
    async (anew) =>
      Detector.create({
        ...{ model, ort: (ort = await loadRuntime(anew)), maxDarts: 10, ...options },
        ...(currentRuns().build === "plain" && { executionProviders: ["wasm"] }),
      }),
    false,
    () => undefined,
  );
  const device = detector.backend === "webgpu" && ((await ort.env.webgpu.device) as Chip | undefined);
  return { detector, chip: device ? await ChipWait.of(device) : null };
}

/** Looks at the stills of the phone that has the key. It works on what comes in, and not on a timer: those are slow out of view. */
export function lookForPhone(
  { room, key }: { room: string; key: string },
  changed: (state: ComputerState) => void,
): { stop: () => void } {
  let state: ComputerState = {
    model: "loading",
    why: "",
    phone: "none",
    looks: 0,
    noRoom: false,
    isOff: false,
    wait: null,
  };
  const tell = (more: Partial<ComputerState>) => changed((state = { ...state, ...more }));
  let isOver = false;
  let link: ReturnType<typeof onComputer> | null = null;
  let detector: Detector | null = null;
  let chip: ChipWait | null = null;
  let ready: FromComputer | null = null;
  const say = (to: typeof link, m: FromComputer) => to?.send(JSON.stringify(m));
  const fail = (e: unknown) => {
    if (isOver) return;
    ready = { is: "failed", why: (e instanceof Error ? e.message : String(e)).slice(0, 160) };
    tell({ model: "failed", why: ready.why });
    say(link, ready);
  };

  const look = async (to: typeof link, { n, anew }: Still, parts: ArrayBuffer[]) => {
    const began = performance.now();
    const picture = await createImageBitmap(new Blob(parts, { type: "image/jpeg" }));
    const opened = performance.now();
    try {
      // What it knew was about another part of the camera's picture.
      if (anew) detector!.resetCrop();
      const work = () => detector!.detect(picture);
      const r = await (chip ? chip.during(work) : work());
      say(to, {
        ...{ is: "answer", n, open: opened - began, look: performance.now() - opened },
        ...{ away: document.visibilityState !== "visible", darts: r.darts.length },
        board: r.boardFound ? r.calibration.map(({ x, y }) => ({ x, y })) : null,
      });
      state = { ...state, looks: state.looks + 1 };
    } finally {
      picture.close();
    }
  };

  const place = inRoom(room, "scoreboard", {
    heard: (m) => {
      if (m.type === "welcome") tell({ isOff: !m.video });
      if (m.type !== "video.signal" || m.data.kind !== "offer") return;
      const { call, sdp } = m.data;
      link?.close();
      const mine = onComputer({
        up: () => {
          say(mine, { is: "computer", key });
          if (ready) say(mine, ready);
          tell({ phone: "connected" });
        },
        heard: (data) => incoming.take(data),
        lost: () => mine === link && tell({ phone: "gone" }),
      });
      link = mine;
      const incoming = new Incoming((still, parts) => void (detector && look(mine, still, parts).catch(fail)));
      mine.answer(sdp).then(
        (answer) =>
          mine === link &&
          place.send({ type: "video.signal", to: m.from, data: { kind: "answer", call, sdp: answer } }),
        () => undefined,
      );
    },
    noRoom: () => tell({ noRoom: true }),
  });
  const shows = setInterval(() => {
    changed(state);
    if (state.model !== "ready") say(link, { is: "here" });
  }, 1000);

  Promise.all([startModel({ trackBoard: true }), deviceNow()]).then(([started, device]) => {
    if (isOver) {
      started.chip?.close();
      return void started.detector.dispose();
    }
    ({ detector, chip } = started);
    const wait = chip?.wait ?? null;
    ready = { is: "ready", device, model: USUAL.file, on: detector.backend, wait };
    tell({ model: "ready", wait });
    say(link, ready);
  }, fail);

  return {
    stop: () => {
      isOver = true;
      clearInterval(shows);
      link?.close();
      place.close();
      chip?.close();
      void detector?.dispose();
    },
  };
}
