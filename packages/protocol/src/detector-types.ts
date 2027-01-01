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

/**
 * `newVisit`: the first dart of a visit that began without a takeout, because a person had ended the one before.
 * `covered`: its darts were hard to see, and they were gone after somebody had been in front of the board.
 * `over`: a person had ended the visit of these darts before they came out. So this says nothing about the visit that is
 * on now.
 * `unsure`: from now on it doesn't know whether the darts are out. All of them were hard to see, and they went out of
 * sight without anybody in front of the board. So the visit goes on until it sees more, or a person ends it. False when
 * that is over; after `visitOver` it isn't said. `goneFor`: for how long it hasn't seen them, in ms. `again`: it begins
 * again in the middle of a visit, after it couldn't count for a while.
 * `aside`: there is a new dart that it doesn't count, because nobody saw the board for a while and it can be anyone's,
 * because it was thrown before the turn began, or because it is where one was that only just came out, after a person had
 * ended that visit. When that ended the visit, it comes after the takeout. Said for each time. False once the board is
 * empty; after `visitOver` that isn't said.
 */
export type DetectorEvent =
  | { type: "dart"; dart: DetectedDart; newVisit?: true }
  | { type: "takeout"; covered?: true; over?: true }
  | { type: "unsure"; unsure: boolean; goneFor?: number }
  | { type: "aside"; aside: boolean }
  | { type: "status"; status: DetectorStatus; message?: string; again?: true };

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
  /**
   * A person ended the visit. What is in the board now is old: it isn't counted again while it stays there. `early`: it was
   * a turn in which nothing counts, and a dart that was thrown in it is set aside (see `aside`). `landing`: one that it has
   * only just begun to see isn't, because that is of the visit that begins.
   */
  visitOver?(early?: boolean, landing?: boolean): void;
  /** That was undone: the darts are those of the visit again. */
  visitBack?(): void;
  /**
   * A person says that this dart of the visit was never one, also when another camera counted it. It isn't counted again,
   * and the visit has room for one more.
   */
  noDart?(dart: DetectedDart): void;
  /** A person tapped, corrected or undid something in the visit that is on now: what is new from here on isn't judged as strictly. */
  touched?(): void;
  /**
   * How many darts it may report in one visit from now on. While people throw for the bull that is one more than belongs
   * there: with one too many, something was no dart, or somebody threw twice.
   */
  roomFor?(darts: number): void;
}

/** One tip found in one frame by a frame-level detector. */
export interface FrameDart {
  boardX: number;
  boardY: number;
  segment: string;
  confidence: number;
}

/** Where the camera is, in mm from the bull: x to the right, y up and z out of the board, towards the player. */
export interface PhonePlace {
  x: number;
  y: number;
  z: number;
}

export interface FrameResult {
  boardFound: boolean;
  darts: FrameDart[];
  /**
   * Tips the detector saw but leaves out of `darts`, most confident first: too weak, or more than fit in a visit. They
   * never count as a dart by themselves; they only help to recognise what was already in the board.
   */
  others?: FrameDart[];
  /**
   * After frames that said nothing. "gap": the darts of this visit are still those, but nobody looked for a while, so what
   * is new in this frame can be anyone's and doesn't count. "again": what was seen before says nothing about it any more,
   * and the detector begins again with this frame.
   */
  after?: "gap" | "again";
  /** Since the last frame the phone or the board was put somewhere else. */
  moved?: true;
  /** Where the phone is. Absent: not known, for example because the points of the board don't fit together. */
  phone?: PhonePlace;
  /** Something in `others` was left out of `darts` though it can be a dart. So however empty it looks, the darts aren't out. */
  stillIn?: true;
}

/** A stateless model that finds the board and dart tips in one frame. */
export interface BoardFrameDetector<Frame = unknown> {
  /**
   * `stopped` says whether the result is still wanted, for a detector that takes several steps or does something with
   * the result itself. It may then reject. Null: this frame says nothing yet, and it is as if it was never taken. What is
   * in it is then seen a little later. Call `busy` after each step when there are several: a detector that is slow isn't
   * paused.
   */
  detect(frame: Frame, stopped?: () => boolean, busy?: () => void): Promise<FrameResult | null>;
  /** Called at every stop: let go of the last picture. */
  release?(): void;
}
