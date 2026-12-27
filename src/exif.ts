/** Location stays opt-in. In particular, shared texture checks never retain a photo's GPS data. */
export interface ImageLocation {
  readonly latitudeDeg: number;
  readonly longitudeDeg: number;
  /** GPSImgDirection referenced to true north. Magnetic bearings need a separate correction. */
  readonly headingDeg?: number;
}

interface Exif {
  orientation?: number;
  location?: ImageLocation;
}

/** Read only IFD0 and its GPS directory. All offsets belong to this one TIFF segment. */
export function readExif(bytes: Uint8Array, start: number, end: number, includeLocation: boolean): Exif {
  if (end - start < 8) return {};
  const data = new DataView(bytes.buffer, bytes.byteOffset + start, end - start);
  const little = data.getUint16(0) === 0x4949;
  if (!little && data.getUint16(0) !== 0x4d4d) return {};
  const u16 = (at: number) => data.getUint16(at, little);
  const u32 = (at: number) => data.getUint32(at, little);
  if (u16(2) !== 42) return {};
  function field(directory: number, tag: number, type: number, count: number): number | null {
    if (directory < 8 || directory + 2 > data.byteLength) return null;
    const limit = directory + 2 + 12 * u16(directory);
    if (limit > data.byteLength) return null;
    for (let entry = directory + 2; entry < limit; entry += 12) {
      if (u16(entry) === tag && u16(entry + 2) === type && u32(entry + 4) === count) return entry + 8;
    }
    return null;
  }
  const root = u32(4);
  const orientation = field(root, 0x0112, 3, 1);
  const result: Exif = orientation === null ? {} : { orientation: u16(orientation) };
  const pointer = includeLocation ? field(root, 0x8825, 4, 1) : null;
  if (pointer === null) return result;
  const gps = u32(pointer);
  function reference(tag: number): string {
    const at = field(gps, tag, 2, 2);
    return at !== null && data.getUint8(at + 1) === 0 ? String.fromCharCode(data.getUint8(at)) : "";
  }
  function rational(tag: number, count: number, index: number): number {
    const value = field(gps, tag, 5, count);
    if (value === null) return NaN;
    const start = u32(value);
    if (start < 8 || start + count * 8 > data.byteLength) return NaN;
    const at = start + index * 8;
    return u32(at) / u32(at + 4);
  }
  function coordinate(tag: number, positive: string, negative: string): number {
    const sign = reference(tag - 1);
    const degrees = rational(tag, 3, 0), minutes = rational(tag, 3, 1), seconds = rational(tag, 3, 2);
    if (!(minutes < 60 && seconds < 60)) return NaN;
    return (degrees + minutes / 60 + seconds / 3600) * (sign === positive ? 1 : sign === negative ? -1 : NaN);
  }
  const latitudeDeg = coordinate(2, "N", "S"), longitudeDeg = coordinate(4, "E", "W");
  if (Math.abs(latitudeDeg) <= 90 && Math.abs(longitudeDeg) <= 180) {
    const headingDeg = reference(16) === "T" ? rational(17, 1, 0) : NaN;
    result.location = { latitudeDeg, longitudeDeg, ...(headingDeg < 360 ? { headingDeg } : {}) };
  }
  return result;
}
