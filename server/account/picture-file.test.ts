import { describe, expect, it } from "vitest";

import {
  acceptedPictureType,
  maxPictureSide,
  pictureHeader,
  pictureType,
} from "./picture-file";

const bytes = (...values: number[]) => new Uint8Array(values);
const text = (value: string) => new TextEncoder().encode(value);

describe("pictureType", () => {
  it("knows the three accepted types by their first bytes", () => {
    expect(pictureType(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0))).toBe("image/jpeg");
    expect(
      pictureType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0)),
    ).toBe("image/png");
    expect(pictureType(text("RIFF\u0001\u0002\u0003\u0004WEBPVP8 "))).toBe(
      "image/webp",
    );
  });

  it("refuses an SVG, which can carry a script", () => {
    expect(
      pictureType(text('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
    ).toBeNull();
    expect(pictureType(text('<?xml version="1.0"?><svg/>'))).toBeNull();
  });

  it("refuses a program, a page and a GIF, whatever the file says it is", () => {
    expect(pictureType(text("MZ\u0090\u0000"))).toBeNull();
    expect(pictureType(text("<!doctype html><script>"))).toBeNull();
    expect(pictureType(text("GIF89a"))).toBeNull();
  });

  it("refuses another RIFF file, which is not a WebP", () => {
    expect(
      pictureType(text("RIFF\u0001\u0002\u0003\u0004WAVEfmt ")),
    ).toBeNull();
  });

  it("refuses an empty file and one cut before its signature ends", () => {
    expect(pictureType(new Uint8Array())).toBeNull();
    expect(pictureType(bytes(0xff, 0xd8))).toBeNull();
    expect(pictureType(bytes(0x89, 0x50, 0x4e))).toBeNull();
  });
});

const be16 = (value: number) => [value >> 8, value & 0xff];
const be32 = (value: number) => [
  ...be16(value >>> 16),
  ...be16(value & 0xffff),
];
const le24 = (value: number) => [
  value & 0xff,
  (value >> 8) & 0xff,
  value >> 16,
];
const codes = (value: string) => [...value].map((c) => c.charCodeAt(0));

