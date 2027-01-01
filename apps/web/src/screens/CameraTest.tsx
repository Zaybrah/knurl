import { Banner, Button } from "@knurl/ui";
import { useEffect, useRef, useState } from "react";
import { openGameCamera } from "../backCamera";
import { askCamera, sizeNow, type PictureSize } from "../cameraSize";
import { detail, inWords, photoInWords, type Piece } from "../cameraTest";
import "./training.css";

/** A piece from the middle, so large in the largest picture. */
const SIDE = 640;
const TIMES = 5;
const BETWEEN_MS = 120;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const canvasOf = (side: number) => Object.assign(document.createElement("canvas"), { width: side, height: side });

/** The middle of the picture: `part` of its short side, drawn so large. */
function middle(video: HTMLVideoElement, part: number, to: HTMLCanvasElement): CanvasRenderingContext2D {
  const { videoWidth: w, videoHeight: h } = video;
  const size = part * Math.min(w, h);
  const context = to.getContext("2d", { willReadFrequently: true })!;
  context.imageSmoothingQuality = "high";
  context.drawImage(video, (w - size) / 2, (h - size) / 2, size, size, 0, 0, to.width, to.height);
  return context;
}
function pieceOf(video: HTMLVideoElement, part: number, canvas: HTMLCanvasElement): Piece {
  const { data } = middle(video, part, canvas).getImageData(0, 0, SIDE, SIDE);
  const grey = Float32Array.from(
    { length: SIDE * SIDE },
    (_, i) => (data[4 * i]! + data[4 * i + 1]! + data[4 * i + 2]!) / 3,
  );
  return { side: SIDE, grey };
}
/** The middle one of a few tries: a hand trembles. */
async function detailOf(video: HTMLVideoElement, part: number): Promise<number | null> {
  const canvas = canvasOf(SIDE);
  const all: number[] = [];
  let before = pieceOf(video, part, canvas);
  for (let i = 0; i < TIMES; i++) {
    await wait(BETWEEN_MS);
    const now = pieceOf(video, part, canvas);
    const found = detail(before, now);
    if (found !== null) all.push(found);
    before = now;
  }
  canvas.width = canvas.height = 0;
  return all.sort((a, b) => a - b)[all.length >> 1] ?? null;
}

/**
 * /camera-test: for the owner of a server, to see whether a page really gets a sharper picture on his phone. Nothing links
 * to it, and nothing leaves the phone.
 */
export default function CameraTest() {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const ending = useRef<AbortController | null>(null);
  const before = useRef<HTMLCanvasElement>(null);
  const after = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"off" | "on" | "testing" | "done">("off");
  const [problem, setProblem] = useState<string | null>(null);
  const [found, setFound] = useState<string[]>([]);
  const [hasLarge, setHasLarge] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const stop = () => {
    ending.current?.abort();
    for (const track of stream.current?.getTracks() ?? []) track.stop();
    stream.current = null;
  };
  useEffect(() => stop, []);

  const open = async () => {
    setProblem(null);
    try {
      // The one that a game uses.
      ending.current = new AbortController();
      stream.current = await openGameCamera(ending.current.signal);
      video.current!.srcObject = stream.current;
      await video.current!.play();
      setState("on");
    } catch {
      stop();
      setProblem("The camera couldn't be opened. Allow it for this page, and try again.");
    }
  };
  const test = async () => {
    setState("testing");
    setProblem(null);
    const v = video.current!;
    try {
      const usual = sizeNow(v)!;
      // The same piece of what the camera sees, in both pictures.
      const part = Math.min(1, SIDE / 2160);
      const small = await detailOf(v, part);
      middle(v, part / 2, before.current!);
      let large: PictureSize | null = null;
      try {
        await askCamera(v, true);
        // The camera looks for the light and the sharpness again.
        await wait(1500);
        large = sizeNow(v);
      } catch {
        // It refuses: then there is no larger one.
      }
      const sharp = large && (await detailOf(v, part));
      if (large) middle(v, part / 2, after.current!);
      setHasLarge(large !== null);
      setFound(inWords({ usual, large, sharper: small && sharp ? sharp / small : null }));
      setState("done");
    } catch {
      setProblem("The camera stopped. Load this page again, and try once more.");
      setState("off");
    }
    stop();
  };
  const choose = async (file: File | undefined) => {
    if (!file) return;
    try {
      const picture = await createImageBitmap(file);
      setPhoto(photoInWords(picture));
      picture.close();
    } catch {
      setPhoto("This page couldn't read that photo.");
    }
  };
  const isOn = state === "on" || state === "testing";
  return (
    <main className="phone training">
      <h1 className="phone-title">What this phone's camera gives a page</h1>
      <div className="stack training-text">
        <p>
          This tests whether a web page gets a sharper picture than the camera page uses now. You need no dartboard, and
          nothing is sent.
        </p>
        {state === "off" && (
          <Button variant="primary" onClick={() => void open()}>
            Open the camera
          </Button>
        )}
        {problem && <Banner tone="bad">{problem}</Banner>}
        {isOn && (
          <p>
            <b>Aim at something with small print, from about half a metre.</b> Lean the phone against something, so that
            it doesn't move. The print has to be in the middle.
          </p>
        )}
        <video ref={video} playsInline muted className="camera-test__video" hidden={!isOn} />
        {isOn && (
          <Button variant="primary" disabled={state === "testing"} onClick={() => void test()}>
            {state === "testing" ? "Testing… keep it still" : "Test it"}
          </Button>
        )}
      </div>
      <section className="stack training-text" aria-label="What it found" hidden={state !== "done"}>
        <div role="status" className="stack">
          {found.map((line, i) => (
            <p key={line}>{i === 0 ? <b>{line}</b> : line}</p>
          ))}
          {found.length > 0 && <p>Nothing was sent.</p>}
        </div>
        <p hidden={!hasLarge}>
          The same small piece in both pictures. Look whether the print is sharper in the second one:
        </p>
        <div className="camera-test__pieces" hidden={!hasLarge}>
          <figure>
            <canvas ref={before} width={SIDE} height={SIDE} role="img" aria-label="A piece of the usual picture" />
            <figcaption className="muted">Usual</figcaption>
          </figure>
          <figure>
            <canvas
              ref={after}
              width={SIDE}
              height={SIDE}
              role="img"
              aria-label="The same piece of the largest picture"
            />
            <figcaption className="muted">Largest</figcaption>
          </figure>
        </div>
        <Button
          onClick={() => {
            setState("off");
            setFound([]);
          }}
        >
          Test again
        </Button>
      </section>
      <section className="stack training-text" aria-label="A photo with the phone's own camera">
        <h2>A photo with the phone's own camera</h2>
        <p>Take any photo. This page only looks how large it is.</p>
        <label className="stack">
          <span className="label">Take a photo</span>
          <input
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => void choose(e.target.files?.[0])}
          />
        </label>
        <p role="status">{photo}</p>
      </section>
    </main>
  );
}
