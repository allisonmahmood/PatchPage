import { AzureBlobObjectStorage } from "./azure-blob.js";
import { FileSystemObjectStorage } from "./filesystem.js";
import type { ObjectStorage, StorageOptions } from "./types.js";

export function createObjectStorage(options: StorageOptions): ObjectStorage {
  if (options.driver === "azure-blob") {
    return new AzureBlobObjectStorage({
      account: options.azureStorageAccount,
      container: options.azureStorageContainer,
      connectionString: options.azureStorageConnectionString
    });
  }

  return new FileSystemObjectStorage(options.storageDir);
}
