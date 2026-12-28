import type { CameraStatus, Member } from "@knurl/protocol";
import { Banner } from "@knurl/ui";
import { Camera, CameraOff } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import type { RoomConnection } from "../useRoom";
import { StaysBehind } from "./StaysBehind";

const CONNECTION = {
  connecting: { text: "Connecting", tone: "dim" },
  open: { text: "Connected", tone: "ok" },
  reconnecting: { text: "Reconnecting", tone: "bad" },
  "no-room": { text: "Room not found", tone: "bad" },
  "room-full": { text: "Room full", tone: "bad" },
  outdated: { text: "Reload needed", tone: "bad" },
  "match-over": { text: "Closed", tone: "dim" },
  moving: { text: "Moving", tone: "dim" },
} as const;

/** The context line at the top of phone screens: room, game and connection. */
export function PhoneBar({
  code,
  room,
  context,
  offline = "Connection lost. The scores are safe on the server. Tapping is paused until the connection is back.",
  offlineLine,
}: {
  code: string;
  room: RoomConnection;
  context?: string | undefined;
  /** What the banner says while the connection is gone. */
  offline?: string;
  /** Given, the bar itself shows this while the connection is gone ("Offline · 2 waiting"), in place of the room. */
  offlineLine?: string | undefined;
}) {
  const board = room.boards?.find((b) => b.board === room.board);
  const c = CONNECTION[room.status];
  const down = room.status === "reconnecting" && offlineLine !== undefined;
  return (
    <>
      <header className={`phone-bar spread${down ? " is-offline" : ""}`} data-testid="phone-bar">
        <span>
          {down ? (
            offlineLine
          ) : (
            <>
              {board?.name ?? `Room ${code}`}
              {context ? ` · ${context}` : ""}
            </>
          )}
        </span>
        <span data-testid="connection" data-status={room.status}>
          <span className={`dot${c.tone === "dim" ? "" : ` dot--${c.tone}`}`} aria-hidden="true" />
          {c.text}
        </span>
      </header>
      {room.status === "reconnecting" && (
        <Banner tone="bad" className="phone-offline">
          {offline}
        </Banner>
      )}
      {room.error && <Banner tone="bad">{room.error}</Banner>}
      {room.notice && <Banner tone="info">{room.notice}</Banner>}
      {room.behind && <StaysBehind />}
    </>
  );
}

export const savesPictures = (m: Member) => m.role === "camera" && m.camera?.pictures === true;

/**
 * A phone that doesn't count darts by itself: someone taps them in, or nobody has chosen yet. An outside camera that
 * says nothing about itself has a name.
 */
export const isIdle = (m: Member) => m.role === "camera" && !m.camera && !m.name;
const isActive = (m: Member) => m.role === "camera" && !isIdle(m);

/**
 * "Camera saves pictures", or null when none does. Everyone who can get in a picture should be able to read it. On a
 * test evening it also says that no camera scores.
 */
export function picturesText(members: Member[], testEvening: boolean): string | null {
  const cameras = members.filter(isActive).length;
  const saving = members.filter(savesPictures).length;
  if (testEvening && cameras > 0) {
    const [who, only] = cameras === 1 ? ["Camera", "only saves"] : [`${cameras} cameras`, "only save"];
    return saving > 0 ? `${who} ${only} pictures` : `${who} only ${cameras === 1 ? "watches" : "watch"}`;
  }
  if (saving === 0) return null;
  if (cameras === 1) return "Camera saves pictures";
  if (saving === cameras) return `${cameras} cameras save pictures`;
  return `${saving} of ${cameras} cameras ${saving === 1 ? "saves" : "save"} pictures`;
}

/** Which status to show for a camera: see useShownCameras. */
type Shown = (m: Member) => CameraStatus | undefined;

/**
 * "1 of 2 cameras can't see the board", or null when they all can. `short` when it stands beside the text about pictures.
 * Not on a test evening: no camera scores then.
 */
export function lostText(members: Member[], shown: Shown, testEvening: boolean, short = false): string | null {
  const cameras = members.filter(isActive);
  const lost = cameras.map(shown).filter((s) => s === "no-board" || s === "error").length;
  if (testEvening || lost === 0) return null;
  if (cameras.length === 1) return short ? "Can't see the board" : "Camera can't see the board";
  if (lost === cameras.length) return short ? "None sees the board" : "No camera sees the board";
  return `${lost} of ${cameras.length}${short ? "" : " cameras"} can't see the board`;
}

/**
 * What people have to do, or null. Before what the others say: then nothing counts, or not every dart, and nobody sees why.
 * `doubts`: which cameras haven't been sure for a while where the 20 is. `asks`: see asksAboutBoard.
 */
export function checkPhoneText(
  members: Member[],
  doubts: (m: Member) => boolean,
  asks: boolean,
  testEvening: boolean,
): string | null {
  return !testEvening && (asks || members.some(doubts)) ? "Check the camera phone" : null;
}

/** While no camera counts (see useNoneCounts). `short` when it stands beside the text about pictures. */
export function noneCountsText(members: Member[], none: boolean, short = false): string | null {
  if (!none) return null;
  if (members.filter(isActive).length > 1) return short ? "None is counting" : "No camera is counting";
  return short ? "Not counting" : "Camera: not counting";
}

/**
 * "1 of 2 cameras isn't counting", while another one is (see useSomeDontCount). `some`: for long enough now. `short` when
 * it stands beside the text about pictures.
 */
export function someDontCountText(members: Member[], shown: Shown, some: boolean, short = false): string | null {
  const cameras = members.filter(isActive);
  const n = cameras.filter((m) => shown(m) === "starting").length;
  if (!some || n === 0) return null;
  return `${n} of ${cameras.length}${short ? "" : " cameras"} ${n === 1 ? "isn't" : "aren't"} counting`;
}

