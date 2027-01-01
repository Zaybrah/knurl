import { BoardPhoneSchema, type BoardPhone } from "@knurl/protocol/board-session";
import { aboutCamera } from "./backCamera";
import { isInsideApp } from "./insideApp";

/** What Chromium says when a page asks: in its usual text every phone is "Android 10; K". */
interface Hints {
  platform?: string;
  getHighEntropyValues?: (names: string[]) => Promise<{ model?: string; platformVersion?: string }>;
}

/** "131.0" is "131", and "26.1" stays. */
const short = (major: string, minor?: string) => (minor && Number(minor) > 0 ? `${major}.${minor}` : major);

const BROWSERS = [
  ["Edge", /\bEdg(?:A|iOS)?\/(\d+)()/],
  ["Samsung Internet", /\bSamsungBrowser\/(\d+)\.(\d+)/],
  ["Opera", /\b(?:OPR|OPT)\/(\d+)()/],
  ["Firefox", /\b(?:Firefox|FxiOS)\/(\d+)\.(\d+)/],
  ["Chrome", /\b(?:Chrome|CriOS)\/(\d+)()/],
  ["Safari", /\bVersion\/(\d+)(?:\.(\d+))?.* Safari\//],
] as const;

/** Android, in the text of a browser that tells it: "Android 14; SM-G990B Build/…". */
function androidIn(text: string): { version?: string; model?: string } {
  const [, major, minor, rest = ""] = /\bAndroid (\d+)(?:\.(\d+))?[^;)]*;([^)]*)/.exec(text) ?? [];
  if (major === undefined) return {};
  const parts = rest.split(";").map((p) => p.replace(/ Build\/.*$/, "").trim());
  // Every Chrome says this one, whatever phone it is.
  if (parts[0] === "K") return {};
  const model = parts.find((p) => p !== "" && !/^(wv|Mobile|Tablet|U|rv:.*|[a-z]{2}([-_][a-z]{2})?)$/i.test(p));
  return { version: short(major, minor), ...(model && { model }) };
}

/**
 * Safari says 18.6 or 18.7 for every newer iOS. Its own version goes with that of the system, so they have to agree, and
 * another browser doesn't help there.
 */
function iosIn(text: string): string | undefined {
  const [, major, minor] = / OS (\d+)_(\d+)/.exec(text) ?? [];
  if (major === undefined) return undefined;
  const safari = /\bVersion\/(\d+)/.exec(text)?.[1];
  const isReal = safari === undefined ? major !== "18" || Number(minor) < 6 : safari === major;
  return isReal ? short(major, minor) : undefined;
}

/** What kind of phone this is, for the owner to find out on which ones the camera works well. Without what isn't certain. */
export async function aboutPhone(): Promise<BoardPhone> {
  const { userAgent: text, maxTouchPoints } = navigator;
  const hints = (navigator as { userAgentData?: Hints }).userAgentData;
  const found: Record<string, string | undefined> = {};
  for (const [name, pattern] of BROWSERS) {
    const [, major, minor] = pattern.exec(text) ?? [];
    if (major === undefined) continue;
    Object.assign(found, { browser: name, browserVersion: short(major, minor) });
    break;
  }
  if (/\b(iPhone|iPod)\b/.test(text))
    Object.assign(found, { system: "iOS", model: "iPhone", systemVersion: iosIn(text) });
  else if (/\biPad\b/.test(text) || (/\bMacintosh\b/.test(text) && maxTouchPoints > 1))
    Object.assign(found, { system: "iPadOS", model: "iPad" });
  else if (/\bAndroid\b/.test(text)) {
    const said = await hints
      ?.getHighEntropyValues?.(["model", "platformVersion"])
      // Some browsers refuse.
      .catch(() => undefined);
    const [, major, minor] = /^(\d+)(?:\.(\d+))?/.exec(said?.platformVersion ?? "") ?? [];
    const { version, model } = androidIn(text);
    Object.assign(found, {
      system: "Android",
      systemVersion: major === undefined || major === "0" ? version : short(major, minor),
      model: said?.model || model,
    });
  } else {
    const system = [
      ["Windows", /\bWindows\b/],
      ["macOS", /\bMacintosh\b/],
      ["Linux", /\bLinux\b/],
    ].find(([, pattern]) => (pattern as RegExp).test(text))?.[0];
    Object.assign(found, { system });
  }
  // What the server wouldn't take is left out here, so that the rest still goes.
  const shape = BoardPhoneSchema.shape;
  const isRight = ([key, value]: [string, string | undefined]) =>
    value !== undefined && shape[key as keyof typeof shape].safeParse(value).success;
  return { ...Object.fromEntries(Object.entries(found).filter(isRight)), inApp: isInsideApp(text) };
}

/** The same with its camera that is on now. */
export async function aboutDevice(video: HTMLVideoElement): Promise<BoardPhone> {
  const [phone, camera] = await Promise.all([aboutPhone(), aboutCamera(video)]);
  return { ...phone, ...(camera && { camera }) };
}