/** A JPEG as an encoder writes it: a JFIF segment, the frame with its size, then the scan. */
function jpeg(width: number, height: number, options: { fill?: boolean } = {}) {
  // prettier-ignore
  return bytes(
    0xff, 0xd8,
    // APP0 "JFIF", 16 bytes long.
    0xff, 0xe0, ...be16(16), ...codes("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0,
    // A restart marker has no length, and a marker may follow fill bytes.
    0xff, 0xd0,
    // A Huffman table (C4) sits among the frame markers and has no size.
    0xff, 0xc4, ...be16(5), 0, 1, 2,
    ...(options.fill ? [0xff, 0xff] : []),
    // SOF2 (progressive): length 17, precision 8, height, width, three components.
    0xff, 0xc2, ...be16(17), 8, ...be16(height), ...be16(width), 3,
    1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
    0xff, 0xda, ...be16(8), 1, 1, 0, 0, 0x3f, 0,
  );
}

const chunk = (type: string, data: number[] = []) => [
  ...be32(data.length),
  ...codes(type),
  ...data,
  // The CRC is not read.
  0,
  0,
  0,
  0,
];

/** A PNG: its signature, the `IHDR` with the size, what comes before the image data, `IDAT`. */
function png(width: number, height: number, before: number[][] = []) {
  // prettier-ignore
  return bytes(
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk("IHDR", [...be32(width), ...be32(height), 8, 6, 0, 0, 0]),
    ...before.flat(),
    ...chunk("IDAT", [0x78, 0x9c]),
  );
}

const riff = (rest: number[]) =>
  bytes(...codes("RIFF"), 0x70, 2, 0, 0, ...codes("WEBP"), ...rest);

// The first bytes of WebP files written by sharp 0.35.5 (libwebp), 640 by 480 unless said.
// prettier-ignore
const lossyWebp = riff([
  ...codes("VP8 "), 0x64, 2, 0, 0, 0xf0, 0x43, 0, 0x9d, 0x01, 0x2a, 0x80, 0x02, 0xe0, 0x01, 0x3e, 0x6d,
]);
// prettier-ignore
const losslessWebp = riff([
  ...codes("VP8L"), 0x24, 0, 0, 0, 0x2f, 0x7f, 0xc2, 0x77, 0, 7, 0x50, 0x8f, 0x22, 0xd7,
]);
// Two frames of 40 by 30.
// prettier-ignore
const animatedWebp = riff([
  ...codes("VP8X"), 0x0a, 0, 0, 0, 0x02, 0, 0, 0, 0x27, 0, 0, 0x1d, 0, 0, 0x41, 0x4e,
]);
// prettier-ignore
const vp8l = (width: number, height: number) => {
  const bits = (width - 1) | ((height - 1) << 14);
  // Five bytes and one of padding: the signature and the two sizes.
  // prettier-ignore
  return [
    ...codes("VP8L"), 5, 0, 0, 0,
    0x2f, bits & 0xff, (bits >>> 8) & 0xff, (bits >>> 16) & 0xff, bits >>> 24, 0,
  ];
};
// A still extended WebP: the canvas, a colour profile of an odd size (padded), then its picture,
// which says `inner` as its own size.
// prettier-ignore
const extendedWebp = (width: number, height: number, inner = [width, height]) =>
  riff([
    ...codes("VP8X"), 0x0a, 0, 0, 0, 0x20, 0, 0, 0,
    ...le24(width - 1), ...le24(height - 1),
    ...codes("ICCP"), 3, 0, 0, 0, 1, 2, 3, 0,
    ...vp8l(inner[0] ?? 1, inner[1] ?? 1),
  ]);

describe("pictureHeader", () => {
  it("reads the size of a JPEG from its frame, after fill bytes and markers with no length", () => {
    expect(pictureHeader(jpeg(640, 480), "image/jpeg")).toEqual({
      width: 640,
      height: 480,
      animated: false,
    });
    expect(pictureHeader(jpeg(512, 512, { fill: true }), "image/jpeg")).toEqual(
      { width: 512, height: 512, animated: false },
    );
  });

  it("reads the size of a PNG, and says an APNG is animated", () => {
    expect(pictureHeader(png(640, 480), "image/png")).toEqual({
      width: 640,
      height: 480,
      animated: false,
    });
    const apng = png(640, 480, [chunk("acTL", [...be32(2), ...be32(0)])]);
    expect(pictureHeader(apng, "image/png")?.animated).toBe(true);
    // An `acTL` after the image data is not an animation a decoder reads.
    expect(
      pictureHeader(
        bytes(...png(640, 480), ...chunk("acTL", be32(2))),
        "image/png",
      )?.animated,
    ).toBe(false);
  });

  it("reads the three kinds of WebP, and the animation flag of the extended one", () => {
    const still = { width: 640, height: 480, animated: false };
    expect(pictureHeader(lossyWebp, "image/webp")).toEqual(still);
    expect(pictureHeader(losslessWebp, "image/webp")).toEqual(still);
    expect(pictureHeader(extendedWebp(640, 480), "image/webp")).toEqual(still);
    expect(pictureHeader(animatedWebp, "image/webp")).toEqual({
      width: 40,
      height: 30,
      animated: true,
    });
  });
});

describe("acceptedPictureType", () => {
  it("takes the 512 px JPEG the page sends, and still pictures up to the longest side", () => {
    expect(acceptedPictureType(jpeg(512, 512))).toBe("image/jpeg");
    expect(acceptedPictureType(jpeg(maxPictureSide, 1))).toBe("image/jpeg");
    expect(acceptedPictureType(png(1, maxPictureSide))).toBe("image/png");
    expect(acceptedPictureType(lossyWebp)).toBe("image/webp");
    expect(acceptedPictureType(losslessWebp)).toBe("image/webp");
    expect(
      acceptedPictureType(extendedWebp(maxPictureSide, maxPictureSide)),
    ).toBe("image/webp");
  });

  it("refuses a header that says a huge size, or a side of 0", () => {
    expect(acceptedPictureType(jpeg(maxPictureSide + 1, 10))).toBeNull();
    expect(acceptedPictureType(jpeg(10, 0))).toBeNull();
    expect(acceptedPictureType(png(100_000, 100_000))).toBeNull();
    expect(acceptedPictureType(png(0, 10))).toBeNull();
    expect(acceptedPictureType(extendedWebp(16_384, 16_384))).toBeNull();
    expect(
      acceptedPictureType(extendedWebp(10, maxPictureSide + 1)),
    ).toBeNull();
  });

  it("refuses a still extended WebP whose picture says another size than its canvas, or has none", () => {
    expect(
      acceptedPictureType(extendedWebp(512, 512, [16_384, 16_384])),
    ).toBeNull();
    expect(acceptedPictureType(extendedWebp(512, 512, [512, 511]))).toBeNull();
    expect(acceptedPictureType(extendedWebp(512, 512, [511, 512]))).toBeNull();
    // Cut after the colour profile, before the picture.
    expect(
      acceptedPictureType(extendedWebp(512, 512).subarray(0, 42)),
    ).toBeNull();
  });

  it("refuses an animated WebP and an APNG", () => {
    expect(acceptedPictureType(animatedWebp)).toBeNull();
    expect(
      acceptedPictureType(
        png(64, 64, [chunk("acTL", [...be32(2), ...be32(0)])]),
      ),
    ).toBeNull();
  });

  it("refuses a header cut before its size, and one that never says it", () => {
    const whole = jpeg(512, 512);
    // Cut inside the frame, after the first byte of its width (the frame starts at byte 29).
    expect(acceptedPictureType(whole.subarray(0, 37))).toBeNull();
    // The scan starts before any frame.
    expect(
      acceptedPictureType(bytes(0xff, 0xd8, 0xff, 0xda, ...be16(8), 0, 0)),
    ).toBeNull();
    // A frame after the scan started, which a decoder never reads as the size.
    const frame = [...jpeg(512, 512).subarray(29, 48)];
    // prettier-ignore
    expect(
      acceptedPictureType(bytes(0xff, 0xd8, 0xff, 0xda, ...be16(8), 1, 1, 0, 0, 0x3f, 0, ...frame)),
    ).toBeNull();
    // A stuffed zero or a reserved marker whose "length" would skip a huge frame a decoder reads.
    const huge = [...jpeg(30_000, 30_000).subarray(29, 48)];
    for (const marker of [0x00, 0x02, 0xbf]) {
      // prettier-ignore
      expect(
        acceptedPictureType(bytes(0xff, 0xd8, 0xff, marker, ...be16(2 + huge.length), ...huge, ...frame)),
      ).toBeNull();
    }
    // A file of several pictures (MPO), whose other pictures are never measured.
    // prettier-ignore
    expect(
      acceptedPictureType(bytes(0xff, 0xd8, 0xff, 0xe2, ...be16(8), ...codes("MPF"), 0, 0x4d, 0x4d, ...frame)),
    ).toBeNull();
    // A segment that does not start with a marker, even when a frame follows it.
    expect(
      acceptedPictureType(
        bytes(
          0xff,
          0xd8,
          0xff,
          0xe0,
          ...be16(4),
          0,
          0,
          0x12,
          ...frame.slice(1),
        ),
      ),
    ).toBeNull();
    // A PNG with no image data, and one cut inside the IHDR.
    expect(acceptedPictureType(png(64, 64).subarray(0, 40))).toBeNull();
    expect(acceptedPictureType(png(64, 64).subarray(0, 20))).toBeNull();
    // A PNG whose first chunk is not the IHDR.
    // prettier-ignore
    expect(
      acceptedPictureType(bytes(...png(64, 64).subarray(0, 8), ...chunk("IDAT", [...be32(64), ...be32(64), 8, 6, 0, 0, 0]))),
    ).toBeNull();
    // WebPs cut inside their size, and a lossy one with no key frame.
    expect(acceptedPictureType(lossyWebp.subarray(0, 29))).toBeNull();
    expect(acceptedPictureType(losslessWebp.subarray(0, 24))).toBeNull();
    expect(
      acceptedPictureType(extendedWebp(40, 30).subarray(0, 26)),
    ).toBeNull();
    const noKeyFrame = lossyWebp.slice();
    noKeyFrame[23] = 0;
    expect(acceptedPictureType(noKeyFrame)).toBeNull();
    // A lossless WebP without its signature byte, and a WebP chunk that is not an image.
    const noSignature = losslessWebp.slice();
    noSignature[20] = 0;
    expect(acceptedPictureType(noSignature)).toBeNull();
    expect(
      acceptedPictureType(riff([...codes("ALPH"), ...new Array(18).fill(0)])),
    ).toBeNull();
  });
});
