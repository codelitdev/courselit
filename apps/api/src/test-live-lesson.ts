import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq, max } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { Runtime } from "./runtime.js";

/**
 * Gives a course a live lesson, which it needs before it can go live, unless
 * it has one. Returns what removes it again, for tests of a live course that
 * only want the lessons they create.
 */
export async function ensureLiveLesson(
  runtime: Pick<Runtime, "db" | "clock">,
  productPublicId: string,
): Promise<() => Promise<void>> {
  const { db, clock } = runtime;
  const [product] = await db
    .select({ id: schema.products.id, schoolId: schema.products.schoolId })
    .from(schema.products)
    .where(eq(schema.products.publicId, productPublicId))
    .limit(1);
  if (!product) throw new Error(`no product ${productPublicId}`);
  const [live] = await db
    .select({ id: schema.lessons.id })
    .from(schema.lessons)
    .where(
      and(
        eq(schema.lessons.productId, product.id),
        eq(schema.lessons.status, "published"),
      ),
    )
    .limit(1);
  if (live) return async () => {};
  const [last] = await db
    .select({ position: max(schema.lessons.position) })
    .from(schema.lessons)
    .where(eq(schema.lessons.productId, product.id));
  const now = clock.now();
  const id = uuidv7(clock);
  await db.insert(schema.lessons).values({
    id,
    publicId: createPublicId("lsn", clock),
    schoolId: product.schoolId,
    productId: product.id,
    title: "Lesson",
    type: "page",
    status: "published",
    position: (last?.position ?? 0) + 1,
    publishedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  return async () => {
    await db.delete(schema.lessons).where(eq(schema.lessons.id, id));
  };
}
