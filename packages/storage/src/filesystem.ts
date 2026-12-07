import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ObjectStorage } from "./types.js";

export class FileSystemObjectStorage implements ObjectStorage {
  readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  // A file carries no content type, so the one the port is handed is dropped.
  async putObject(key: string, body: Uint8Array): Promise<void> {
    const filePath = this.resolveKey(key);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, body);
  }

  async getObject(key: string): Promise<Buffer> {
    return readFile(this.resolveKey(key));
  }

  async deleteObject(key: string): Promise<void> {
    await rm(this.resolveKey(key), { force: true });
  }

  private resolveKey(key: string): string {
    if (!key || key.includes("\0")) {
      throw new Error("Invalid storage key.");
    }

    const resolved = path.resolve(this.rootDir, key);
    const relative = path.relative(this.rootDir, resolved);

    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("Storage key escapes the configured storage directory.");
    }

    return resolved;
  }
}
