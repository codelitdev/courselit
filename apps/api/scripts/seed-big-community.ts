/**
 * DEV ONLY. Fills the seeded "School A" community with a big, realistic
 * community, to find what breaks at scale:
 *
 *   bun scripts/seed-big-community.ts            # seed (skips if already seeded)
 *   bun scripts/seed-big-community.ts --reset    # remove, then seed again
 *   bun scripts/seed-big-community.ts --remove   # remove everything it added
 *
 * Run from apps/api with DATABASE_URL set (bun loads apps/api/.env). Refuses
 * to run when NODE_ENV is production.
 *
 * What it adds (all removable; see `remove`):
 * - 1,500 learners `bigc-0001@bulk.example.com`... with a community membership
 *   each (mostly active; 50 pending, 20 rejected, 10 banned; plans spread over
 *   the community's plans; a few moderators and muted members), member
 *   directory profiles for some, notification settings and preferences, feed
 *   visits and space follows.
 * - Five spaces (`bigc-*` slugs, one locked to the paid plans).
 * - ~90 days of activity: 3,000 posts, 20,000 comments and replies, 40,000
 *   reactions, polls with many votes, saved posts, mentions, reports.
 * - The points ledger as the product writes it (post, comment, reaction
 *   received with the daily cap, poll vote, event RSVP, challenge bonus),
 *   three challenges with participants and completions.
 * - 30 events (community and public, past and upcoming, `join_url` on
 *   meet.bulk.example.com) with RSVPs.
 * - In-app notifications, pending digest items, and the activities rows the
 *   write paths record.
 *
 * Everything it writes on its own content only: seeded comments, reactions
 * and votes land on seeded posts, so removal leaves the rest untouched.
 */
import { dayInTimeZone } from "@courselit/api-contract";
import { mentionTextNode } from "@courselit/api-contract/community-mentions";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import * as schema from "../src/db/schema/index.js";
import type { AppDb } from "../src/types.js";

const SCHOOL_ID = "11111111-1111-4111-8111-111111111111";
const EMAIL_DOMAIN = "bulk.example.com";
const EMAIL_LIKE = `bigc-%@${EMAIL_DOMAIN}`;
const SPACE_SLUG_PREFIX = "bigc-";
const EVENT_URL_PREFIX = "https://meet.bulk.example.com/";
const CHALLENGE_MARK = "(seeded: big community)";

const N_LEARNERS = 1500;
const N_PENDING = 50;
const N_REJECTED = 20;
const N_BANNED = 10;
const N_MODERATORS = 5;
const N_MUTED = 5;
const N_POSTS = 3000;
const N_COMMENTS = 20000;
const N_REACTIONS = 40000;
const N_EVENTS = 30;
const N_SAVED = 3000;
const DAYS = 90;

if (process.env.NODE_ENV === "production") throw new Error("refusing: NODE_ENV=production");
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL_REQUIRED");

const args = new Set(process.argv.slice(2));
const client = new Client({ connectionString: databaseUrl });
await client.connect();
const db = drizzle(client, { schema }) as unknown as AppDb;

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

let seed = 0x5eed1234;
function rand(): number {
  // mulberry32: reproducible runs
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const randInt = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}
/** Picks by weight; `cumulative` is the running sum of the weights. */
function weightedPicker<T>(items: readonly T[], weights: readonly number[]) {
  const cumulative: number[] = [];
  let total = 0;
  for (const w of weights) {
    total += w;
    cumulative.push(total);
  }
  return () => {
    const r = rand() * total;
    let lo = 0;
    let hi = cumulative.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumulative[mid]! < r) lo = mid + 1;
      else hi = mid;
    }
    return items[lo]!;
  };
}
const at = (date: Date) => ({ now: () => date });
const id = (date: Date) => uuidv7(at(date));
const pid = (prefix: string, date: Date) => createPublicId(prefix, at(date));
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const now = new Date();
const minDate = (a: Date, b: Date) => (a < b ? a : b);

const timings: Array<[string, number, number]> = [];
async function step<T>(label: string, rows: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const result = await rows();
  const ms = performance.now() - started;
  const count = Array.isArray(result) ? result.length : typeof result === "number" ? result : 0;
  timings.push([label, count, ms]);
  console.log(`${label.padEnd(36)} ${String(count).padStart(8)} rows  ${ms.toFixed(0).padStart(7)} ms`);
  return result;
}

/** Inserts in batches under Postgres's 65,535 parameter limit. */
async function insertAll<T extends Record<string, unknown>>(
  table: Parameters<AppDb["insert"]>[0],
  rows: T[],
): Promise<T[]> {
  if (rows.length === 0) return rows;
  const columns = Object.keys(rows[0]!).length;
  const size = Math.max(1, Math.floor(60_000 / columns));
  for (let i = 0; i < rows.length; i += size) {
    await db.insert(table).values(rows.slice(i, i + size) as any);
  }
  return rows;
}

function doc(paragraphs: Array<string | Array<Record<string, unknown>>>): string {
  return JSON.stringify({
    type: "doc",
    content: paragraphs.map((p) => ({
      type: "paragraph",
      content: typeof p === "string" ? [{ type: "text", text: p }] : p,
    })),
  });
}

const FIRST = ["Aisha", "Ben", "Carla", "Dev", "Elena", "Femi", "Grace", "Hiro", "Ines", "Jamal", "Kofi", "Lena", "Mateo", "Nadia", "Omar", "Priya", "Quinn", "Rosa", "Sam", "Tara", "Uma", "Victor", "Wen", "Ximena", "Yusuf", "Zoe", "Arjun", "Bea", "Chen", "Dina", "Emil", "Farah", "Gus", "Hana", "Ivan", "Jade", "Kai", "Lior", "Maya", "Nico"];
const LAST = ["Okafor", "Silva", "Novak", "Sharma", "Kim", "Rossi", "Müller", "Haddad", "Nguyen", "Garcia", "Ivanova", "Mensah", "Tanaka", "Dubois", "Kowalski", "Mehta", "Andersen", "Costa", "Yilmaz", "Brown", "Patel", "Lopez", "Schmidt", "Ali", "Santos", "Wright", "Ito", "Moreau", "Rahman", "Fischer"];
const CITIES = ["Lisbon", "Berlin", "Lagos", "Pune", "Toronto", "São Paulo", "Nairobi", "Seoul", "Austin", "Kraków", "Manila", "Cairo", "Melbourne", ""];
const HEADLINES = ["Indie game developer", "Learning to code at 40", "Frontend engineer", "Pottery hobbyist", "Product designer", "Data analyst in training", "Teacher and maker", "Freelance illustrator", "Startup founder", "Student"];
const TOPICS = ["my first app", "the physics engine", "a pricing page", "accessibility", "TypeScript generics", "a portfolio site", "my morning routine", "the course project", "CSS grid", "testing strategy", "a side project", "Postgres indexes", "a launch checklist", "burnout", "public speaking"];
const TITLE_TEMPLATES = [
  (t: string) => `How do you approach ${t}?`,
  (t: string) => `Finally shipped ${t}!`,
  (t: string) => `Stuck on ${t}, any tips?`,
  (t: string) => `Weekly update: ${t}`,
  (t: string) => `Resources for ${t}`,
  (t: string) => `Hot take about ${t}`,
  (t: string) => `Lessons learned from ${t}`,
];
const SENTENCES = [
  "I have been working on this for a few weeks and wanted to share where I landed.",
  "The hardest part was figuring out what to cut from the first version.",
  "Happy to hear how others in the community handled the same problem.",
  "Here is what worked for me, and what I would do differently next time.",
  "I tried three approaches before one of them finally clicked.",
  "Thanks to everyone who answered my question last week, it really helped.",
  "Would love feedback, especially on the parts that feel unclear.",
  "This module of the course changed how I think about it.",
  "Not sure if this is the right space for this, mods feel free to move it.",
  "Sharing my notes in case they save someone an afternoon.",
];
const COMMENTS = [
  "Great post, thanks for sharing!",
  "This is super helpful.",
  "I ran into the same thing last month. What fixed it for me was starting smaller.",
  "Congrats on shipping! 🎉",
  "Could you share more details about your setup?",
  "Agree with this completely.",
  "I would push back a little on the second point, but overall solid advice.",
  "Saving this for later.",
  "Have you tried the approach from week 3 of the course?",
  "Love this. Keep going!",
  "Following, I have the same question.",
  "This made my day, thank you.",
];
const EMOJIS = ["👍", "❤️", "🎉", "😄", "😮", "😢"] as const;
const pickEmoji = weightedPicker(EMOJIS, [50, 20, 12, 10, 5, 3]);

