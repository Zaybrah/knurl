/**
 * Detection test page: camera → motion trigger → model → score, with a right/wrong log.
 *
 * URL options: ?ep=wasm forces the WASM backend; ?model=/models/<file>.onnx picks another model; ?image=<url> scores one still image;
 * ?bench=<n> runs the sample benchmark (see bench()) and stores results in window.__bench.
 */
import * as ort from "onnxruntime-web/webgpu";
import {
  applyHomography,
  CALIBRATION_MM,
  Detector,
  type DetectionResult,
  homography,
  type Point,
  BOARD,
  parseSegment,
} from "@knurl/detector-onnx";

ort.env.wasm.wasmPaths = new URL("./ort/", location.href).href;

interface LogEntry {
  id: number;
  visit: number;
  dartInVisit: number;
  time: string;
  detected: string; // segment, or "NONE" for a dart the model missed
  score: number;
  confidence: number;
  boardX: number | null;
  boardY: number | null;
  triggerToScoreMs: number | null;
  settleMs: number | null;
  inferenceMs: number | null;
  backend: string;
  verdict: "right" | "wrong" | null;
  corrected: string | null;
  userAgent: string;
}

const params = new URLSearchParams(location.search);
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $<HTMLVideoElement>("video");
const overlay = $<HTMLCanvasElement>("overlay");
const statusEl = $("status");
const STORE = "knurl-detection-log-v1";

let detector: Detector;
let log = JSON.parse(localStorage.getItem(STORE) ?? "[]") as LogEntry[];
let visit = log.length ? Math.max(...log.map((e) => e.visit)) + 1 : 1;
let known: { x: number; y: number }[] = []; // board mm of darts already scored this visit
let busy = false;

function nextId() {
  return (log.at(-1)?.id ?? 0) + 1;
}

function setStatus(s: string) {
  statusEl.textContent = s;
}

function save() {
  localStorage.setItem(STORE, JSON.stringify(log));
  render();
}

function render() {
  const body = $("log");
  body.innerHTML = "";
  for (const e of [...log].reverse()) {
    const tr = document.createElement("tr");
    tr.className = e.verdict ?? "";
    const cells = [
      String(e.id),
      String(e.visit),
      e.detected,
      e.confidence ? e.confidence.toFixed(2) : "",
      e.triggerToScoreMs != null ? `${Math.round(e.triggerToScoreMs)} ms` : "",
    ];
    cells.forEach((c, i) => {
      const td = document.createElement("td");
      td.textContent = c;
      if (i === 2) td.className = "seg";
      tr.appendChild(td);
    });
    const v = document.createElement("td");
    const ok = Object.assign(document.createElement("button"), { textContent: "✓" });
    const bad = Object.assign(document.createElement("button"), { textContent: "✗" });
    ok.onclick = () => {
      e.verdict = "right";
      e.corrected = null;
      save();
    };
    bad.onclick = () => {
      e.verdict = "wrong";
      save();
      setTimeout(() => (document.getElementById(`c${e.id}`) as HTMLInputElement)?.focus());
    };
    v.append(ok, " ", bad);
    tr.appendChild(v);
    const c = document.createElement("td");
    if (e.verdict === "wrong") {
      const inp = Object.assign(document.createElement("input"), {
        id: `c${e.id}`,
        value: e.corrected ?? "",
        placeholder: "e.g. T20",
        size: 5,
      });
      inp.onchange = () => {
        const s = inp.value.trim().toUpperCase();
        try {
          e.corrected = parseSegment(s);
        } catch {
          inp.value = "";
          alert("Use S1-S20, D1-D20, T1-T20, SB, DB or MISS");
          return;
        }
        save();
      };
      c.appendChild(inp);
    }
    tr.appendChild(c);
    body.appendChild(tr);
  }
  const rated = log.filter((e) => e.verdict);
  const right = rated.filter((e) => e.verdict === "right").length;
  const times = log
    .map((e) => e.triggerToScoreMs)
    .filter((t): t is number => t != null)
    .sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)] ?? 0;
  const p90 = times[Math.floor(times.length * 0.9)] ?? 0;
  $("summary").textContent =
    `${log.length} darts · ${rated.length} rated · ${rated.length ? ((100 * right) / rated.length).toFixed(1) : "–"}% right · trigger→score median ${Math.round(median)} ms, p90 ${Math.round(p90)} ms`;
}

