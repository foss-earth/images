import { describe, expect, it } from "vitest";
import { readImageHeader } from "./headers.js";
import { readEncodedImageFacts, staticOpaqueSrgbProblem } from "./encodedFacts.js";

function jpeg(little: boolean, changes: { direction?: string; latitude?: number; denominator?: number; offset?: number; orientation?: number } = {}) {
  const u16 = (n: number) => little ? [n & 255, n >>> 8] : [n >>> 8, n & 255];
  const u32 = (n: number) => little ? [...u16(n & 65535), ...u16(n >>> 16)] : [...u16(n >>> 16), ...u16(n & 65535)];
  const ref = (tag: number, value: string) => [...u16(tag), ...u16(2), ...u32(2), value.charCodeAt(0), 0, 0, 0];
  const rational = (tag: number, at: number, count = 3) => [...u16(tag), ...u16(5), ...u32(count), ...u32(at)];
  const num = (value: number, denominator = 1) => [...u32(value), ...u32(denominator)];
  const tiff = [
    ...u16(little ? 0x4949 : 0x4d4d), ...u16(42), ...u32(8), ...u16(2),
    ...u16(0x112), ...u16(3), ...u32(1), ...u16(changes.orientation ?? 6), 0, 0,
    ...u16(0x8825), ...u16(4), ...u32(1), ...u32(38), ...u32(0),
    ...u16(6), ...ref(1, "S"), ...rational(2, changes.offset ?? 116), ...ref(3, "W"), ...rational(4, 140),
    ...ref(16, changes.direction ?? "T"), ...rational(17, 164, 1), ...u32(0),
    ...num(changes.latitude ?? 44), ...num(30, changes.denominator), ...num(0), ...num(93), ...num(12), ...num(36), ...num(185, 2),
  ];
  const segment = [69, 120, 105, 102, 0, 0, ...tiff];
  return new Uint8Array([255, 216, 255, 225, 0, segment.length + 2, ...segment,
    255, 192, 0, 11, 8, 0, 4, 0, 8, 1, 1, 17, 0, 255, 218, 0, 2]);
}

describe("optional capture metadata", () => {
  it.each([false, true])("reads signed degrees and true bearing without retaining GPS by default (little endian %s)", async little => {
    const bytes = jpeg(little);
    expect(readImageHeader(bytes)).toEqual({ kind: "image/jpeg", width: 8, height: 4, orientation: 6 });
    const facts = await readEncodedImageFacts(bytes, { includeLocation: true, applyOrientation: true });
    expect(facts?.header).toMatchObject({ width: 4, height: 8, orientation: 1, location: { latitudeDeg: -44.5, longitudeDeg: expect.closeTo(-93.21, 10), headingDeg: 92.5 } });
    expect(staticOpaqueSrgbProblem(facts!)).toBeNull();
    expect(staticOpaqueSrgbProblem((await readEncodedImageFacts(bytes))!)).toContain("orientation 6");
    expect(readImageHeader(jpeg(little, { direction: "M" }), { includeLocation: true })?.location?.headingDeg).toBeUndefined();
  });
  it("ignores out-of-range, invalid and out-of-segment GPS without losing orientation", () => {
    for (const changes of [{ latitude: 90 }, { denominator: 0 }, { offset: 155 }, { offset: 0xffffffff }]) {
      const header = readImageHeader(jpeg(true, changes), { includeLocation: true });
      expect(header?.orientation).toBe(6);
      expect(header?.location).toBeUndefined();
    }
  });
  it("reads PNG eXIf in the same bounded TIFF reader", () => {
    const bytes = jpeg(false);
    const tiff = bytes.subarray(12, 4 + bytes[5]);
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 8, 0, 0, 0, 4, 8, 2, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, tiff.length, 101, 88, 73, 102, ...tiff, 0, 0, 0, 0]);
    expect(readImageHeader(png, { includeLocation: true })?.location).toMatchObject({ latitudeDeg: -44.5, headingDeg: 92.5 });
  });
});