// ---------------------------------------------------------------------------
// remove
// ---------------------------------------------------------------------------

async function remove(): Promise<void> {
  const accounts = await db
    .select({ id: schema.schoolAccounts.id, email: schema.schoolAccounts.email })
    .from(schema.schoolAccounts)
    .where(and(eq(schema.schoolAccounts.schoolId, SCHOOL_ID), like(schema.schoolAccounts.email, EMAIL_LIKE)));
  const ids = accounts.map((a) => a.id);
  console.log(`removing ${ids.length} seeded learners and their content`);
  await client.query("BEGIN");
  try {
    const q = (text: string, values: unknown[] = []) =>
      step(text.slice(0, 36), async () => (await client.query(text, values)).rowCount ?? 0);
    await q(`DELETE FROM events WHERE school_id = $1 AND join_url LIKE $2`, [SCHOOL_ID, `${EVENT_URL_PREFIX}%`]);
    await q(`DELETE FROM community_challenges WHERE school_id = $1 AND description LIKE $2`, [SCHOOL_ID, `%${CHALLENGE_MARK}%`]);
    if (ids.length) {
      // Point events for seeded posts/comments are by seeded accounts (cascade).
      await q(`DELETE FROM community_posts WHERE school_id = $1 AND school_account_id = ANY($2::uuid[])`, [SCHOOL_ID, ids]);
      await q(`DELETE FROM community_comments WHERE school_id = $1 AND school_account_id = ANY($2::uuid[])`, [SCHOOL_ID, ids]);
      await q(`DELETE FROM activities WHERE school_id = $1 AND actor_id = ANY($2::text[])`, [SCHOOL_ID, ids]);
      await q(`DELETE FROM community_membership_changes WHERE school_id = $1 AND school_account_id = ANY($2::uuid[])`, [SCHOOL_ID, ids]);
      await q(`DELETE FROM community_email_bans WHERE school_id = $1 AND email_digest = ANY($2::text[])`, [
        SCHOOL_ID,
        accounts.map((a) => emailDigest(a.email)),
      ]);
      await q(`DELETE FROM integration_outbox_jobs WHERE school_id = $1 AND payload->>'to' LIKE $2`, [SCHOOL_ID, EMAIL_LIKE]);
    }
    await q(`DELETE FROM community_posts WHERE school_id = $1 AND space_id IN (SELECT id FROM spaces WHERE school_id = $1 AND slug LIKE $2)`, [SCHOOL_ID, `${SPACE_SLUG_PREFIX}%`]);
    await q(`DELETE FROM spaces WHERE school_id = $1 AND slug LIKE $2`, [SCHOOL_ID, `${SPACE_SLUG_PREFIX}%`]);
    // Cascades: school_accounts and everything keyed on them.
    await q(`DELETE FROM "user" WHERE email LIKE $1`, [EMAIL_LIKE]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

function emailDigest(email: string): string {
  // community-moderation.ts communityEmailDigest
  return createHash("sha256").update(`${SCHOOL_ID}:${email.trim().toLowerCase()}`).digest("hex");
}

// ---------------------------------------------------------------------------
// seed
// ---------------------------------------------------------------------------

type Learner = {
  index: number;
  userId: string;
  accountId: string;
  publicId: string;
  email: string;
  name: string;
  joinedAt: Date;
  status: "active" | "pending" | "rejected" | "banned";
  planPublicId: string;
  planId: string;
  paid: boolean;
  weight: number;
  lastActiveAt: Date;
};

async function seedAll(): Promise<void> {
  const [community] = await db
    .select()
    .from(schema.communities)
    .where(and(eq(schema.communities.schoolId, SCHOOL_ID), sql`${schema.communities.deletedAt} is null`));
  if (!community) throw new Error("School A community not found (run the API once with SEED=1)");
  const [school] = await db.select().from(schema.schools).where(eq(schema.schools.id, SCHOOL_ID));
  const timeZone = school?.timeZone || "UTC";
  const ownerRows = await client.query(
    `SELECT sa.id, u.id AS user_id FROM memberships m JOIN school_accounts sa ON sa.id = m.school_account_id JOIN "user" u ON u.id = sa.user_id WHERE m.school_id = $1 AND m.is_owner`,
    [SCHOOL_ID],
  );
  const owner = ownerRows.rows[0] as { id: string; user_id: string };
  const plans = await db
    .select()
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, SCHOOL_ID),
        eq(schema.storefrontPlans.entityType, "community"),
        eq(schema.storefrontPlans.entityId, community.publicId),
        eq(schema.storefrontPlans.status, "active"),
      ),
    );
  if (plans.length === 0) throw new Error("community has no active plans");
  const freePlan = plans.find((p) => p.isDefault) ?? plans[0]!;
  const paidPlans = plans.filter((p) => p.amountMinor > 0);
  console.log(`community ${community.publicId}; plans: ${plans.map((p) => p.name).join(", ")}; tz ${timeZone}`);

  // ----- learners ---------------------------------------------------------
  const learners: Learner[] = [];
  const statusOrder = shuffle(
    Array.from({ length: N_LEARNERS }, (_, i) =>
      i < N_PENDING ? "pending" : i < N_PENDING + N_REJECTED ? "rejected" : i < N_PENDING + N_REJECTED + N_BANNED ? "banned" : "active",
    ) as Learner["status"][],
  );
  for (let i = 0; i < N_LEARNERS; i += 1) {
    // Most joined before the activity window; pending ones recently.
    const status = statusOrder[i]!;
    const joinedAt =
      status === "pending"
        ? new Date(now.getTime() - rand() * 10 * DAY)
        : new Date(now.getTime() - (DAYS + 30) * DAY * rand() ** 0.7);
    const r = rand();
    const plan = paidPlans.length && r < 0.35 ? (r < 0.25 ? paidPlans[0]! : paidPlans[1] ?? paidPlans[0]!) : freePlan;
    const name = `${pick(FIRST)} ${pick(LAST)}`;
    learners.push({
      index: i + 1,
      userId: randomBytes(16).toString("hex"),
      accountId: id(joinedAt),
      publicId: pid("cnt", joinedAt),
      email: `bigc-${String(i + 1).padStart(4, "0")}@${EMAIL_DOMAIN}`,
      name,
      joinedAt,
      status,
      planPublicId: plan.publicId,
      planId: plan.id,
      paid: plan.amountMinor > 0,
      // Zipf-ish activity: a few very active members, a long quiet tail.
      weight: status === "active" || status === "banned" ? 1 / (i + 1) ** 0.85 : 0,
      lastActiveAt: joinedAt,
    });
  }
  // Shuffle who is very active (weights are by index otherwise).
  const weights = shuffle(learners.map((l) => l.weight).filter((w) => w > 0));
  let wi = 0;
  for (const l of learners) if (l.weight > 0) l.weight = weights[wi++]!;
  const members = learners.filter((l) => l.status === "active" || l.status === "banned");
  const activeMembers = learners.filter((l) => l.status === "active");
  const pickAuthor = weightedPicker(members, members.map((m) => m.weight));
  const pickReactor = weightedPicker(activeMembers, activeMembers.map((m) => Math.sqrt(m.weight)));
  const byAccount = new Map(learners.map((l) => [l.accountId, l]));
  const touch = (l: Learner, when: Date) => {
    if (when > l.lastActiveAt) l.lastActiveAt = when;
  };

  // ----- spaces -----------------------------------------------------------
  const existingSpaces = await db.select().from(schema.spaces).where(eq(schema.spaces.schoolId, SCHOOL_ID));
  const general = existingSpaces.find((s) => s.slug === "general");
  const showAndTell = existingSpaces.find((s) => s.slug === "show-and-tell");
  const announcements = existingSpaces.find((s) => s.slug === "announcements");
  const maxPosition = Math.max(0, ...existingSpaces.map((s) => s.position));
  const spaceDefs = [
    { name: "Introductions", slug: "introductions", logo: "Hand", locked: false },
    { name: "Wins", slug: "wins", logo: "Trophy", locked: false },
    { name: "Q&A", slug: "q-and-a", logo: "CircleHelp", locked: false },
    { name: "Resources", slug: "resources", logo: "BookOpen", locked: false },
    { name: "Pro Lounge", slug: "pro-lounge", logo: "Crown", locked: true },
  ];
  const created = new Date(now.getTime() - (DAYS + 5) * DAY);
  const newSpaces = spaceDefs.map((def, i) => ({
    id: id(created),
    publicId: pid("spc", created),
    schoolId: SCHOOL_ID,
    name: def.name,
    slug: `${SPACE_SLUG_PREFIX}${def.slug}`,
    description: `${def.name} for the community.`,
    logo: "MessagesSquare",
    featuredImage: null,
    follow: false,
    whoCanPost: "members" as const,
    showWhenLocked: true,
    position: maxPosition + i + 1,
    createdAt: created,
    updatedAt: created,
  }));
  await step("spaces", () => insertAll(schema.spaces, newSpaces));
  const unlocks = newSpaces.map((s) => ({
    id: id(created),
    schoolId: SCHOOL_ID,
    spaceId: s.id,
    entityType: "community" as const,
    entityId: community.publicId,
    createdAt: created,
  }));
  await step("space_unlocks", () => insertAll(schema.spaceUnlocks, unlocks));
  const proLounge = newSpaces[4]!;
  if (paidPlans.length) {
    await step("space_unlock_plans", () =>
      insertAll(
        schema.spaceUnlockPlans,
        paidPlans.map((p) => ({ id: id(created), schoolId: SCHOOL_ID, unlockId: unlocks[4]!.id, paymentPlanId: p.id })),
      ),
    );
  }
  type SpaceRef = { id: string; publicId: string; name: string };
  const postSpaces: Array<[SpaceRef, number]> = [
    ...(general ? [[general, 30] as [SpaceRef, number]] : []),
    ...(showAndTell ? [[showAndTell, 10] as [SpaceRef, number]] : []),
    [newSpaces[0]!, 15],
    [newSpaces[1]!, 10],
    [newSpaces[2]!, 20],
    [newSpaces[3]!, 8],
    [proLounge, 7],
  ];
  const pickSpace = weightedPicker(postSpaces.map((s) => s[0]), postSpaces.map((s) => s[1]));

  // ----- users, accounts, memberships ------------------------------------
  await step("user", () =>
    insertAll(
      schema.user,
      learners.map((l) => ({
        id: l.userId,
        name: l.name,
        email: l.email,
        emailVerified: true,
        image: null,
        createdAt: l.joinedAt,
        updatedAt: l.joinedAt,
      })),
    ),
  );
  // lastActiveAt is written after the activity is generated (trigger-tracked).
  await step("school_accounts", () =>
    insertAll(
      schema.schoolAccounts,
      learners.map((l) => {
        const hasProfile = rand() < 0.4;
        return {
          id: l.accountId,
          publicId: l.publicId,
          schoolId: SCHOOL_ID,
          userId: l.userId,
          email: l.email,
          displayName: l.name,
          bio: hasProfile ? `${pick(SENTENCES)} ${pick(SENTENCES)}` : "",
          headline: hasProfile ? pick(HEADLINES) : "",
          location: hasProfile ? pick(CITIES) : "",
          profileLinks: hasProfile && rand() < 0.3 ? [{ label: "Website", url: `https://example.com/${l.index}` }] : [],
          avatar: null,
          status: "active" as const,
          learnerRegisteredAt: l.joinedAt,
          lastActiveAt: null,
          contactActivatedAt: null,
          sendlitContactId: null,
          deletionRequestedAt: null,
          createdAt: l.joinedAt,
          updatedAt: l.joinedAt,
        };
      }),
    ),
  );
  const moderatorIds = new Set(shuffle([...activeMembers]).slice(0, N_MODERATORS).map((l) => l.accountId));
  const mutedIds = new Set(
    shuffle(activeMembers.filter((l) => !moderatorIds.has(l.accountId))).slice(0, N_MUTED).map((l) => l.accountId),
  );
  const membershipIds = new Map<string, string>();
  await step("learner_memberships", () =>
    insertAll(
      schema.learnerMemberships,
      learners.map((l) => {
        const mid = id(l.joinedAt);
        membershipIds.set(l.accountId, mid);
        return {
          id: mid,
          publicId: pid("mbr", l.joinedAt),
          schoolId: SCHOOL_ID,
          schoolAccountId: l.accountId,
          entityType: "community" as const,
          entityId: community.publicId,
          paymentPlanId: l.planPublicId,
          // Banned ones are inserted active and banned below, so the trigger
          // records a join and a leave.
          status: (l.status === "banned" ? "active" : l.status) as "active" | "pending" | "rejected",
          role: (moderatorIds.has(l.accountId) ? "moderate" : "post") as "moderate" | "post",
          subscriptionId: null,
          subscriptionMethod: null,
          joiningReason: l.status === "pending" || l.status === "rejected" ? "I want to learn with others." : "",
          rejectionReason: l.status === "rejected" ? "Not a fit for this community." : null,
          sessionId: null,
          isIncludedInPlan: false,
          parentMembershipId: null,
          bannedUntil: null,
          statusBeforeBan: null,
          mutedAt: mutedIds.has(l.accountId) ? new Date(now.getTime() - 2 * DAY) : null,
          mutedUntil: mutedIds.has(l.accountId) ? new Date(now.getTime() + 5 * DAY) : null,
          // Already welcomed, so nothing emails 1,500 people.
          welcomeEmailSentAt: l.status === "active" || l.status === "banned" ? l.joinedAt : null,
          welcomeSeenAt: l.status === "active" && rand() < 0.8 ? l.joinedAt : null,
          onboardingDismissedAt: l.status === "active" && rand() < 0.6 ? l.joinedAt : null,
          createdAt: l.joinedAt,
          updatedAt: l.joinedAt,
        };
      }),
    ),
  );
  const banned = learners.filter((l) => l.status === "banned");
  await step("ban members", async () => {
    for (const l of banned) {
      const when = new Date(now.getTime() - randInt(1, 20) * DAY);
      await db
        .update(schema.learnerMemberships)
        .set({ status: "banned", statusBeforeBan: "active", bannedUntil: null, updatedAt: when })
        .where(eq(schema.learnerMemberships.id, membershipIds.get(l.accountId)!));
    }
    await insertAll(
      schema.communityModerationActions,
      banned.map((l) => ({
        id: id(now),
        publicId: pid("mod", now),
        schoolId: SCHOOL_ID,
        communityId: community.id,
        membershipId: membershipIds.get(l.accountId)!,
        schoolAccountId: l.accountId,
        action: "banned" as const,
        reason: "Spam",
        expiresAt: null,
        removedPosts: 0,
        removedComments: 0,
        actorUserId: owner.user_id,
        actorSchoolAccountId: null,
        createdAt: now,
      })),
    );
    await insertAll(
      schema.communityEmailBans,
      banned.map((l) => ({
        id: id(now),
        schoolId: SCHOOL_ID,
        communityId: community.id,
        emailDigest: emailDigest(l.email),
        bannedUntil: null,
        createdAt: now,
        updatedAt: now,
      })),
    );
    return banned.length;
  });
  await step("activities (joined)", () =>
    insertAll(
      schema.activities,
      learners
        .filter((l) => l.status === "active" || l.status === "banned")
        .map((l) => {
          const aid = id(l.joinedAt);
          return {
            id: aid,
            schoolId: SCHOOL_ID,
            actorId: l.accountId,
            type: "community_joined" as const,
            entityId: community.publicId,
            metadata: { communityId: community.publicId },
            dedupeKey: aid,
            createdAt: l.joinedAt,
            updatedAt: l.joinedAt,
          };
        }),
    ),
  );
  await step("community_member_profiles", () =>
    insertAll(
      schema.communityMemberProfiles,
      activeMembers
        .filter(() => rand() < 0.45)
        .map((l) => ({
          id: id(l.joinedAt),
          schoolId: SCHOOL_ID,
          communityId: community.id,
          schoolAccountId: l.accountId,
          showInDirectory: rand() < 0.8,
          customFields: Object.fromEntries(
            (community.profileFields ?? []).map((f) => [f.id, `Building ${pick(TOPICS)}`]),
          ),
          createdAt: l.joinedAt,
          updatedAt: l.joinedAt,
        })),
    ),
  );

  // ----- posts ------------------------------------------------------------
  type PostRow = typeof schema.communityPosts.$inferInsert & { id: string; createdAt: Date; schoolAccountId: string };
  const posts: PostRow[] = [];
  const recentDate = () => new Date(now.getTime() - DAYS * DAY * rand() ** 1.4);
  const mentionContent = (author: Learner, text: string) => {
    const other = pick(activeMembers);
    return {
      content: doc([[{ type: "text", text: `${text} ` }, mentionTextNode({ id: other.publicId, name: other.name })]]),
      mentioned: other.publicId === author.publicId ? null : other,
    };
  };
  const mentions: Array<{ postId: string; commentId: string | null; target: Learner; author: Learner; at: Date }> = [];
  for (let i = 0; i < N_POSTS; i += 1) {
    const space = pickSpace();
    let author = pickAuthor();
    if (space.id === proLounge.id) {
      // Only members on a paid plan can open the Pro Lounge.
      const paid = members.filter((m) => m.paid);
      author = pick(paid);
    }
    let createdAt = recentDate();
    if (createdAt < author.joinedAt) createdAt = new Date(author.joinedAt.getTime() + rand() * (now.getTime() - author.joinedAt.getTime()));
    const topic = pick(TOPICS);
    let content = doc(Array.from({ length: randInt(1, 4) }, () => pick(SENTENCES)));
    const postId = id(createdAt);
    if (rand() < 0.03) {
      const m = mentionContent(author, pick(SENTENCES));
      content = m.content;
      if (m.mentioned) mentions.push({ postId, commentId: null, target: m.mentioned, author, at: createdAt });
    }
    posts.push({
      id: postId,
      publicId: pid("pst", createdAt),
      schoolId: SCHOOL_ID,
      communityId: community.id,
      schoolAccountId: author.accountId,
      title: pick(TITLE_TEMPLATES)(topic),
      content,
      spaceId: space.id,
      gifUrls: [],
      videoUrls: [],
      poll: null,
      pinned: false,
      commentsLocked: false,
      lastActivityAt: createdAt,
      editedAt: rand() < 0.05 ? new Date(createdAt.getTime() + HOUR) : null,
      deletedAt: null,
      createdAt,
      updatedAt: createdAt,
    });
    touch(author, createdAt);
  }
  // A pinned, very busy introductions thread, and two more pinned posts.
  const intro = posts[0]!;
  intro.title = "Introduce yourself! 👋";
  intro.spaceId = newSpaces[0]!.id;
  intro.createdAt = new Date(now.getTime() - (DAYS - 1) * DAY);
  intro.lastActivityAt = intro.createdAt;
  intro.updatedAt = intro.createdAt;
  intro.pinned = true;
  posts[1]!.pinned = true;
  posts[2]!.pinned = true;
  // Polls.
  const pollPosts = posts.slice(10, 18);
  pollPosts.forEach((post, i) => {
    const labels = ["Option A", "Option B", "Option C", "Option D", "Option E"].slice(0, randInt(3, 5));
    post.title = `Poll: which ${pick(TOPICS)} should we cover next?`;
    post.spaceId = general?.id ?? post.spaceId;
    post.poll = {
      question: "",
      options: labels.map((label) => ({ id: `opt_${randomBytes(16).toString("hex")}`, label })),
      multipleChoice: i % 4 === 0,
      endsAt: i === 1 ? new Date(post.createdAt.getTime() + 3 * DAY).toISOString() : null,
      closedAt: i === 2 ? new Date(post.createdAt.getTime() + 5 * DAY).toISOString() : null,
    };
  });

  // ----- comments ---------------------------------------------------------
  // Popularity: the intro thread takes ~1,500; a long tail for the rest.
  const popularity = posts.map((p, i) => (i === 0 ? 0 : rand() ** 3 * 30 + (p.pinned ? 50 : 0) + 0.2));
  const pickPost = weightedPicker(posts, popularity);
  type CommentRow = typeof schema.communityComments.$inferInsert & { id: string; createdAt: Date; postId: string; schoolAccountId: string };
  const comments: CommentRow[] = [];
  const topLevelByPost = new Map<string, CommentRow[]>();
  const introComments = 1500;
  for (let i = 0; i < N_COMMENTS; i += 1) {
    const post = i < introComments ? intro : pickPost();
    const author = i < introComments ? pick(members) : pickAuthor();
    const tops = topLevelByPost.get(post.id) ?? [];
    const isReply = tops.length > 0 && rand() < 0.3;
    const parent = isReply ? pick(tops) : null;
    const base = parent ? parent.createdAt : post.createdAt;
    const earliest = new Date(Math.max(base.getTime(), author.joinedAt.getTime()));
    // Most replies come within a day or two; some much later.
    const delay = -Math.log(1 - rand()) * (rand() < 0.8 ? 12 * HOUR : 10 * DAY);
    const createdAt = minDate(new Date(earliest.getTime() + delay + 60_000), new Date(now.getTime() - 60_000));
    if (createdAt < earliest) continue;
    const commentId = id(createdAt);
    let content = pick(COMMENTS);
    if (rand() < 0.03) {
      const m = mentionContent(author, content);
      content = m.content;
      if (m.mentioned) mentions.push({ postId: post.id, commentId, target: m.mentioned, author, at: createdAt });
    }
    const row: CommentRow = {
      id: commentId,
      publicId: pid("cmt", createdAt),
      schoolId: SCHOOL_ID,
      communityId: community.id,
      postId: post.id,
      parentCommentId: parent?.id ?? null,
      schoolAccountId: author.accountId,
      content,
      editedAt: null,
      deletedAt: null,
      createdAt,
      updatedAt: createdAt,
    };
    comments.push(row);
    if (!parent) topLevelByPost.set(post.id, [...tops, row]);
    if (createdAt > (post.lastActivityAt as Date)) post.lastActivityAt = createdAt;
    touch(author, createdAt);
  }
  await step("community_posts", () => insertAll(schema.communityPosts, posts));
  await step("community_comments", () => insertAll(schema.communityComments, comments));
  const subscribers = new Map<string, Set<string>>();
  for (const c of comments) {
    const set = subscribers.get(c.postId) ?? new Set<string>();
    set.add(c.schoolAccountId);
    subscribers.set(c.postId, set);
  }
  await step("community_post_subscribers", () =>
    insertAll(
      schema.communityPostSubscribers,
      [...subscribers].flatMap(([postId, set]) =>
        [...set].map((schoolAccountId) => ({
          id: id(now),
          schoolId: SCHOOL_ID,
          communityId: community.id,
          postId,
          schoolAccountId,
        })),
      ),
    ),
  );
  await step("community_mentions", () =>
    insertAll(
      schema.communityMentions,
      mentions.map((m) => ({
        id: id(m.at),
        schoolId: SCHOOL_ID,
        postId: m.postId,
        commentId: m.commentId,
        contentId: m.commentId ?? m.postId,
        schoolAccountId: m.target.accountId,
        createdAt: m.at,
      })),
    ),
  );

  // ----- reactions --------------------------------------------------------
  type Target = { type: "post" | "comment" | "reply"; id: string; publicId: string; authorId: string; createdAt: Date; postPublicId: string };
  const postPublic = new Map(posts.map((p) => [p.id, p.publicId]));
  const targets: Target[] = [
    ...posts.map((p) => ({ type: "post" as const, id: p.id, publicId: p.publicId, authorId: p.schoolAccountId, createdAt: p.createdAt, postPublicId: p.publicId })),
    ...comments.map((c) => ({
      type: (c.parentCommentId ? "reply" : "comment") as Target["type"],
      id: c.id,
      publicId: c.publicId,
      authorId: c.schoolAccountId,
      createdAt: c.createdAt,
      postPublicId: postPublic.get(c.postId)!,
    })),
  ];
  const targetWeights = targets.map((t, i) => (t.type === "post" ? popularity[i]! * 2 + 2 : 0.6));
  const pickTarget = weightedPicker(targets, targetWeights);
  const reactionKeys = new Set<string>();
  type ReactionRow = { id: string; publicId: string; schoolId: string; communityId: string; entityType: Target["type"]; entityId: string; emoji: string; schoolAccountId: string; createdAt: Date };
  const reactions: Array<ReactionRow & { target: Target }> = [];
  let attempts = 0;
  while (reactions.length < N_REACTIONS && attempts < N_REACTIONS * 4) {
    attempts += 1;
    const target = pickTarget();
    const reactor = pickReactor();
    const emoji = pickEmoji();
    const key = `${target.id}|${emoji}|${reactor.accountId}`;
    if (reactionKeys.has(key)) continue;
    const earliest = new Date(Math.max(target.createdAt.getTime(), reactor.joinedAt.getTime()));
    const createdAt = minDate(new Date(earliest.getTime() + -Math.log(1 - rand()) * DAY + 1000), new Date(now.getTime() - 1000));
    if (createdAt < earliest) continue;
    reactionKeys.add(key);
    reactions.push({
      id: id(createdAt),
      publicId: pid("rct", createdAt),
      schoolId: SCHOOL_ID,
      communityId: community.id,
      entityType: target.type,
      entityId: target.id,
      emoji,
      schoolAccountId: reactor.accountId,
      createdAt,
      target,
    });
    touch(reactor, createdAt);
  }
  await step("community_reactions", () =>
    insertAll(
      schema.communityReactions,
      reactions.map(({ target: _t, ...r }) => r),
    ),
  );

  // ----- polls ------------------------------------------------------------
  type VoteRow = { id: string; schoolId: string; postId: string; optionId: string; schoolAccountId: string; createdAt: Date };
  const votes: VoteRow[] = [];
  const votersByPoll = new Map<string, Array<{ voter: Learner; at: Date }>>();
  for (const post of pollPosts) {
    const poll = post.poll!;
    const voters = shuffle([...activeMembers]).slice(0, randInt(500, 1200));
    const list: Array<{ voter: Learner; at: Date }> = [];
    const end = poll.closedAt ? new Date(poll.closedAt) : poll.endsAt ? new Date(poll.endsAt) : now;
    for (const voter of voters) {
      const earliest = new Date(Math.max(post.createdAt.getTime(), voter.joinedAt.getTime()));
      if (earliest >= end) continue;
      const when = new Date(earliest.getTime() + rand() * Math.min(end.getTime() - earliest.getTime(), 4 * DAY));
      const chosen = poll.multipleChoice
        ? shuffle([...poll.options]).slice(0, randInt(1, 3))
        : [poll.options[Math.min(poll.options.length - 1, Math.floor(rand() ** 1.5 * poll.options.length))]!];
      for (const option of chosen) {
        votes.push({ id: id(when), schoolId: SCHOOL_ID, postId: post.id, optionId: option.id, schoolAccountId: voter.accountId, createdAt: when });
      }
      list.push({ voter, at: when });
      touch(voter, when);
    }
    votersByPoll.set(post.id, list);
  }
  await step("community_poll_votes", () => insertAll(schema.communityPollVotes, votes));

  // ----- saved posts, reports ---------------------------------------------
  const savedKeys = new Set<string>();
  const saved: Array<typeof schema.communitySavedPosts.$inferInsert> = [];
  while (saved.length < N_SAVED) {
    const member = pick(activeMembers);
    const post = pickPost();
    const key = `${member.accountId}|${post.id}`;
    if (savedKeys.has(key)) continue;
    savedKeys.add(key);
    const savedAt = new Date(Math.max(post.createdAt.getTime(), member.joinedAt.getTime()) + rand() * DAY);
    saved.push({ id: id(savedAt), schoolId: SCHOOL_ID, schoolAccountId: member.accountId, postId: post.id, savedAt: minDate(savedAt, now) });
  }
  // Heavy savers: one member with 400 saved posts.
  const heavySaver = activeMembers[0]!;
  for (const post of shuffle([...posts]).slice(0, 400)) {
    const key = `${heavySaver.accountId}|${post.id}`;
    if (savedKeys.has(key)) continue;
    savedKeys.add(key);
    saved.push({ id: id(post.createdAt), schoolId: SCHOOL_ID, schoolAccountId: heavySaver.accountId, postId: post.id, savedAt: post.createdAt });
  }
  await step("community_saved_posts", () => insertAll(schema.communitySavedPosts, saved));
  const reportKeys = new Set<string>();
  const reports: Array<typeof schema.communityReports.$inferInsert> = [];
  while (reports.length < 80) {
    const reporter = pick(activeMembers);
    const onPost = rand() < 0.5;
    const post = pick(posts);
    const comment = pick(comments);
    const contentId = onPost ? post.id : comment.id;
    const key = `${contentId}|${reporter.accountId}`;
    if (reportKeys.has(key)) continue;
    reportKeys.add(key);
    const when = new Date(now.getTime() - rand() * 30 * DAY);
    const status = reports.length < 60 ? "pending" : "rejected";
    reports.push({
      id: id(when),
      publicId: pid("rpt", when),
      schoolId: SCHOOL_ID,
      communityId: community.id,
      contentType: onPost ? "post" : comment.parentCommentId ? "reply" : "comment",
      contentId,
      contentParentId: onPost ? null : comment.postId,
      schoolAccountId: reporter.accountId,
      reason: pick(["Spam", "Off-topic", "Harassment", "Self-promotion"]),
      status: status as "pending" | "rejected",
      rejectionReason: status === "rejected" ? "Looks fine." : null,
      createdAt: when,
      updatedAt: when,
    });
  }
  await step("community_reports", () => insertAll(schema.communityReports, reports));

  // ----- events -----------------------------------------------------------
  type EventRow = typeof schema.events.$inferInsert & { id: string; startsAt: Date };
  const events: EventRow[] = [];
  for (let i = 0; i < N_EVENTS; i += 1) {
    const past = i < 15;
    let startsAt = past
      ? new Date(now.getTime() - randInt(1, 85) * DAY - randInt(0, 23) * HOUR)
      : new Date(now.getTime() + randInt(2, 60) * DAY + randInt(0, 23) * HOUR);
    // One event starts within a day: the 24h reminder is due for it.
    if (i === 15) startsAt = new Date(now.getTime() + 20 * HOUR);
    const audience = i % 4 === 3 ? "public" : "community";
    const status = i === 20 ? "draft" : i === 5 || i === 22 ? "cancelled" : "published";
    const createdAt = new Date(startsAt.getTime() - 14 * DAY);
    const eventCreated = minDate(createdAt, now);
    events.push({
      id: id(eventCreated),
      publicId: pid("evt", eventCreated),
      schoolId: SCHOOL_ID,
      title: `${pick(["Office hours", "Live Q&A", "Workshop", "Co-working session", "AMA", "Demo day"])}: ${pick(TOPICS)}`,
      description: doc([pick(SENTENCES), pick(SENTENCES)]),
      startsAt,
      endsAt: new Date(startsAt.getTime() + HOUR),
      timeZone,
      joinUrl: `${EVENT_URL_PREFIX}${i + 1}`,
      recordingUrl: past && rand() < 0.5 ? `${EVENT_URL_PREFIX}recording/${i + 1}` : null,
      status: status as "draft" | "published" | "cancelled",
      audience: audience as "community" | "public",
      productId: null,
      createdBy: owner.user_id,
      publishedAt: status === "draft" ? null : eventCreated,
      cancelledAt: status === "cancelled" ? eventCreated : null,
      createdAt: eventCreated,
      updatedAt: eventCreated,
    });
  }
  await step("events", () => insertAll(schema.events, events));
  const proOnly = events.filter((e, i) => e.audience === "community" && i % 7 === 1);
  if (paidPlans.length) {
    await step("event_plans", () =>
      insertAll(
        schema.eventPlans,
        proOnly.flatMap((e) => paidPlans.map((p) => ({ id: id(now), schoolId: SCHOOL_ID, eventId: e.id, paymentPlanId: p.id }))),
      ),
    );
  }
  const rsvps: Array<typeof schema.eventRsvps.$inferInsert> = [];
  const goingByEvent: Array<{ event: EventRow; who: Learner; at: Date }> = [];
  for (const event of events) {
    if (event.status !== "published") continue;
    const pool = proOnly.includes(event) ? activeMembers.filter((m) => m.paid) : activeMembers;
    const count = Math.min(pool.length, randInt(100, 900));
    for (const who of shuffle([...pool]).slice(0, count)) {
      const going = rand() < 0.85;
      const answered = minDate(new Date(event.createdAt!.getTime() + rand() * 10 * DAY), now);
      const startedPast = event.startsAt < now;
      rsvps.push({
        id: id(answered),
        schoolId: SCHOOL_ID,
        eventId: event.id,
        schoolAccountId: who.accountId,
        response: going ? "going" : "not_going",
        goingSince: going ? answered : null,
        // Past events had their reminders; upcoming ones have not.
        reminder24hSentAt: startedPast && going ? new Date(event.startsAt.getTime() - DAY) : null,
        reminder1hSentAt: startedPast && going ? new Date(event.startsAt.getTime() - HOUR) : null,
        createdAt: answered,
        updatedAt: answered,
      });
      if (going && event.audience === "community") goingByEvent.push({ event, who, at: answered });
    }
  }
  await step("event_rsvps", () => insertAll(schema.eventRsvps, rsvps));

  // ----- challenges -------------------------------------------------------
  const wins = newSpaces[1]!;
  const introductions = newSpaces[0]!;
  const challengeDefs = [
    { title: "Share 3 wins this month", goal: "posts" as const, goalCount: 3, spaceId: wins.id, startsAt: new Date(now.getTime() - 20 * DAY), endsAt: new Date(now.getTime() + 10 * DAY), bonus: 25, participants: 300 },
    { title: "Comment 15 times in two weeks", goal: "comments" as const, goalCount: 15, spaceId: null, startsAt: new Date(now.getTime() - 10 * DAY), endsAt: new Date(now.getTime() + 4 * DAY), bonus: 40, participants: 500 },
    { title: "Introduce yourself", goal: "posts" as const, goalCount: 1, spaceId: introductions.id, startsAt: new Date(now.getTime() - 80 * DAY), endsAt: new Date(now.getTime() - 50 * DAY), bonus: 10, participants: 400 },
  ];
  const challenges = challengeDefs.map((c) => ({
    id: id(c.startsAt),
    publicId: pid("chl", c.startsAt),
    schoolId: SCHOOL_ID,
    communityId: community.id,
    title: c.title,
    description: `A community challenge. ${CHALLENGE_MARK}`,
    startsAt: c.startsAt,
    endsAt: c.endsAt,
    goal: c.goal,
    goalCount: c.goalCount,
    spaceId: c.spaceId,
    bonusPoints: c.bonus,
    createdBy: owner.user_id,
    createdAt: c.startsAt,
    updatedAt: c.startsAt,
  }));
  await step("community_challenges", () => insertAll(schema.communityChallenges, challenges));
  const postSpace = new Map(posts.map((p) => [p.id, p.spaceId]));
  const participants: Array<typeof schema.communityChallengeParticipants.$inferInsert> = [];
  const bonuses: Array<{ who: Learner; challengeId: string; points: number; at: Date }> = [];
  challengeDefs.forEach((def, i) => {
    const challenge = challenges[i]!;
    // The most active members are likelier to join.
    const pickJoiner = weightedPicker(activeMembers, activeMembers.map((m) => Math.sqrt(m.weight)));
    const joined = new Set<Learner>();
    while (joined.size < def.participants) joined.add(pickJoiner());
    for (const who of joined) {
      const items = (def.goal === "posts" ? posts : comments)
        .filter(
          (item) =>
            item.schoolAccountId === who.accountId &&
            item.createdAt >= def.startsAt &&
            item.createdAt < def.endsAt &&
            (!def.spaceId || (def.goal === "posts" ? (item as PostRow).spaceId : postSpace.get((item as CommentRow).postId)) === def.spaceId),
        )
        .map((item) => item.createdAt)
        .sort((a, b) => a.getTime() - b.getTime());
      const completedAt = items.length >= def.goalCount ? items[def.goalCount - 1]! : null;
      participants.push({ id: id(def.startsAt), schoolId: SCHOOL_ID, challengeId: challenge.id, schoolAccountId: who.accountId, joinedAt: def.startsAt, completedAt });
      if (completedAt) bonuses.push({ who, challengeId: challenge.id, points: def.bonus, at: completedAt });
    }
  });
  await step("community_challenge_participants", () => insertAll(schema.communityChallengeParticipants, participants));

  // ----- the points ledger ------------------------------------------------
  type LedgerRow = typeof schema.communityPointEvents.$inferInsert;
  const ledger: LedgerRow[] = [];
  const award = (who: string, action: LedgerRow["action"], sourceId: string, points: number, when: Date) =>
    ledger.push({
      id: id(when),
      schoolId: SCHOOL_ID,
      communityId: community.id,
      schoolAccountId: who,
      action,
      sourceId,
      points,
      revokesId: null,
      day: dayInTimeZone(when, timeZone),
      createdAt: when,
    });
  const values = { post: 5, comment: 2, reactionReceived: 1, pollVote: 1, eventRsvp: 2, ...(community.gamificationPoints as Record<string, number>) };
  for (const p of posts) award(p.schoolAccountId, "post", p.id, values.post, p.createdAt);
  for (const c of comments) award(c.schoolAccountId, "comment", c.id, values.comment, c.createdAt);
  const reactionDayTotals = new Map<string, number>();
  for (const r of [...reactions].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    if (r.target.authorId === r.schoolAccountId) continue;
    const key = `${r.target.authorId}|${dayInTimeZone(r.createdAt, timeZone)}`;
    const used = reactionDayTotals.get(key) ?? 0;
    const points = Math.min(values.reactionReceived, community.reactionPointsDailyCap - used);
    if (points <= 0) continue;
    reactionDayTotals.set(key, used + points);
    award(r.target.authorId, "reaction_received", r.id, points, r.createdAt);
  }
  for (const post of pollPosts) {
    for (const { voter, at: when } of votersByPoll.get(post.id) ?? []) {
      if (voter.accountId === post.schoolAccountId) continue;
      award(voter.accountId, "poll_vote", post.id, values.pollVote, when);
    }
  }
  for (const g of goingByEvent) award(g.who.accountId, "event_rsvp", g.event.id, values.eventRsvp, g.at);
  for (const b of bonuses) award(b.who.accountId, "challenge_bonus", b.challengeId, b.points, b.at);
  await step("community_point_events", () => insertAll(schema.communityPointEvents, ledger));

  // ----- activities (what the write paths record) -------------------------
  const activityRows = [
    ...comments.map((c) => ({
      at: c.createdAt,
      actorId: c.schoolAccountId,
      type: c.parentCommentId ? "community_reply_created" : "community_comment_created",
      entityId: c.publicId,
      metadata: { communityId: community.publicId, postId: postPublic.get(c.postId) },
    })),
    ...reactions.map((r) => ({
      at: r.createdAt,
      actorId: r.schoolAccountId,
      type: r.entityType === "post" ? "community_post_liked" : r.entityType === "reply" ? "community_reply_liked" : "community_comment_liked",
      entityId: r.target.publicId,
      metadata: { communityId: community.publicId, emoji: r.emoji },
    })),
  ].map((a) => {
    const aid = id(a.at);
    return {
      id: aid,
      schoolId: SCHOOL_ID,
      actorId: a.actorId,
      type: a.type as typeof schema.activities.$inferInsert.type,
      entityId: a.entityId,
      metadata: a.metadata,
      dedupeKey: aid,
      createdAt: a.at,
      updatedAt: a.at,
    };
  });
  await step("activities (comments, reactions)", () => insertAll(schema.activities, activityRows));

  // ----- follows, visits, notification settings ---------------------------
  const follows: Array<typeof schema.spaceFollowers.$inferInsert> = [];
  // Only members who can open Announcements follow it (it may be plan-locked).
  const announcementPlans = announcements
    ? new Set(
        (
          await client.query(
            `SELECT sp.public_id FROM space_unlocks u JOIN space_unlock_plans p ON p.unlock_id = u.id JOIN storefront_plans sp ON sp.id = p.payment_plan_id WHERE u.space_id = $1`,
            [announcements.id],
          )
        ).rows.map((row: { public_id: string }) => row.public_id),
      )
    : new Set<string>();
  for (const m of activeMembers) {
    const opensAnnouncements = announcementPlans.size === 0 || announcementPlans.has(m.planPublicId);
    if (announcements && opensAnnouncements && rand() < 0.6) follows.push({ id: id(m.joinedAt), schoolId: SCHOOL_ID, spaceId: announcements.id, schoolAccountId: m.accountId, createdAt: m.joinedAt });
    if (general && rand() < 0.25) follows.push({ id: id(m.joinedAt), schoolId: SCHOOL_ID, spaceId: general.id, schoolAccountId: m.accountId, createdAt: m.joinedAt });
    if (rand() < 0.15) follows.push({ id: id(m.joinedAt), schoolId: SCHOOL_ID, spaceId: newSpaces[2]!.id, schoolAccountId: m.accountId, createdAt: m.joinedAt });
  }
  await step("space_followers", () => insertAll(schema.spaceFollowers, follows));
  const visits: Array<typeof schema.spaceFeedVisits.$inferInsert> = [];
  for (const m of activeMembers) {
    if (rand() < 0.7) visits.push({ id: id(now), schoolId: SCHOOL_ID, schoolAccountId: m.accountId, spaceId: null, seenAt: new Date(now.getTime() - rand() * 7 * DAY) });
    if (rand() < 0.3) visits.push({ id: id(now), schoolId: SCHOOL_ID, schoolAccountId: m.accountId, spaceId: pickSpace().id, seenAt: new Date(now.getTime() - rand() * 14 * DAY) });
  }
  await step("space_feed_visits", () => insertAll(schema.spaceFeedVisits, visits));
  const digestLearners = new Set(activeMembers.filter(() => rand() < 0.25).map((m) => m.accountId));
  await step("learner_notification_settings", () =>
    insertAll(
      schema.learnerNotificationSettings,
      [...digestLearners].map((accountId) => ({
        id: id(now),
        schoolId: SCHOOL_ID,
        schoolAccountId: accountId,
        emailDelivery: "daily",
        lastDigestAt: new Date(now.getTime() - (20 + rand() * 8) * HOUR),
        createdAt: now,
        updatedAt: now,
      })),
    ),
  );
  const prefs: Array<typeof schema.learnerNotificationPreferences.$inferInsert> = [];
  for (const m of activeMembers) {
    if (rand() < 0.1) prefs.push({ id: id(now), schoolId: SCHOOL_ID, schoolAccountId: m.accountId, type: "community_post_liked", appEnabled: true, emailEnabled: false, createdAt: now, updatedAt: now });
    if (rand() < 0.05) prefs.push({ id: id(now), schoolId: SCHOOL_ID, schoolAccountId: m.accountId, type: "community_post_created", appEnabled: rand() < 0.5, emailEnabled: false, createdAt: now, updatedAt: now });
  }
  await step("learner_notification_preferences", () => insertAll(schema.learnerNotificationPreferences, prefs));

  // ----- in-app notifications ---------------------------------------------
  // What the write paths would have created: the post author on a comment,
  // the parent's author on a reply, the author on a reaction, the mentioned,
  // and space followers for posts of the last 14 days. (The product also
  // notifies every earlier commenter on each comment; that alone would be
  // ~millions of rows on the busy threads, so it is left out.)
  type Ntf = { to: string; type: string; title: string; body: string; href: string; at: Date };
  const ntfs: Ntf[] = [];
  const commentById = new Map(comments.map((c) => [c.id, c]));
  const postById = new Map(posts.map((p) => [p.id, p]));
  const spacePublic = new Map<string, string>([...existingSpaces, ...newSpaces].map((s) => [s.id, s.publicId]));
  const hrefFor = (postId: string) => `/dashboard/s/${spacePublic.get(postById.get(postId)!.spaceId!)}/${postPublic.get(postId)}`;
  for (const c of comments) {
    const post = postById.get(c.postId)!;
    if (post.schoolAccountId !== c.schoolAccountId)
      ntfs.push({ to: post.schoolAccountId, type: "community_comment", title: "New comment", body: `Someone commented on “${post.title}”.`, href: hrefFor(c.postId), at: c.createdAt });
    if (c.parentCommentId) {
      const parent = commentById.get(c.parentCommentId)!;
      if (parent.schoolAccountId !== c.schoolAccountId)
        ntfs.push({ to: parent.schoolAccountId, type: "community_reply", title: "New reply", body: `Someone replied to your comment on “${post.title}”.`, href: hrefFor(c.postId), at: c.createdAt });
    }
  }
  for (const r of reactions) {
    if (r.target.authorId === r.schoolAccountId) continue;
    const postId = r.target.type === "post" ? r.target.id : commentById.get(r.target.id)!.postId;
    ntfs.push({ to: r.target.authorId, type: r.entityType === "post" ? "community_post_liked" : r.entityType === "reply" ? "community_reply_liked" : "community_comment_liked", title: "New reaction", body: `Someone reacted to your ${r.entityType}.`, href: hrefFor(postId), at: r.createdAt });
  }
  for (const m of mentions) {
    ntfs.push({ to: m.target.accountId, type: "community_mention", title: "You were mentioned", body: `You were mentioned in “${postById.get(m.postId)!.title}”.`, href: hrefFor(m.postId), at: m.at });
  }
  const followersBySpace = new Map<string, string[]>();
  for (const f of follows) followersBySpace.set(f.spaceId, [...(followersBySpace.get(f.spaceId) ?? []), f.schoolAccountId]);
  for (const p of posts) {
    if (p.createdAt.getTime() < now.getTime() - 14 * DAY) continue;
    for (const to of followersBySpace.get(p.spaceId!) ?? []) {
      if (to === p.schoolAccountId) continue;
      ntfs.push({ to, type: "community_post_created", title: "New post", body: "There is a new post in a space you follow.", href: hrefFor(p.id), at: p.createdAt });
    }
  }
  const learnerIds = new Set(learners.map((l) => l.accountId));
  const notificationRows = ntfs
    .filter((n) => learnerIds.has(n.to))
    .map((n) => ({
      id: id(n.at),
      publicId: pid("ntf", n.at),
      schoolId: SCHOOL_ID,
      schoolAccountId: n.to,
      type: n.type,
      title: n.title,
      body: n.body,
      href: n.href,
      readAt: n.at.getTime() < now.getTime() - 7 * DAY && rand() < 0.8 ? new Date(n.at.getTime() + HOUR) : null,
      createdAt: n.at,
    }));
  await step("notifications", () => insertAll(schema.notifications, notificationRows));
  const digestTypes = new Set(["community_comment", "community_reply", "community_mention", "community_post_created", "community_post_liked", "community_comment_liked", "community_reply_liked"]);
  await step("learner_notification_digest_items", () =>
    insertAll(
      schema.learnerNotificationDigestItems,
      notificationRows
        .filter((n) => digestLearners.has(n.schoolAccountId) && digestTypes.has(n.type) && n.createdAt.getTime() > now.getTime() - DAY)
        .map((n) => ({
          id: id(n.createdAt),
          schoolId: SCHOOL_ID,
          schoolAccountId: n.schoolAccountId,
          notificationId: n.publicId,
          type: n.type,
          title: n.title,
          body: n.body,
          href: n.href,
          createdAt: n.createdAt,
          digestId: null,
          digestedAt: null,
          included: null,
        })),
    ),
  );

  // ----- last active (trigger records the activity day) --------------------
  await step("school_accounts.last_active_at", async () => {
    const pairs = learners.filter((l) => l.status !== "pending" && l.status !== "rejected");
    for (let i = 0; i < pairs.length; i += 500) {
      const chunk = pairs.slice(i, i + 500);
      await client.query(
        `UPDATE school_accounts sa SET last_active_at = v.at FROM unnest($1::uuid[], $2::timestamptz[]) AS v(id, at) WHERE sa.id = v.id`,
        [chunk.map((l) => l.accountId), chunk.map((l) => l.lastActiveAt.toISOString())],
      );
    }
    return pairs.length;
  });
  void byAccount;
}

// ---------------------------------------------------------------------------

const started = performance.now();
const [{ count: existing }] = (
  await client.query(`SELECT count(*)::int AS count FROM "user" WHERE email LIKE $1`, [EMAIL_LIKE])
).rows as Array<{ count: number }>;
if (args.has("--remove")) {
  await remove();
} else {
  if (existing > 0 && !args.has("--reset")) {
    console.log(`already seeded (${existing} bigc learners); pass --reset to reseed or --remove to remove`);
    await client.end();
    process.exit(0);
  }
  if (existing > 0) await remove();
  await client.query("BEGIN");
  try {
    await seedAll();
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  await client.query("ANALYZE");
}
console.log(`done in ${((performance.now() - started) / 1000).toFixed(1)} s`);
await client.end();
