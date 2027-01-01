import { BoardPhoneSchema } from "@knurl/protocol/board-session";
import { afterEach, expect, it, vi } from "vitest";
import { aboutPhone } from "./aboutPhone";

afterEach(() => void vi.unstubAllGlobals());

const CHROME =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
const iPhone = (os: string, rest: string) =>
  `Mozilla/5.0 (iPhone; CPU iPhone OS ${os} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${rest}`;
const about = async (userAgent: string, hints?: object | "no") => {
  const getHighEntropyValues = () => (hints === "no" ? Promise.reject(new Error("no")) : Promise.resolve(hints));
  vi.stubGlobal("navigator", {
    userAgent,
    maxTouchPoints: 5,
    ...(hints && { userAgentData: { getHighEntropyValues } }),
  });
  const said = await aboutPhone();
  expect(BoardPhoneSchema.safeParse(said).success).toBe(true);
  return said;
};

it("asks Chrome on Android what it really is, and never takes the number that every Chrome says", async () => {
  const android = { browser: "Chrome", browserVersion: "143", system: "Android", inApp: false };
  expect(await about(CHROME, { model: "Pixel 8", platformVersion: "15.0.0" })).toEqual({
    ...android,
    ...{ systemVersion: "15", model: "Pixel 8" },
  });
  for (const hints of [undefined, "no", { model: "", platformVersion: "" }] as const)
    expect(await about(CHROME, hints)).toEqual(android);
});

it("reads it from the text of a browser that tells it, without the rest of that text", async () => {
  const samsung = CHROME.replace("Android 10; K", "Android 14; SM-G990B").replace(
    "Chrome/",
    "SamsungBrowser/27.0 Chrome/",
  );
  expect(await about(samsung)).toEqual({
    ...{ browser: "Samsung Internet", browserVersion: "27", system: "Android", systemVersion: "14", model: "SM-G990B" },
    inApp: false,
  });
  const inside =
    "Mozilla/5.0 (Linux; Android 13; nl-nl; SM-A546B Build/TP1A.220624.014; wv) AppleWebKit/537.36 Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36 [FBAN/FB4A;FBCR/KPN NL;FBLC/nl_NL]";
  const said = await about(inside);
  expect(said).toMatchObject({ browser: "Chrome", browserVersion: "131", model: "SM-A546B", inApp: true });
  expect(JSON.stringify(said)).not.toMatch(/KPN|nl|6778|FB/i);
  expect(await about("Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0")).toEqual({
    ...{ browser: "Firefox", browserVersion: "133", system: "Android", systemVersion: "14", inApp: false },
  });
});

it("gives no version of iOS when the browser may not say the real one", async () => {
  const safari = (version: string) => `Version/${version} Mobile/15E148 Safari/604.1`;
  const phone = { system: "iOS", model: "iPhone", inApp: false };
  expect(await about(iPhone("18_7", safari("26.1")))).toEqual({ ...phone, browser: "Safari", browserVersion: "26.1" });
  expect(await about(iPhone("18_5", safari("18.5")))).toEqual({
    ...phone,
    ...{ browser: "Safari", browserVersion: "18.5", systemVersion: "18.5" },
  });
  const chrome = "CriOS/143.0.7499.38 Mobile/15E148 Safari/604.1";
  expect(await about(iPhone("18_7", chrome))).toEqual({ ...phone, browser: "Chrome", browserVersion: "143" });
  expect(await about(iPhone("17_6", chrome))).toMatchObject({ systemVersion: "17.6" });
  expect(await about("something else")).toEqual({ inApp: false });
});
