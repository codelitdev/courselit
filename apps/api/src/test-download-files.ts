import { type Clock, createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq, max } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { AppDb } from "./types.js";

/**
 * Gives a download a live file lesson, which it needs before it can go live
 * (the admin's launch checklist, enforced by the API).
 */
export async function addLiveDownloadFile(
  db: AppDb,
  clock: Clock,
  productPublicId: string,
  status: "draft" | "published" = "published",
): Promise<string> {
  const product = (
    await db
      .select({ id: schema.products.id, schoolId: schema.products.schoolId })
      .from(schema.products)
      .where(eq(schema.products.publicId, productPublicId))
      .limit(1)
  )[0];
  if (!product) throw new Error(`no product ${productPublicId}`);
  const last = await db
    .select({ position: max(schema.lessons.position) })
    .from(schema.lessons)
    .where(
      and(
        eq(schema.lessons.schoolId, product.schoolId),
        eq(schema.lessons.productId, product.id),
      ),
    );
  const now = clock.now();
  const publicId = createPublicId("les", clock);
  await db.insert(schema.lessons).values({
    id: uuidv7(clock),
    publicId,
    schoolId: product.schoolId,
    productId: product.id,
    title: "File",
    type: "file",
    status,
    position: (last[0]?.position ?? 0) + 1,
    publishedAt: status === "published" ? now : null,
    createdAt: now,
    updatedAt: now,
  });
  return publicId;
}
