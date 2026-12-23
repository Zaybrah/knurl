import { expect, it } from "vitest";
import { cleanJpeg } from "./jpeg";
import { fakeJpeg, segment } from "./fake-jpeg";

const clean = (file: Uint8Array) => cleanJpeg(file);

it("keeps the picture and takes out everything hidden: location, comments, colour profile, what comes after the end", () => {
  const plain = fakeJpeg(800, 600);
  expect(clean(plain)).toEqual({ data: Buffer.from(plain), width: 800, height: 600 });
  const secret = Buffer.from("Exif\0\0 52.37N 4.89E Gerrit's phone");
  const hidden = fakeJpeg(800, 600, {
    extra: [segment(0xe0, "JFIF"), segment(0xe1, secret), segment(0xe2, "ICC_PROFILE"), segment(0xfe, "Ann and Bob")],
    after: "PK\x03\x04 a whole other file",
  });
  expect(hidden.includes("52.37N")).toBe(true);
  expect(clean(hidden)).toEqual({ data: Buffer.from(plain), width: 800, height: 600 });
});

it("keeps all scans of a progressive picture, with its restart markers and stuffed bytes", () => {
  const scans = [
    [1, 2, 0xff, 0x00, 3],
    [4, 0xff, 0xd3, 5, 0xff, 0xd7],
  ];
  const plain = fakeJpeg(1080, 1080, { frame: 0xc2, scans });
  const hidden = fakeJpeg(1080, 1080, { frame: 0xc2, scans, betweenScans: segment(0xfe, "between") });
  expect(clean(hidden)?.data).toEqual(Buffer.from(plain));
});

it("refuses what isn't a whole JPEG", () => {
  const whole = fakeJpeg(640, 480);
  for (let end = 0; end < whole.length; end++) expect(clean(whole.subarray(0, end)), `cut at ${end}`).toBeNull();
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const html = Buffer.from("<script>alert(1)</script>");
  for (const file of [png, html, Buffer.concat([Buffer.from([0xff, 0xd8]), html])]) expect(clean(file)).toBeNull();
  // Without a size, with two, or with a marker that no browser writes.
  expect(clean(fakeJpeg(0, 480))).toBeNull();
  expect(clean(fakeJpeg(640, 480, { extra: [segment(0xc0, Buffer.from([8, 1, 0, 1, 0, 1, 1, 0x11, 0]))] }))).toBeNull();
  expect(clean(fakeJpeg(640, 480, { extra: [segment(0xcc, "arithmetic")] }))).toBeNull();
});
