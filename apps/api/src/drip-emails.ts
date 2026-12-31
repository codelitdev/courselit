import { type Clock, uuidv7 } from "@codelitdev/platform";
import { and, asc, eq } from "drizzle-orm";
import type { Logger } from "pino";
import { sectionUnlockAt } from "./catalog.js";
import * as schema from "./db/schema/index.js";
import { schoolLearnerTranslator } from "./learner-translator.js";
import { createLearnerNotifications } from "./notifications.js";
import type { AppDb } from "./types.js";

/** The learner notification a section unlock sends. */
export const SECTION_UNLOCKED_NOTIFICATION_TYPE = "course_section_unlocked";

type NotifySectionUnlocked = (
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId: string;
    section: { title: string };
    product: { publicId: string; title: string };
  },
  clock: Clock,
) => Promise<(() => void) | undefined>;

/**
 * Tells a learner a dripped section is open, in the app and by email. The
 * text is CourseLit's own, in the school's learner language: schools only
 * choose whether it is sent, so no school-written content goes out as
 * platform mail. The learner's notification settings decide the channels.
 * Returns what shows it on their open pages and devices, to call once the
 * caller has committed.
 */
export const notifySectionUnlocked: NotifySectionUnlocked = async (db, input, clock) => {
  const { t } = await schoolLearnerTranslator(db, input.schoolId);
  const body = t("emails.learnerNotifications.sectionUnlockedBody", {
    section: input.section.title,
    product: input.product.title,
  });
  const created = await createLearnerNotifications(
    db,
    input.schoolId,
    [
      {
        schoolAccountId: input.schoolAccountId,
        type: SECTION_UNLOCKED_NOTIFICATION_TYPE,
        title: t("emails.learnerNotifications.sectionUnlockedTitle"),
        body,
        href: `/dashboard/courses/${encodeURIComponent(input.product.publicId)}`,
        email: {
          subject: t("emails.learnerNotifications.sectionUnlockedSubject", {
            product: input.product.title,
          }),
          paragraphs: [body],
          steps: [],
          buttonLabel: t("emails.learnerNotifications.sectionUnlockedButton"),
        },
      },
    ],
    clock,
  );
  return () => created.deliver();
};

/**
 * A learner can have several memberships of one product, such as one of their
 * own and one from a community plan. Keeps the oldest of each learner: their
 * access started then, so its section unlocks are the first they get.
 */
export function oldestPerLearner<
  T extends { membership: { id: string; schoolAccountId: string; createdAt: Date } },
>(rows: readonly T[]): T[] {
  const oldest = new Map<string, T>();
  for (const row of rows) {
    const kept = oldest.get(row.membership.schoolAccountId)?.membership;
    const age = kept ? row.membership.createdAt.getTime() - kept.createdAt.getTime() : -1;
    if (age < 0 || (age === 0 && row.membership.id < kept!.id)) {
      oldest.set(row.membership.schoolAccountId, row);
    }
  }
  return [...oldest.values()];
}

/**
 * Notifies learners whose dripped section has unlocked. Each learner hears
 * about a section at most once, and only for unlocks after they joined and
 * after the school turned the notification on for it. Nobody is told while
 * the course is offline or the section has no published lesson; they are once
 * there is something to open.
 */
