import { describe, expect, it } from "vitest";
import {
  imageFormatForExtension,
  isDraftContentType,
  MAX_IMAGE_BYTES,
  validateImage
} from "./image-policy.js";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0x00];
const GIF = [...Buffer.from("GIF89a"), 0x01, 0x00];
const WEBP = [...Buffer.from("RIFF"), 0x24, 0x00, 0x00, 0x00, ...Buffer.from("WEBPVP8 ")];

describe("validateImage", () => {
  it.each([
    ["image/png", "png", PNG],
    ["image/jpeg", "jpg", JPEG],
    ["image/gif", "gif", GIF],
    ["image/gif", "gif", [...Buffer.from("GIF87a"), 0x01]],
    ["image/webp", "webp", WEBP]
  ])("recognizes %s by its signature", (contentType, extension, bytes) => {
    const result = validateImage(Uint8Array.from(bytes));

    expect(result).toMatchObject({ ok: true, format: { contentType, extension } });
  });

  it("refuses content that only claims to be an image", () => {
    const disguised = [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      Buffer.from("<!doctype html><title>page.png</title>"),
      // A RIFF container that is not WebP, and a signature cut short.
      Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt "),
      Buffer.from(PNG.slice(0, 7))
    ];

    for (const bytes of disguised) {
      expect(validateImage(bytes)).toEqual({
        ok: false,
        error: "Not an image PatchPage hosts. Accepted formats: PNG, JPEG, GIF, WebP."
      });
    }
  });

  it("refuses an empty file and one over the size limit", () => {
    expect(validateImage(new Uint8Array())).toEqual({ ok: false, error: "Image file is empty." });

    const atLimit = new Uint8Array(MAX_IMAGE_BYTES);
    atLimit.set(PNG);
    expect(validateImage(atLimit).ok).toBe(true);

    const overLimit = new Uint8Array(MAX_IMAGE_BYTES + 1);
    overLimit.set(PNG);
    expect(validateImage(overLimit)).toEqual({
      ok: false,
      error: `Image is ${MAX_IMAGE_BYTES + 1} bytes; maximum is ${MAX_IMAGE_BYTES} bytes.`
    });
  });
});

describe("image formats", () => {
  it("gives each format exactly one extension", () => {
    expect(imageFormatForExtension("jpg")?.contentType).toBe("image/jpeg");
    expect(imageFormatForExtension("jpeg")).toBeNull();
    expect(imageFormatForExtension("svg")).toBeNull();
  });

  it("counts a page and every hosted image format as draft content", () => {
    expect(isDraftContentType("text/html")).toBe(true);
    expect(isDraftContentType("image/webp")).toBe(true);
    expect(isDraftContentType("image/svg+xml")).toBe(false);
    expect(isDraftContentType(null)).toBe(false);
  });
});
