import { describe, expect, it } from "vitest";
import { localVoice } from "./speech";

const voice = (name: string, lang: string, localService: boolean) =>
  ({ name, lang, localService, voiceURI: name, default: false }) as SpeechSynthesisVoice;

describe("localVoice", () => {
  it("only picks a voice that runs on the device, preferring the exact language", () => {
    const google = voice("Google UK English Female", "en-GB", false);
    const hazel = voice("Microsoft Hazel", "en-GB", true);
    const zira = voice("Microsoft Zira", "en-US", true);
    expect(localVoice([google, zira, hazel], "en-GB")).toBe(hazel);
    // No local British voice: another local English one, never the online British one.
    expect(localVoice([google, zira], "en-GB")).toBe(zira);
    expect(localVoice([google], "en-GB")).toBeNull();
    expect(localVoice([voice("Online (Natural)", "en-GB", false), voice("Anna", "de-DE", true)], "en-GB")).toBeNull();
    // Some platforms write the tag with an underscore.
    expect(localVoice([voice("eSpeak", "en_GB", true)], "en-GB")?.name).toBe("eSpeak");
  });
});