export async function processDripEmails(
  db: AppDb,
  clock: Clock,
  options: {
    logger?: Pick<Logger, "warn" | "info">;
    limit?: number;
    notify?: NotifySectionUnlocked;
  } = {},
): Promise<number> {
  const now = clock.now();
  const limit = options.limit ?? 200;
  const notify = options.notify ?? notifySectionUnlocked;

  const sections = await db
    .select()
    .from(schema.productSections)
    .where(
      and(
        eq(schema.productSections.dripEmailEnabled, true),
        eq(schema.productSections.dripEnabled, true),
      ),
    );

  let sent = 0;
  const sectionsByProduct = new Map<
    string,
    (typeof schema.productSections.$inferSelect)[]
  >();
  for (const section of sections) {
    if (sent >= limit) break;
    if (!section.dripEmailEnabledAt) continue;
    const enabledAt = section.dripEmailEnabledAt;

    let productSections = sectionsByProduct.get(section.productId);
    if (!productSections) {
      productSections = await db
        .select()
        .from(schema.productSections)
        .where(eq(schema.productSections.productId, section.productId))
        .orderBy(asc(schema.productSections.position));
      sectionsByProduct.set(section.productId, productSections);
    }
    const [product] = await db
      .select({ publicId: schema.products.publicId, title: schema.products.title })
      .from(schema.products)
      .where(
        and(
          eq(schema.products.id, section.productId),
          eq(schema.products.status, "published"),
        ),
      )
      .limit(1);
    if (!product) continue;
    const [openLesson] = await db
      .select({ id: schema.lessons.id })
      .from(schema.lessons)
      .where(
        and(
          eq(schema.lessons.sectionId, section.id),
          eq(schema.lessons.status, "published"),
        ),
      )
      .limit(1);
    if (!openLesson) continue;

    const activeMemberships = await db
      .select({ membership: schema.learnerMemberships, account: schema.schoolAccounts })
      .from(schema.learnerMemberships)
      .innerJoin(
        schema.schoolAccounts,
        eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId),
      )
      .where(
        and(
          eq(schema.learnerMemberships.schoolId, section.schoolId),
          eq(schema.learnerMemberships.entityType, "product"),
          eq(schema.learnerMemberships.entityId, product.publicId),
          eq(schema.learnerMemberships.status, "active"),
        ),
      );
    if (activeMemberships.length === 0) continue;
    const memberships = oldestPerLearner(activeMemberships);

    // Through any of the learner's memberships, including ones that ended.
    const delivered = await db
      .selectDistinct({ schoolAccountId: schema.learnerMemberships.schoolAccountId })
      .from(schema.sectionDripEmailDeliveries)
      .innerJoin(
        schema.learnerMemberships,
        eq(schema.learnerMemberships.id, schema.sectionDripEmailDeliveries.membershipId),
      )
      .where(eq(schema.sectionDripEmailDeliveries.sectionId, section.id));
    const toldAccountIds = new Set(delivered.map((row) => row.schoolAccountId));

    const due = memberships.filter(({ membership, account }) => {
      if (toldAccountIds.has(account.id) || account.status === "deletion_pending") {
        return false;
      }
      const unlockAt = sectionUnlockAt(
        productSections!,
        section.id,
        membership.createdAt,
      );
      // A section that was already open when the learner joined isn't news.
      return Boolean(
        unlockAt &&
          unlockAt <= now &&
          unlockAt >= enabledAt &&
          unlockAt > membership.createdAt,
      );
    });

    for (const { membership } of due) {
      if (sent >= limit) break;
      const unlockedAt = sectionUnlockAt(
        productSections,
        section.id,
        membership.createdAt,
      )!;
      try {
        // The claim keeps concurrent workers from notifying twice. It is saved
        // with the notification and its queued email, so a worker stopped in
        // between leaves neither, and the next run tells this learner.
        const deliver = await db.transaction(async (transaction) => {
          const tx = transaction as unknown as AppDb;
          const claimed = await tx
            .insert(schema.sectionDripEmailDeliveries)
            .values({
              id: uuidv7(clock),
              schoolId: section.schoolId,
              sectionId: section.id,
              membershipId: membership.id,
              unlockedAt,
              createdAt: now,
            })
            .onConflictDoNothing()
            .returning({ id: schema.sectionDripEmailDeliveries.id });
          if (claimed.length === 0) return null;
          return notify(
            tx,
            {
              schoolId: section.schoolId,
              schoolAccountId: membership.schoolAccountId,
              section: { title: section.title },
              product,
            },
            clock,
          );
        });
        if (deliver === null) continue;
        deliver?.();
        sent += 1;
      } catch (error) {
        options.logger?.warn(
          {
            schoolId: section.schoolId,
            sectionId: section.publicId,
            error: error instanceof Error ? error.message : String(error),
          },
          "section unlock notification failed",
        );
      }
    }
  }
  return sent;
}