function download(name: string, text: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
}

function exportCsv() {
  const cols: (keyof LogEntry)[] = [
    "id",
    "visit",
    "dartInVisit",
    "time",
    "detected",
    "score",
    "confidence",
    "boardX",
    "boardY",
    "triggerToScoreMs",
    "settleMs",
    "inferenceMs",
    "backend",
    "verdict",
    "corrected",
    "userAgent",
  ];
  const esc = (v: LogEntry[keyof LogEntry]) =>
    v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  download(
    `knurl-throws-${Date.now()}.csv`,
    [cols.join(","), ...log.map((e) => cols.map((c) => esc(e[c])).join(","))].join("\n"),
    "text/csv",
  );
}

/** Draw calibration points, the board rings (through the homography) and darts. */
function draw(r: DetectionResult | null, srcW: number, srcH: number) {
  const rect = overlay.getBoundingClientRect();
  overlay.width = rect.width * devicePixelRatio;
  overlay.height = rect.height * devicePixelRatio;
  const ctx = overlay.getContext("2d")!;
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  if (!r) return;
  const k = overlay.width / srcW;
  const P = (p: Point) => [p.x * k, p.y * (overlay.height / srcH)] as const;
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 2;
  const c = r.crop;
  ctx.strokeRect(c.x * k, c.y * (overlay.height / srcH), c.size * k, c.size * (overlay.height / srcH));
  r.calibration.forEach((p, i) => {
    ctx.fillStyle = p.confidence > 0.2 ? "#0f0" : "#f80";
    const [x, y] = P(p);
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, 7);
    ctx.fill();
    ctx.fillText(String(i), x + 8, y - 8);
  });
  if (r.boardFound) {
    const h = homography(CALIBRATION_MM, r.calibration);
    if (h) {
      ctx.strokeStyle = "rgba(255,255,0,0.8)";
      ctx.lineWidth = 1.5;
      const { doubleOuter, trebleOuter, ringWidth, outerBull } = BOARD;
      for (const rad of [doubleOuter, doubleOuter - ringWidth, trebleOuter, trebleOuter - ringWidth, outerBull]) {
        ctx.beginPath();
        for (let a = 0; a <= 360; a += 6) {
          const [x, y] = P(
            applyHomography(h, { x: rad * Math.cos((a * Math.PI) / 180), y: rad * Math.sin((a * Math.PI) / 180) }),
          );
          if (a === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  }
  ctx.font = `${16 * devicePixelRatio}px system-ui`;
  for (const d of r.darts) {
    const [x, y] = P(d);
    ctx.fillStyle = "#f33";
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, 7);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.fillText(`${d.segment} ${(d.confidence * 100).toFixed(0)}%`, x + 10, y - 10);
  }
}

/**
 * Darts in this frame that are not yet in the visit: pair each known dart with its nearest
 * unpaired detection (within 25 mm), closest pairs first; whatever is left over is new.
 * Pairing one-to-one keeps a tight grouping (darts a few mm apart) from hiding a new dart.
 */
function newDarts<T extends { boardX: number; boardY: number }>(darts: T[]): T[] {
  const pairs: [number, number, number][] = [];
  known.forEach((k, i) => darts.forEach((d, j) => pairs.push([Math.hypot(k.x - d.boardX, k.y - d.boardY), i, j])));
  pairs.sort((a, b) => a[0] - b[0]);
  const usedK = new Set<number>();
  const usedD = new Set<number>();
  for (const [dist, i, j] of pairs) {
    if (dist > 25 || usedK.has(i) || usedD.has(j)) continue;
    usedK.add(i);
    usedD.add(j);
  }
  return darts.filter((_, j) => !usedD.has(j));
}

/** Score the current frame and log darts that are new in this visit. */
async function scoreFrame(
  source: HTMLVideoElement | HTMLImageElement,
  triggerAt: number | null,
  settledAt: number | null,
) {
  if (busy) return;
  busy = true;
  try {
    const r = await detector.detect(source);
    const w = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
    const h = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
    draw(r, w, h);
    const now = performance.now();
    if (!r.boardFound) {
      setStatus("Board not found: frame the whole board");
      return r;
    }
    setStatus(`Board found · model ${Math.round(r.inferenceMs)} ms`);
    if (r.darts.length === 0 && known.length > 0) {
      known = [];
      visit++;
      $("last").textContent = "Takeout";
      return r;
    }
    const fresh = newDarts(r.darts);
    for (const d of fresh) {
      if (known.length >= 3) {
        known = [];
        visit++;
      }
      known.push({ x: d.boardX, y: d.boardY });
      log.push({
        id: nextId(),
        visit,
        dartInVisit: known.length,
        time: new Date().toISOString(),
        detected: d.segment,
        score: d.score,
        confidence: d.confidence,
        boardX: d.boardX,
        boardY: d.boardY,
        triggerToScoreMs: triggerAt != null ? now - triggerAt : null,
        settleMs: triggerAt != null && settledAt != null ? settledAt - triggerAt : null,
        inferenceMs: r.inferenceMs,
        backend: detector.backend,
        verdict: null,
        corrected: null,
        userAgent: navigator.userAgent,
      });
    }
    if (fresh.length) $("last").textContent = fresh.map((d) => d.segment).join(" ");
    save();
    return r;
  } finally {
    busy = false;
  }
}

// --- motion trigger: compare tiny grey thumbnails of consecutive frames ---
const thumb = Object.assign(document.createElement("canvas"), { width: 64, height: 64 });
const tctx = thumb.getContext("2d", { willReadFrequently: true })!;
let prev: Uint8ClampedArray | null = null;
let motionAt: number | null = null;
let stillFrames = 0;
const MOTION = 4.0; // mean absolute grey change (0-255) that counts as movement
const STILL = 1.5;
const STILL_FRAMES = 4;

function motionLevel(): number {
  const s = Math.min(video.videoWidth, video.videoHeight);
  tctx.drawImage(video, (video.videoWidth - s) / 2, (video.videoHeight - s) / 2, s, s, 0, 0, 64, 64);
  const d = tctx.getImageData(0, 0, 64, 64).data;
  let diff = 0;
  if (prev) for (let i = 0; i < d.length; i += 4) diff += Math.abs(d[i]! + d[i + 1]! - prev[i]! - prev[i + 1]!) / 2;
  prev = d;
  return diff / (64 * 64);
}

function onFrame(now: number) {
  if ($<HTMLInputElement>("auto").checked && !busy) {
    const m = motionLevel();
    if (m > MOTION) {
      motionAt ??= now;
      stillFrames = 0;
    } else if (motionAt != null && m < STILL && ++stillFrames >= STILL_FRAMES) {
      const t = motionAt;
      motionAt = null;
      stillFrames = 0;
      void scoreFrame(video, t, now);
    }
  }
  schedule();
}

function schedule() {
  if ("requestVideoFrameCallback" in video) video.requestVideoFrameCallback((now) => onFrame(now));
  else requestAnimationFrame(onFrame);
}

async function startCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  video.srcObject = stream;
  await video.play();
  setStatus(`Camera ${video.videoWidth}×${video.videoHeight}`);
  schedule();
  // score once at start so the overlay shows whether the board is framed
  setTimeout(() => void scoreFrame(video, null, null), 500);
}

async function scoreImage(url: string) {
  const img = new Image();
  img.src = url;
  await img.decode();
  video.replaceWith(img);
  img.id = "video";
  const r = await scoreFrame(img, null, null);
  (window as unknown as { __result: unknown }).__result = r;
}

/** Benchmark on /samples/labels.json: per-dart accuracy and timing, results in window.__bench. */
async function bench(n: number) {
  const labels = (await (await fetch("./samples/labels.json")).json()) as { file: string; darts: string[] }[];
  const items = labels.slice(0, n);
  const times: number[] = [];
  const infer: number[] = [];
  let darts = 0,
    correct = 0,
    visitsOk = 0;
  for (const [i, it] of items.entries()) {
    const img = new Image();
    img.src = `./samples/${it.file}`;
    await img.decode();
    const bmp = await createImageBitmap(img);
    const t = performance.now();
    const r = await detector.detect(bmp);
    times.push(performance.now() - t);
    infer.push(r.inferenceMs);
    const pred: string[] = r.darts.map((d) => d.segment);
    const remaining = [...pred];
    for (const g of it.darts) {
      darts++;
      const j = remaining.indexOf(g);
      if (j >= 0) {
        correct++;
        remaining.splice(j, 1);
      }
    }
    if ([...pred].sort().join() === [...it.darts].sort().join()) visitsOk++;
    setStatus(`bench ${i + 1}/${items.length}`);
  }
  const sorted = [...times].sort((a, b) => a - b);
  const result = {
    backend: detector.backend,
    images: items.length,
    darts,
    dartAcc: correct / darts,
    visitAcc: visitsOk / items.length,
    firstMs: times[0],
    medianMs: sorted[Math.floor(sorted.length / 2)],
    p90Ms: sorted[Math.floor(sorted.length * 0.9)],
    maxMs: sorted[sorted.length - 1],
    medianInferMs: [...infer].sort((a, b) => a - b)[Math.floor(infer.length / 2)],
  };
  (window as unknown as { __bench: unknown }).__bench = result;
  setStatus(JSON.stringify(result));
}

async function main() {
  render();
  const t = performance.now();
  const ep = params.get("ep");
  detector = await Detector.create({
    model: params.get("model") ?? "./model.onnx",
    inputSize: Number(params.get("size") ?? 640),
    ort,
    executionProviders: ep ? [ep] : ["webgpu", "wasm"],
    // a fixed camera: reuse the board crop between frames (one model pass per frame);
    // the benchmark and still images are unrelated frames, so they stay stateless
    trackBoard: !params.get("bench") && !params.get("image"),
  });
  $("backend").textContent = `${detector.backend} · loaded in ${Math.round(performance.now() - t)} ms`;
  setStatus("Ready: press Start camera");
  (window as unknown as { __ready: boolean }).__ready = true;
  $("start").onclick = () => startCamera().catch((e) => setStatus(`Camera error: ${e}`));
  $("score").onclick = () => void scoreFrame(video, performance.now(), null);
  $("newvisit").onclick = () => {
    known = [];
    visit++;
    $("last").textContent = "";
  };
  $("missed").onclick = () => {
    const s = prompt("Segment of the dart that was not detected (e.g. T20)")?.trim().toUpperCase();
    if (!s) return;
    try {
      parseSegment(s);
    } catch {
      alert("Use S1-S20, D1-D20, T1-T20, SB, DB or MISS");
      return;
    }
    log.push({
      id: nextId(),
      visit,
      dartInVisit: known.length + 1,
      time: new Date().toISOString(),
      detected: "NONE",
      score: 0,
      confidence: 0,
      boardX: null,
      boardY: null,
      triggerToScoreMs: null,
      settleMs: null,
      inferenceMs: null,
      backend: detector.backend,
      verdict: "wrong",
      corrected: s,
      userAgent: navigator.userAgent,
    });
    save();
  };
  $("csv").onclick = exportCsv;
  $("json").onclick = () =>
    download(`knurl-throws-${Date.now()}.json`, JSON.stringify(log, null, 1), "application/json");
  $("clear").onclick = () => {
    if (confirm("Delete the whole log?")) {
      log = [];
      visit = 1;
      known = [];
      save();
    }
  };
  $<HTMLInputElement>("file").onchange = (ev) => {
    const f = (ev.target as HTMLInputElement).files?.[0];
    if (f) void scoreImage(URL.createObjectURL(f));
  };
  if (params.get("image")) await scoreImage(params.get("image")!);
  if (params.get("bench")) await bench(Number(params.get("bench")));
  if (params.get("autostart")) await startCamera();
}

main().catch((e) => {
  setStatus(`Error: ${e}`);
  console.error(e);
});
