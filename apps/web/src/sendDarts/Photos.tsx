import { Banner, Button } from "@knurl/ui";
import type { Crop } from "@knurl/detector-onnx";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { FrameSize } from "../cameraPicture";
import { scaled, seenIn, type Eye } from "./camera";
import { copyOf, cut, jpegOf, photoAdvice, readPhoto, RING_IN_PHOTO } from "./photo";
import { boardSquare } from "../training/square";
import { currentModel } from "../whichModel";
import { PHOTOS, type SendDarts } from "./session";

const PLACES = [
  ["Straight in front", "Stand 1 to 1.5 metres from the board."],
  ["From the left", "About 80 cm to the left, and still a good metre from the board."],
  ["From the right", "The same, on the other side."],
  ["Further to the right", "About a metre to the right, and closer to the wall."],
] as const;
/** In degrees from straight in front, and how far: for the drawing. */
const STAND = [
  { to: 0, far: 92 },
  { to: -40, far: 92 },
  { to: 40, far: 92 },
  { to: 55, far: 86 },
] as const;
/** A press that was meant for the step before doesn't count. */
const NOT_YET_MS = 700;

/** From above: the board on the wall, where to stand, and the line between them. */
function FromAbove({ nth }: { nth: number }) {
  const { to, far } = STAND[nth - 1]!;
  const [x, y] = [144 + far * Math.sin((to * Math.PI) / 180), 20 + far * Math.cos((to * Math.PI) / 180)];
  return (
    <svg
      className="send-above"
      viewBox="0 0 288 140"
      role="img"
      aria-label="From above: the board on the wall, and where to stand"
    >
      <line x1="16" y1="14" x2="272" y2="14" className="send-above__wall" />
      <rect x="116" y="14" width="56" height="7" rx="2" className="send-above__board" />
      <line x1="144" y1="22" x2={x} y2={y} className="send-above__line" />
      <circle cx={x} cy={y} r="10" className="send-above__you" />
      <text x={x < 144 ? x - 16 : x + 16} y={y + 5} textAnchor={x < 144 ? "end" : "start"}>
        You
      </text>
    </svg>
  );
}

interface Taken {
  photo: HTMLImageElement;
  size: FrameSize;
  close: () => void;
  at: number;
  /** Null: the page doesn't find the board in it. */
  found: { square: Crop; advice: string | null; seen: ReturnType<typeof seenIn> } | null;
  /** The model couldn't look at it. So that says nothing about the photo. */
  noModel: boolean;
}

/** Four photos with the phone's own camera. Only the square around the board ever leaves this page. */
export function Photos({ store, eye, nth, onDone }: { store: SendDarts; eye: Eye; nth: number; onDone: () => void }) {
  const [taken, setTaken] = useState<Taken | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const hasTaken = taken !== null;
  useEffect(() => title.current?.focus(), [nth, hasTaken]);
  useEffect(() => () => taken?.close(), [taken]);

  const look = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setProblem(null);
    const at = Date.now();
    try {
      const read = await readPhoto(file);
      const { photo, size } = read;
      const small = copyOf(photo, size);
      const seen = await eye.detector.lookAt(small).catch(() => null);
      small.width = small.height = 0;
      const r = seen && scaled(seen, size);
      const square = r?.boardFound ? boardSquare(r.calibration, size, RING_IN_PHOTO) : null;
      const advice =
        r && square ? photoAdvice({ nth, darts: r.darts.length, calibration: r.calibration, frame: size }) : null;
      setTaken({
        ...read,
        at,
        noModel: seen === null,
        found: r && square ? { square, advice, seen: seenIn(r, square) } : null,
      });
    } catch {
      setProblem("This page couldn't read that photo. Take it again with the button here.");
    } finally {
      setBusy(false);
    }
  };
  const use = async (square: Crop) => {
    setBusy(true);
    setProblem(null);
    const { photo, size, at, found } = taken!;
    const canvas = document.createElement("canvas");
    try {
      const jpeg = await jpegOf(cut(photo, square, canvas));
      const seen = found?.seen ?? { board: null, tips: [], model: currentModel().file, from: size };
      await store.addPhoto(`photo-${nth}`, { jpeg, seen, at });
      setTaken(null);
      onDone();
    } catch {
      setProblem("This phone couldn't keep that photo. Make some room on it, and try again.");
    } finally {
      canvas.width = canvas.height = 0;
      setBusy(false);
    }
  };
  const again = () => input.current?.click();
  const camera = (
    <input
      ref={input}
      type="file"
      accept="image/*"
      capture="environment"
      hidden
      data-testid="send-photo"
      onChange={(e) => {
        const [file] = e.target.files ?? [];
        // The same one may come again.
        e.target.value = "";
        void look(file);
      }}
    />
  );
  const [name, text] = PLACES[nth - 1]!;
  const problemText = problem && <Banner tone="bad">{problem}</Banner>;
  if (taken && !taken.found)
    return (
      <>
        {camera}
        <h1 className="phone-title" tabIndex={-1} ref={title}>
          Put the square around the board
        </h1>
        <p>
          {taken.noModel
            ? "The camera model didn't start, so this page can't find the board by itself."
            : "The camera didn't find the board in this photo. That makes it useful, if the board is sharp and nobody is in the picture."}
        </p>
        <ByHand
          key={taken.at}
          photo={taken.photo}
          size={taken.size}
          busy={busy}
          onAgain={again}
          onUse={(square) => void use(square)}
        />
        {problemText}
      </>
    );
  if (taken?.found)
    return (
      <>
        {camera}
        <h1 className="phone-title" tabIndex={-1} ref={title}>
          Is the board sharp, and is nobody in the picture?
        </h1>
        <Cut photo={taken.photo} square={taken.found.square} />
        {taken.found.advice && <p role="status">{taken.found.advice}</p>}
        {problemText}
        <div className="ask-pictures__answers">
          <Button disabled={busy} onClick={again}>
            Take it again
          </Button>
          <Button disabled={busy} onClick={() => void use(taken.found!.square)}>
            Use this photo
          </Button>
        </div>
      </>
    );
  return (
    <>
      {camera}
      <div>
        <p className="muted">
          Photo {nth} of {PHOTOS}
        </p>
        <h1 className="phone-title" tabIndex={-1} ref={title}>
          {name}
        </h1>
      </div>
      <FromAbove nth={nth} />
      <p>{text}</p>
      {nth === 1 && (
        <p>
          Use the light you play in, without flash. Don't zoom. The whole board with its surround has to be in the
          photo, and no darts.
        </p>
      )}
      {problemText}
      <p role="status">{busy && "Looking for the board in it. The first time this can take a minute."}</p>
      <Button variant="primary" disabled={busy} onClick={again}>
        Open the camera
      </Button>
      <Button variant="ghost" disabled={busy} onClick={onDone}>
        Skip this one
      </Button>
    </>
  );
}

