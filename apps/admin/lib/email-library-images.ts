/** The library files picked in this tab, by the address the email shows. */
const pickedImages = new Map<string, string>();

export function rememberLibraryImage(src: string, mediaId: string): void {
  pickedImages.set(src, mediaId);
}

export const DELETED_IMAGE_MESSAGE =
  "An image in this email was deleted from your media library. Choose another image or remove it, then save again.";

/** The addresses of every image block, also those inside conditional sections. */
function imageSources(content: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(content)) {
    for (const item of content) imageSources(item, found);
  } else if (content && typeof content === "object") {
    for (const [key, value] of Object.entries(content)) {
      if (key === "src" && typeof value === "string") found.add(value);
      else imageSources(value, found);
    }
  }
  return found;
}

/**
 * Throws when an image picked in this tab is no longer in the library. A saved
 * email protects its images from being deleted, but until the first save only
 * this tab knows about them, so they can be deleted from another one. The file
 * is then gone, though caches may still show it for a while.
 */
export async function assertPickedImagesExist(
  schoolFetch: (path: string, init?: RequestInit) => Promise<Response>,
  content: unknown,
): Promise<void> {
  const mediaIds = new Set(
    [...imageSources(content)].flatMap((src) => pickedImages.get(src) ?? []),
  );
  const missing = await Promise.all(
    [...mediaIds].map(async (id) => {
      try {
        const response = await schoolFetch(`/api/v1/media/${encodeURIComponent(id)}`, {
          credentials: "include",
          cache: "no-store",
        });
        return response.status === 404;
      } catch {
        // Not knowing is no reason to refuse the save.
        return false;
      }
    }),
  );
  if (missing.includes(true)) throw new Error(DELETED_IMAGE_MESSAGE);
}
