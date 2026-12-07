/**
 * Where a draft's content lives: bytes under a key. The port knows nothing
 * about what the bytes are — a page and an image are stored the same way, and
 * a caller holding text encodes and decodes it itself.
 *
 * `contentType` describes the object to the store, for an operator looking at
 * it there. Serving never reads it back: the database is what says what a
 * draft's content is.
 */
export interface ObjectStorage {
  putObject(key: string, body: Uint8Array, contentType: string): Promise<void>;
  getObject(key: string): Promise<Buffer>;
  /** Idempotent: deleting an object that is already gone succeeds. */
  deleteObject(key: string): Promise<void>;
}

export interface StorageOptions {
  driver: "filesystem" | "azure-blob";
  storageDir: string;
  azureStorageAccount: string | null;
  azureStorageContainer: string | null;
  azureStorageConnectionString: string | null;
}
