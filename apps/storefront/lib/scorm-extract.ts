import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";

export type PackageLimits = {
  /** All files together, unpacked. */
  maxTotalBytes: number;
  maxEntries: number;
  /** Unpacked bytes held in memory at once; one larger file is unpacked alone. */
  batchBytes: number;
};

/** Far above real packages, whose media barely shrinks inside the 300 MB zip. */
export const PACKAGE_LIMITS: PackageLimits = {
  maxTotalBytes: 1024 * 1024 * 1024,
  maxEntries: 50_000,
  batchBytes: 32 * 1024 * 1024,
};

function safeZipPath(value: string): string | null {
  if (
    !value ||
    value.includes("\\") ||
    value.startsWith("/") ||
    /^[a-zA-Z]:/.test(value)
  ) {
    return null;
  }
  const segments = value.split("/").filter((segment) => segment && segment !== ".");
  if (segments.some((segment) => segment === "..") || segments.length === 0)
    return null;
  return segments.join(path.sep);
}

/**
 * Unpacks a zip into `packageDir`. Its table of contents is read and checked
 * first, so a package over the limits writes nothing; the files are then
 * unpacked a batch at a time instead of all in memory at once.
 */
export async function extractZip(
  bytes: Uint8Array,
  packageDir: string,
  limits: PackageLimits = PACKAGE_LIMITS,
): Promise<void> {
  const batches: Array<{ first: number; last: number }> = [];
  let entries = 0;
  let totalBytes = 0;
  let batchBytes = 0;
  unzipSync(bytes, {
    filter: (file) => {
      const index = entries;
      entries += 1;
      if (entries > limits.maxEntries) throw new Error("scorm_package_too_many_files");
      // A stored file is copied at its packed size, whatever size it claims.
      const size = Math.max(file.size, file.originalSize);
      totalBytes += size;
      if (totalBytes > limits.maxTotalBytes) throw new Error("scorm_package_too_large");
      const batch = batches.at(-1);
      if (batch && batchBytes + size <= limits.batchBytes) {
        batch.last = index;
        batchBytes += size;
      } else {
        batches.push({ first: index, last: index });
        batchBytes = size;
      }
      return false;
    },
  });

  await mkdir(packageDir, { recursive: true });
  const resolvedRoot = path.resolve(packageDir);
  for (const { first, last } of batches) {
    let index = -1;
    const files = unzipSync(bytes, {
      filter: () => {
        index += 1;
        return index >= first && index <= last;
      },
    });
    for (const [entryName, content] of Object.entries(files)) {
      // A folder's own entry; folders are made for the files in them.
      if (entryName.endsWith("/")) continue;
      const safePath = safeZipPath(entryName);
      if (!safePath) continue;
      const destination = path.resolve(packageDir, safePath);
      if (!destination.startsWith(`${resolvedRoot}${path.sep}`)) continue;
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, content);
    }
  }
}
