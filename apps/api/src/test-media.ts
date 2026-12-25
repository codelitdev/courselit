/** The fields that save an upload, from its authorization response. Tests only. */
export function uploadIds(body: unknown): {
  uploadId: string;
  authorizationToken: string;
} {
  const { uploadId, authorizationToken } = body as Record<string, string>;
  return { uploadId: uploadId!, authorizationToken: authorizationToken! };
}