const SHOWN = 576;
function draw(canvas: HTMLCanvasElement | null, photo: HTMLImageElement, { x, y, size }: Crop): void {
  const context = canvas?.getContext("2d");
  if (!context) return;
  context.imageSmoothingQuality = "high";
  context.drawImage(photo, x, y, size, size, 0, 0, SHOWN, SHOWN);
}

function Cut({ photo, square }: { photo: HTMLImageElement; square: Crop }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => draw(canvas.current, photo, square), [photo, square]);
  return (
    <canvas ref={canvas} width={SHOWN} height={SHOWN} className="send-picture" role="img" aria-label="Your board" />
  );
}

/** The square stays still, and the photo moves under it. */
function ByHand({
  photo,
  size: { width, height },
  busy,
  onAgain,
  onUse,
}: {
  photo: HTMLImageElement;
  size: FrameSize;
  busy: boolean;
  onAgain: () => void;
  onUse: (square: Crop) => void;
}) {
  const most = Math.min(width, height);
  const fits = ({ x, y, size }: Crop): Crop => {
    const side = Math.min(most, Math.max(most / 8, size));
    // From its middle, and never outside the photo.
    const [left, top] = [x + (size - side) / 2, y + (size - side) / 2];
    return { x: Math.min(width - side, Math.max(0, left)), y: Math.min(height - side, Math.max(0, top)), size: side };
  };
  const [square, setSquare] = useState<Crop>(() => fits({ x: (width - most) / 2, y: (height - most) / 2, size: most }));
  const canvas = useRef<HTMLCanvasElement>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const [openedAt] = useState(() => performance.now());
  useEffect(() => draw(canvas.current, photo, square), [photo, square]);
  const move = (dx: number, dy: number) => setSquare((s) => fits({ ...s, x: s.x + dx * s.size, y: s.y + dy * s.size }));
  const zoom = (by: number) =>
    setSquare((s) =>
      fits({ x: s.x + (s.size - s.size / by) / 2, y: s.y + (s.size - s.size / by) / 2, size: s.size / by }),
    );
  const apart = () => {
    const [a, b] = [...fingers.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const onMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const before = fingers.current.get(e.pointerId);
    if (!before) return;
    const was = apart();
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.current.size === 2) return was > 0 ? zoom(apart() / was) : undefined;
    const side = e.currentTarget.clientWidth;
    move((before.x - e.clientX) / side, (before.y - e.clientY) / side);
  };
  const lift = (e: PointerEvent) => void fingers.current.delete(e.pointerId);
  const buttons = [
    ["Smaller", Minus, () => zoom(1 / 1.1)],
    ["Larger", Plus, () => zoom(1.1)],
    ["To the left", ArrowLeft, () => move(0.03, 0)],
    ["Up", ArrowUp, () => move(0, 0.03)],
    ["Down", ArrowDown, () => move(0, -0.03)],
    ["To the right", ArrowRight, () => move(-0.03, 0)],
  ] as const;
  return (
    <>
      <canvas
        ref={canvas}
        width={SHOWN}
        height={SHOWN}
        className="send-picture send-picture--moves"
        role="img"
        aria-label="Your photo, under the square"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }}
        onPointerMove={onMove}
        onPointerUp={lift}
        onPointerCancel={lift}
      />
      <div className="send-moves" role="group" aria-label="Move the photo">
        {buttons.map(([label, Icon, act]) => (
          <button key={label} type="button" className="k-btn" aria-label={label} onClick={act}>
            <Icon aria-hidden="true" />
          </button>
        ))}
      </div>
      <p>The board with its surround, and as little else as you can. Only this square is sent.</p>
      <div className="ask-pictures__answers">
        <Button disabled={busy} onClick={onAgain}>
          Take it again
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            if (performance.now() - openedAt >= NOT_YET_MS) onUse(square);
          }}
        >
          Use this
        </Button>
      </div>
    </>
  );
}
