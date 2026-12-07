import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileSystemObjectStorage } from "./filesystem.js";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), "patchpage-storage-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

describe("FileSystemObjectStorage", () => {
  it("stores and reads back the exact bytes it was given", async () => {
    const storage = new FileSystemObjectStorage(tempDir);
    // Not valid UTF-8, so a text round trip anywhere on the path would corrupt it.
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe]);

    await storage.putObject("drafts/abc/versions/one.png", bytes);

    const stored = await storage.getObject("drafts/abc/versions/one.png");
    expect(Uint8Array.from(stored)).toEqual(bytes);
  });

  it("deletes objects idempotently", async () => {
    const storage = new FileSystemObjectStorage(tempDir);
    const key = "drafts/abc/versions/one.html";

    await storage.putObject(key, Buffer.from("<h1>hi</h1>"));
    await storage.deleteObject(key);
    await storage.deleteObject(key);

    await expect(storage.getObject(key)).rejects.toThrow();
  });

  it("blocks path traversal", async () => {
    const storage = new FileSystemObjectStorage(tempDir);

    await expect(storage.putObject("../escape.html", Buffer.from("<h1>bad</h1>"))).rejects.toThrow(
      "escapes"
    );
  });
});
