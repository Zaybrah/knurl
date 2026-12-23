/**
 * Detector plug-in types. Board coordinates are millimetres with the bull at the origin,
 * x to the right and y downwards. Segments use the protocol notation ("T20", "SB", "MISS", ...).
 */

export interface DetectedDart {
  segment: string;
  x?: number;
  y?: number;
  /** 0..1; the app asks the player to confirm darts with low confidence. */
  confidence?: number;
}

/** `paused`: no new camera frame has come in for a few seconds. It goes on by itself when one does. */
export type DetectorStatus = "starting" | "ready" | "no-board" | "paused" | "error";

export type DetectorEvent =
  | { type: "dart"; dart: DetectedDart }
  | { type: "takeout" }
  | { type: "status"; status: DetectorStatus; message?: string };

/** The parts of AbortSignal a detector uses. */
export interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

/** What the camera role hands a detector when it starts. */
export interface DetectorContext<Video = unknown> {
  /** The live camera stream (an HTMLVideoElement in the browser); null when needsCamera is false. */
  video: Video | null;
  emit(event: DetectorEvent): void;
  /** Aborted when the detector should stop. */
  signal: AbortSignalLike;
}

/** An event-level scoring source: manual taps, the phone model, a DIY camera rig, ... */
export interface Detector<Video = unknown> {
  readonly id: string;
  readonly label: string;
  readonly needsCamera: boolean;
  start(ctx: DetectorContext<Video>): Promise<void>;
  stop(): Promise<void>;
}

/** One tip found in one frame by a frame-level detector. */
export interface FrameDart {
  boardX: number;
  boardY: number;
  segment: string;
  confidence: number;
}

export interface FrameResult {
  boardFound: boolean;
  darts: FrameDart[];
}

/** A stateless model that finds the board and dart tips in one frame. */
export interface BoardFrameDetector<Frame = unknown> {
  /**
   * `stopped` says whether the result is still wanted, for a detector that takes several steps or does something with
   * the result itself. It may then reject.
   */
  detect(frame: Frame, stopped?: () => boolean): Promise<FrameResult>;
  /** Called at every stop: let go of the last picture. */
  release?(): void;
}