/** Under Camera settings, for someone who wonders whether two phones count a dart twice. Null when it is the only one. */
export function othersCountText(others: Member[]): string | null {
  const n = others.filter((m) => isActive(m) && m.camera?.status !== "error").length;
  if (n === 0) return null;
  return `${n === 1 ? "Another camera counts" : `${n} other cameras count`} too. Each dart counts once.`;
}

/**
 * What a remote says on a test evening: without a game, and above the board during one. Its banner may be the only place
 * where people can read that they can get in a picture, when there is no TV.
 */
export function remoteTestText(members: Member[]): { banner: string; hint: string } {
  const cameras = members.filter(isActive).length;
  const text = (what: string, hint: string) => ({
    banner: `Test evening: ${what}. Enter every dart here.`,
    hint: `${hint}: tap every dart`,
  });
  if (cameras === 0) return text("no camera scores", "No camera scores");
  const saves = members.some(savesPictures);
  if (cameras === 1) {
    const does = saves ? "saves pictures" : "only watches";
    return text(`the camera ${does}, and its darts don't count`, `The camera ${does}`);
  }
  const they = saves ? "save pictures" : "only watch";
  return text(`the cameras ${they}, and their darts don't count`, `The cameras ${they}`);
}

/** For TV screens that don't show which devices there are. */
export function PicturesLine({ room }: { room: RoomConnection }) {
  const text = picturesText(room.members, room.testEvening);
  if (!text) return null;
  return (
    <span className="device device--ink" data-testid="device-pictures">
      <Camera aria-hidden="true" />
      {text}
    </span>
  );
}

/**
 * What the top bar says of the cameras, when there are any. One that names itself in its hello (an outside detector) is
 * shown as "Camera: Garage rig": always after the role, so a camera named "Remote" can't pass for one.
 */
export function camerasText(members: Member[], testEvening: boolean): string {
  const cameras = members.filter(isActive);
  const pictures = picturesText(members, testEvening);
  if (pictures) return pictures;
  if (cameras.length > 1) return `${cameras.length} cameras`;
  const name = cameras[0]?.name?.trim();
  return name ? `Camera: ${name}` : cameras.length === 1 ? "Camera" : "Camera: not counting";
}

/**
 * Which roles are connected, in words ("Camera" / "No camera"), never by dot colour alone. A long name of a camera is cut
 * short; all of it is in the title.
 */
export function DeviceDots({
  room: { members, testEvening },
  shown,
  check,
  none,
  some,
}: {
  room: RoomConnection;
  shown: Shown;
  /** No camera counts, for a while now: see useNoneCounts. */
  none: boolean;
  /** One doesn't count beside one that does, for a while now: see useSomeDontCount. */
  some: boolean;
  /** What people have to do first, if anything: see checkPhoneText. */
  check: string | null;
}) {
  const has = (role: Member["role"]) => members.some((m) => m.role === role);
  const pictures = picturesText(members, testEvening);
  const short = pictures !== null;
  const lost =
    check ??
    noneCountsText(members, none, short) ??
    lostText(members, shown, testEvening, short) ??
    someDontCountText(members, shown, some, short);
  const cameraName = (!pictures && lost) || camerasText(members, testEvening);
  return (
    <>
      {(["camera", "remote"] as const).map((role) => {
        const on = has(role);
        const saves = role === "camera" && pictures !== null;
        const blind = role === "camera" && !saves && lost !== null;
        // Where people look when a dart isn't counted, so it says who scores.
        const scores = role === "remote" && testEvening;
        const name = role === "camera" ? cameraName : scores ? "Score on a remote" : "Remote";
        const none = scores ? "No remote to score on" : `No ${role}`;
        return (
          <Fragment key={role}>
            <span
              className={`device${saves || blind || scores ? " device--ink" : on ? "" : " dim"}`}
              data-testid={`device-${role}`}
              title={on && role === "camera" && cameraName.startsWith("Camera: ") ? cameraName : undefined}
            >
              {saves ? (
                <Camera aria-hidden="true" />
              ) : blind ? (
                <CameraOff aria-hidden="true" />
              ) : (
                <span className={`dot${on ? " dot--ok" : ""}`} aria-hidden="true" />
              )}
              {on ? name : none}
            </span>
            {saves && lost && (
              <span className="device device--ink" data-testid="device-lost">
                <CameraOff aria-hidden="true" />
                {lost}
              </span>
            )}
          </Fragment>
        );
      })}
    </>
  );
}

/** The TV's top bar. Connection problems replace it with a banner of the same height. */
/** `news`: what the other home changed just now. It stands in the place of everything else for a moment. */
export function TvBar({
  room,
  news,
  question,
  children,
}: {
  room: RoomConnection;
  news?: ReactNode;
  /** Somebody has to answer it, so it goes before the news. */
  question?: ReactNode;
  children: ReactNode;
}) {
  if (room.status === "reconnecting" || room.status === "connecting") {
    return (
      <header className="tv-bar">
        <Banner tone={room.status === "reconnecting" ? "bad" : "info"}>
          {room.status === "reconnecting"
            ? "Connection lost. The scores are safe on the server. Reconnecting…"
            : "Connecting to the room…"}
        </Banner>
      </header>
    );
  }
  return (
    <header className="tv-bar">
      <strong>Knurl</strong>
      {room.error ? (
        <Banner tone="bad">{room.error}</Banner>
      ) : question ? (
        question
      ) : room.behind ? (
        <StaysBehind onTv />
      ) : news || room.notice ? (
        <Banner tone="info">{news ?? room.notice}</Banner>
      ) : (
        <span className="row" style={{ gap: "calc(var(--k-u) * 40)" }}>
          {children}
        </span>
      )}
    </header>
  );
}
