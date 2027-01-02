import { type Device, timesOf } from "../speedTest";
import { waitInShort, type Wait } from "./chipWait";

/** What /computer-test measured, in the phone that sends the stills: that one stays in view. */

/** One still, in ms. `send`: there, and the answer back. `away`: the computer's page was out of view. */
export interface Look {
  at: number;
  make: number;
  send: number;
  open: number;
  look: number;
  all: number;
  bytes: number;
  side: number;
  away: boolean;
  board: boolean;
}
/** The computer gave no answer. `at`: the time of day. `ms`: null while it still gives none. */
export interface Silence {
  at: number;
  ms: number | null;
}
interface Group {
  looks: number;
  boards: number;
  /** The last ones, which the times are of. */
  last: Look[];
  /** From one look to the next. */
  apart: number[];
}
/** About a minute. */
const KEEPS = 600;
const PARTS = ["make", "send", "open", "look", "all"] as const;
export type Times = Record<(typeof PARTS)[number] | "slow" | "bytes" | "side" | "looks" | "boards", number> & {
  /** Null until there are two in a row. */
  aSecond: number | null;
};

export class Numbers {
  private readonly groups = new Map<boolean, Group>();
  private readonly quiet: Silence[] = [];
  private before: Look | null = null;

  add(look: Look): void {
    const group = this.groups.get(look.away) ?? { looks: 0, boards: 0, last: [], apart: [] };
    this.groups.set(look.away, group);
    group.looks++;
    if (look.board) group.boards++;
    group.last.push(look);
    if (this.before?.away === look.away) group.apart.push(look.at - this.before.at);
    for (const list of [group.last, group.apart]) if (list.length > KEEPS) list.shift();
    this.before = look;
  }
  /** What comes after it isn't the next look. */
  silent(at: number): void {
    this.before = null;
    if (this.quiet.at(-1)?.ms !== null) this.quiet.push({ at, ms: null });
  }
  answers(at: number): void {
    const last = this.quiet.at(-1);
    if (last?.ms === null) last.ms = at - last.at;
  }
  get silences(): readonly Silence[] {
    return this.quiet;
  }
  /** The middle one of each. Null when there are none. */
  times(away: boolean): Times | null {
    const group = this.groups.get(away);
    if (!group) return null;
    const middle = (of: (look: Look) => number) => timesOf(group.last.map(of)).middle;
    const [make, send, open, look, all] = PARTS.map((part) => middle((l) => l[part])) as [
      ...[number, number, number, number, number],
    ];
    return {
      ...{ make, send, open, look, all, bytes: middle((l) => l.bytes), side: middle((l) => l.side) },
      ...{ slow: timesOf(group.last.map((l) => l.all)).slow, looks: group.looks, boards: group.boards },
      aSecond: group.apart.length > 0 ? 1000 / timesOf(group.apart).middle : null,
    };
  }
}

export const PLACES = [
  { away: false, name: "The computer's page in view" },
  { away: true, name: "Another tab in front" },
] as const;

const round = Math.round;
/** The line that counts, and where the time went. */
export function timesInWords(t: Times | null): string[] {
  if (!t) return ["not measured yet"];
  return [
    `${round(t.all)} ms for a look, slowest 1 in 10: ${round(t.slow)} ms${t.aSecond === null ? "" : `, ${t.aSecond.toFixed(1)} looks a second`}`,
    `making ${round(t.make)}, sending ${round(t.send)}, opening ${round(t.open)}, looking ${round(t.look)} ms`,
    `${t.looks} looks, the board found in ${round((100 * t.boards) / t.looks)}%`,
  ];
}
const seconds = (ms: number) => `${Math.max(1, round(ms / 1000))} ${round(ms / 1000) > 1 ? "seconds" : "second"}`;
export const silenceInWords = ({ ms }: Silence): string => (ms === null ? "no answer since then" : seconds(ms));

export type Connection = "straight" | "unreachable" | "none";
export const CONNECTION: Record<Connection, string> = {
  straight: "straight to the computer, over your own network",
  unreachable: "none, the two can't reach each other",
  none: "none yet",
};

export interface Ends {
  phone: Device | null;
  computer: (Device & { model: string; on: string; wait: Wait | null }) | null;
  connection: Connection;
}
const deviceLine = (name: string, d: Device) =>
  `${name}: ${d.name} · graphics chip: ${d.webgpu ? d.chip || "yes" : "not used"}`;
/** All of it, to copy. */
export function reportOf(numbers: Numbers, { phone, computer, connection }: Ends, now: number): string {
  const time = (at: number) => new Date(at).toISOString().slice(11, 19);
  const last = numbers.times(false) ?? numbers.times(true);
  return [
    `Knurl computer test, ${new Date(now).toISOString().slice(0, 16).replace("T", " ")} UTC`,
    ...(phone ? [deviceLine("Phone", phone)] : []),
    ...(computer
      ? [
          deviceLine("Computer", computer),
          `Model: ${computer.model}, on the ${computer.on === "webgpu" ? "graphics chip" : "processor"} · ONNX Runtime: ${computer.build}`,
          ...(computer.wait ? [`Waiting for the graphics chip: ${waitInShort(computer.wait)}`] : []),
        ]
      : []),
    `Connection: ${CONNECTION[connection]}`,
    ...(last ? [`Stills: ${last.side} x ${last.side}, ${round(last.bytes / 1000)} KB`] : []),
    ...PLACES.map(({ away, name }) => `${name}: ${timesInWords(numbers.times(away)).join("; ")}`),
    ...numbers.silences.map((s) => `No answer at ${time(s.at)} UTC: ${silenceInWords(s)}`),
  ].join("\n");
}
