/**
 * The page makes a picture small before sending it, about 512 px wide and far under this limit. A
 * bigger file did not come from the page.
 */
export const maxPictureBytes = 1024 * 1024;

export type PictureType = "image/jpeg" | "image/png" | "image/webp";

const startsWith = (bytes: Uint8Array, expected: readonly number[], at = 0) =>
  expected.every((byte, index) => bytes[at + index] === byte);

/**
 * The real type of a file, read from its first bytes, or null when it is not one of the three that
 * are accepted. The name and the type a browser sends can say anything. An SVG is refused because
 * it can carry a script, and so is anything else that is not a plain picture.
 */
export function pictureType(bytes: Uint8Array): PictureType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  // "RIFF", four bytes of size, then "WEBP".
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return "image/webp";
  }
  return null;
}

/**
 * The longest side in pixels of a picture the server takes. The page sends 512 px; a direct request
 * could send a small file that says billions of pixels, which Sightengine and Clerk would decode
 * (SAG-193).
 */
export const maxPictureSide = 2048;

/** What the header of a picture says, read without decoding it: the Worker has no time to. */
export type PictureHeader = {
  width: number;
  height: number;
  animated: boolean;
};

const u16be = (bytes: Uint8Array, at: number) =>
  (bytes[at] ?? 0) * 0x100 + (bytes[at + 1] ?? 0);
const u32be = (bytes: Uint8Array, at: number) =>
  u16be(bytes, at) * 0x10000 + u16be(bytes, at + 2);
const u16le = (bytes: Uint8Array, at: number) =>
  (bytes[at] ?? 0) + (bytes[at + 1] ?? 0) * 0x100;
const u24le = (bytes: Uint8Array, at: number) =>
  u16le(bytes, at) + (bytes[at + 2] ?? 0) * 0x10000;
const u32le = (bytes: Uint8Array, at: number) =>
  u16le(bytes, at) + u16le(bytes, at + 2) * 0x10000;
const ascii = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length));

// The markers of a JPEG frame that carry its size: every SOFn but DHT (C4), JPG (C8) and DAC (CC).
const isStartOfFrame = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

function jpegHeader(bytes: Uint8Array): PictureHeader | null {
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1] ?? 0;
    // A fill byte before a marker, and the markers that have no length.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    // A stuffed zero, a reserved marker or a second start is not a segment: a decoder skips it and
    // looks for the next marker byte by byte, so its "length" could hide a frame it reads.
    if (marker < 0xc0 || marker === 0xd8) return null;
    // The image data or its end came before any size.
    if (marker === 0xda || marker === 0xd9) return null;
    // The index of a file of several pictures (MPO): a decoder may read one we never measured.
    if (
      marker === 0xe2 &&
      startsWith(bytes, [0x4d, 0x50, 0x46, 0x00], at + 4)
    ) {
      return null;
    }
    // A length under 2 lands on the length itself, which is not a marker.
    const length = u16be(bytes, at + 2);
    if (isStartOfFrame(marker)) {
      if (at + 9 > bytes.length) return null;
      return {
        height: u16be(bytes, at + 5),
        width: u16be(bytes, at + 7),
        animated: false,
      };
    }
    at += 2 + length;
  }
  return null;
}

function pngHeader(bytes: Uint8Array): PictureHeader | null {
  if (bytes.length < 33 || ascii(bytes, 12, 4) !== "IHDR") return null;
  const width = u32be(bytes, 16);
  const height = u32be(bytes, 20);
  // The chunks before the image data: an animated PNG says so in an `acTL` chunk there.
  let at = 8;
  while (at + 8 <= bytes.length) {
    const type = ascii(bytes, at + 4, 4);
    if (type === "acTL") return { width, height, animated: true };
    if (type === "IDAT") return { width, height, animated: false };
    at += 12 + u32be(bytes, at);
  }
  return null;
}

/** The size in a `VP8 ` or `VP8L` chunk that starts at `at`: the picture itself. */
function webpBitstream(bytes: Uint8Array, at: number): PictureHeader | null {
  const data = at + 8;
  const chunk = ascii(bytes, at, 4);
  if (chunk === "VP8 ") {
    // A key frame starts with 9D 01 2A, then the width and height on 14 bits each.
    if (
      data + 10 > bytes.length ||
      !startsWith(bytes, [0x9d, 0x01, 0x2a], data + 3)
    ) {
      return null;
    }
    return {
      width: u16le(bytes, data + 6) & 0x3fff,
      height: u16le(bytes, data + 8) & 0x3fff,
      animated: false,
    };
  }
  if (chunk === "VP8L") {
    if (data + 5 > bytes.length || bytes[data] !== 0x2f) return null;
    const bits = u32le(bytes, data + 1);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
      animated: false,
    };
  }
  return null;
}

function webpHeader(bytes: Uint8Array): PictureHeader | null {
  if (ascii(bytes, 12, 4) !== "VP8X") return webpBitstream(bytes, 12);
  const canvas = {
    width: u24le(bytes, 24) + 1,
    height: u24le(bytes, 27) + 1,
  };
  if (((bytes[20] ?? 0) & 0x02) !== 0) return { ...canvas, animated: true };
  // A still extended WebP: its picture is the first `VP8 ` or `VP8L` chunk, after the colour
  // profile, the metadata and the alpha. Its own size must be the canvas, or a decoder that reads
  // the picture could meet another size than the one checked.
  let at = 30;
  while (at + 8 <= bytes.length) {
    const chunk = ascii(bytes, at, 4);
    if (chunk === "VP8 " || chunk === "VP8L") {
      const inner = webpBitstream(bytes, at);
      return inner &&
        inner.width === canvas.width &&
        inner.height === canvas.height
        ? inner
        : null;
    }
    const size = u32le(bytes, at + 4);
    // A chunk of an odd size has one byte of padding.
    at += 8 + size + (size % 2);
  }
  return null;
}

const headerOf: Record<
  PictureType,
  (bytes: Uint8Array) => PictureHeader | null
> = {
  "image/jpeg": jpegHeader,
  "image/png": pngHeader,
  "image/webp": webpHeader,
};

/** The size and animation a picture's header says, or null when its header cannot be read. */
export const pictureHeader = (bytes: Uint8Array, type: PictureType) =>
  headerOf[type](bytes);

/**
 * The type of a picture the server takes: one of the three types, still, with a header that can be
 * read and no side of 0 or over `maxPictureSide`. Null otherwise, refused like a wrong type.
 */
export function acceptedPictureType(bytes: Uint8Array): PictureType | null {
  const type = pictureType(bytes);
  if (!type) return null;
  const header = pictureHeader(bytes, type);
  if (!header || header.animated) return null;
  const { width, height } = header;
  const fits = (side: number) => side >= 1 && side <= maxPictureSide;
  return fits(width) && fits(height) ? type : null;
}
