import { and, gt, inArray, isNull, lte, ne, or } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { AppDb } from "./types.js";

/** How long a deleted school's subdomain is kept from other accounts (S19). */
export const SUBDOMAIN_HOLD_DAYS = 90;

/** Keeps a deleted school's subdomain back. Holds that are over are dropped. */
export async function holdSubdomain(
  db: AppDb,
  input: { subdomain: string; ownerUserId: string | null },
  now: Date,
): Promise<void> {
  const held = schema.heldSubdomains;
  const heldUntil = new Date(now.getTime() + SUBDOMAIN_HOLD_DAYS * 24 * 60 * 60 * 1000);
  await db.delete(held).where(lte(held.heldUntil, now));
  await db
    .insert(held)
    .values({ ...input, heldUntil })
    .onConflictDoUpdate({
      target: held.subdomain,
      set: { ownerUserId: input.ownerUserId, heldUntil },
    });
}

/**
 * Which of these subdomains `userId` can't take because of a hold. Ask after
 * looking for a school with the name: a cleanup removes the school and adds
 * the hold in one transaction, so asking in this order misses neither.
 */
export async function subdomainsHeldFrom(
  db: AppDb,
  subdomains: string[],
  userId: string,
  now: Date,
): Promise<string[]> {
  const held = schema.heldSubdomains;
  const rows = await db
    .select({ subdomain: held.subdomain })
    .from(held)
    .where(
      and(
        inArray(held.subdomain, subdomains),
        gt(held.heldUntil, now),
        or(isNull(held.ownerUserId), ne(held.ownerUserId, userId)),
      ),
    );
  return rows.map((row) => row.subdomain);
}
