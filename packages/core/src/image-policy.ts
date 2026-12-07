/**
 * The image policy — which files PatchPage will host as an image. Shared the
 * way the HTML policy is: the CLI checks a file before it costs a request, and
 * the server decides.
 *
 * A format is recognized by its leading bytes and by nothing else. The file
 * name and the type a client declares are both things an uploader chooses; the
 * signature is what the bytes actually are, and it is the same signature a
 * browser sniffs by. The recognized format then fixes the stored content type
 * and the URL's extension, so the two can never disagree with the content.
 *
 * Nothing here decodes an image. A file with a valid signature and a corrupt
 * body is stored and shown as a broken image, which costs nothing; decoding
 * untrusted images in the server would add a parser to defend.
 *
 * SVG is absent on purpose: it is a document format that carries script, not a
 * bitmap.
 */

/** The largest image PatchPage accepts: 5 MiB. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** The content type of a page, the only draft content that is not an image. */
export const PAGE_CONTENT_TYPE = "text/html";

/**
 * Every hosted image format: the content type it is served as, the one
 * extension its URL carries, and the name an error message calls it by.
 */
export const IMAGE_FORMATS = [
  { contentType: "image/png", extension: "png", label: "PNG" },
  { contentType: "image/jpeg", extension: "jpg", label: "JPEG" },
  { contentType: "image/gif", extension: "gif", label: "GIF" },
  { contentType: "image/webp", extension: "webp", label: "WebP" }
] as const;

export type ImageFormat = (typeof IMAGE_FORMATS)[number];
export type ImageContentType = ImageFormat["contentType"];

/** What a draft's content can be: a page, or an image in a hosted format. */
export type DraftContentType = typeof PAGE_CONTENT_TYPE | ImageContentType;

export type ImageValidationResult =
  { ok: true; format: ImageFormat } | { ok: false; error: string };

export interface ValidateImageOptions {
  maxBytes?: number;
}

/** Decides whether these bytes are an image PatchPage hosts, and in which format. */
export function validateImage(
  bytes: Uint8Array,
  options: ValidateImageOptions = {}
): ImageValidationResult {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;

  if (bytes.byteLength === 0) return { ok: false, error: "Image file is empty." };
  if (bytes.byteLength > maxBytes) {
    return {
      ok: false,
      error: `Image is ${bytes.byteLength} bytes; maximum is ${maxBytes} bytes.`
    };
  }

  const format = sniffImageFormat(bytes);
  if (!format) {
    const accepted = IMAGE_FORMATS.map((candidate) => candidate.label).join(", ");
    return { ok: false, error: `Not an image PatchPage hosts. Accepted formats: ${accepted}.` };
  }
  return { ok: true, format };
}

/** The format these bytes open with, or `null` when it is none PatchPage hosts. */
export function sniffImageFormat(bytes: Uint8Array): ImageFormat | null {
  const contentType = sniffImageContentType(bytes);
  return contentType ? imageFormatForContentType(contentType) : null;
}

export function imageFormatForContentType(contentType: string): ImageFormat | null {
  return IMAGE_FORMATS.find((format) => format.contentType === contentType) ?? null;
}

export function imageFormatForExtension(extension: string): ImageFormat | null {
  return IMAGE_FORMATS.find((format) => format.extension === extension) ?? null;
}

export function isDraftContentType(value: unknown): value is DraftContentType {
  return (
    value === PAGE_CONTENT_TYPE ||
    (typeof value === "string" && imageFormatForContentType(value) !== null)
  );
}

// The signatures the WHATWG MIME Sniffing standard matches images by.
function sniffImageContentType(bytes: Uint8Array): ImageContentType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) {
    return "image/gif";
  }
  // RIFF, a four-byte length, then the WebP form type and its first chunk.
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBPVP"), 8)) {
    return "image/webp";
  }
  return null;
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.byteLength < offset + signature.length) return false;
  return signature.every((byte, index) => bytes[offset + index] === byte);
}

function ascii(text: string): number[] {
  return [...text].map((character) => character.charCodeAt(0));
}
