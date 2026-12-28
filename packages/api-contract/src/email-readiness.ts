/**
 * Decides whether a marketing email is fit to go out. New emails and new
 * blocks start with sample content; sending it untouched would mail contacts a
 * placeholder, so the API refuses it. The admin uses the same check to say why
 * before the creator tries.
 */

/** Lines of the Blank starter that tell the creator what to write. Left in,
 * one is enough to refuse the email. */
const STARTER_LINES = new Set(["add your message, links, and call to action."]);

/** The starters' headings, exactly as the templates write them. Written any
 * other way ("Start writing here" in a writing course's email) they can be
 * the creator's own words. */
const BLANK_STARTER_HEADING = "# Start writing here";
const FALLBACK_SAMPLE_HEADING = "# Your Company Name";

/** An email that has nothing but these (and the footer) is unedited. */
const PLACEHOLDER_LINES = new Set(["start writing here", ...STARTER_LINES]);

/**
 * Text in the built-in starter templates (Announcement, Newsletter and so on)
 * that tells the creator how to use the template. Left in, it would go out to
 * contacts, so one such line is enough to refuse the email. Starter lines that
 * could be real copy, such as "Welcome aboard", are not listed.
 */
const TEMPLATE_INSTRUCTION_LINES = new Set([
  "make your next announcement feel premium",
  "this layout is designed for launches, waitlist openings, seasonal updates, and event drops where the headline and cta need to carry the message clearly.",
  "why this template works",
  "thanks for joining us. this template works well for onboarding, first-touch education, getting-started checklists, and setting expectations for what comes next.",
  "products your customers are ready to buy next",
  "use this for upgrades, bundles, complementary offers, limited-time incentives, and premium add-ons that naturally follow an initial purchase.",
  "why this converts",
  "use this for curated updates, editorial roundups, key announcements, and useful links your audience will want to save.",
  "share the biggest story or insight first. a short explanation plus one strong cta is usually enough.",
  "a subtle cta to your offer or archive.",
  "fast visual hierarchy.",
  "clean body copy.",
  "strong cta treatment.",
  "enough polish to feel current without being overdesigned.",
  "relevant add-on recommendation.",
  "a premium but simple visual treatment.",
  "plenty of room for benefits, pricing, or testimonials.",
  "a quick tip or takeaway.",
  "one resource worth sharing.",
  // The sample the editors show for an email whose content can't be read.
  "this is some paragraph text.",
]);

/** A line without markdown heading, quote or bullet markers, spacing or case. */
function normalizeLine(line: string): string {
  return line
    .replace(/^\s*(#{1,6}|>|[-*](?=\s))\s*/, "")
    .replace(/[\s ]+/g, " ")
    .trim()
    .toLowerCase();
}

export type EmailReadinessProblem =
  | "subject_empty"
  | "body_empty"
  | "body_placeholder"
  | "template_text"
  | "button_link_missing"
  | "image_missing";

export const EMAIL_READINESS_MESSAGES: Record<EmailReadinessProblem, string> = {
  subject_empty: "Add a subject before sending this email.",
  body_empty: "Write the email's content before sending it.",
  body_placeholder:
    'This email still has starter text: "Start writing here" or "Add your message, links, and call to action." Replace it with your message, or remove it, before sending.',
  template_text:
    "This email still has the template's sample text. Replace it with your message before sending.",
  button_link_missing:
    "A button or link in this email doesn't go anywhere. Add its address, or remove it, before sending.",
  image_missing:
    "An image in this email hasn't been chosen. Choose one, or remove it, before sending.",
};

// Footer text is boilerplate every template carries (address and unsubscribe
// link), so it never counts as something the creator wrote.
function stripBoilerplate(text: string): string {
  return text
    .replace(/\{\{[^}]*\}\}/g, "")
    .replace(/\[\s*unsubscribe\s*\]\(\s*\)/gi, "")
    .replace(/[\s ]+/g, " ")
    .trim();
}

/** Returns the blocks of an email body, or null when it has none. The body
 * can arrive as an object, a JSON string, or wrapped in another `content`. */
function blocksOf(raw: unknown): unknown[] | null {
  let value = raw;
  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        return null;
      }
    }
    if (!value || typeof value !== "object") return null;
    const inner = (value as { content?: unknown }).content;
    if (Array.isArray(inner)) return inner;
    value = inner;
  }
  return null;
}

/** Whether a link's address goes nowhere: empty, or the "#" or "https://" the
 * editor starts it with. */
function goesNowhere(url: unknown): boolean {
  return typeof url !== "string" || /^(#|https?:\/\/)?$/i.test(url.trim());
}

const DEAD_MARKDOWN_LINK = /\]\(\s*(#|https?:\/\/)?\s*\)/i;
const UNSUBSCRIBE_LINK = /\[\s*unsubscribe\s*\]\([^)]*\)/gi;

/**
 * The text a new block starts with in the email editor. A block left as it was
 * added would reach contacts, even beside words the creator wrote; the section
 * for tagged contacts promises them a discount.
 */
const BLOCK_SAMPLES: Record<string, Record<string, string>> = {
  columns: {
    left: "**Left column**\n\nA short note.",
    right: "**Right column**\n\nAnother note.",
  },
  conditional: {
    content: "Thanks for being a customer. Here is **20% off** your next order.",
  },
  html: { code: '<p style="text-align:center">Your HTML here</p>' },
};

/** The settings that hold a block's markdown. */
const MARKDOWN_SETTINGS: Record<string, string[]> = {
  text: ["content"],
  columns: ["left", "right"],
  conditional: ["content"],
};

/** Blocks that only close or space out an email. Every template ends with a
 * footer, so these don't make an email written. */
const LAYOUT_BLOCKS = new Set(["footer", "separator", "spacer"]);

export function emailBodyProblem(
  content: unknown,
): Exclude<EmailReadinessProblem, "subject_empty"> | null {
  const blocks = blocksOf(content);
  if (!blocks) return "body_empty";
  let hasContent = false;
  let hasPlaceholder = false;
  let hasStarterText = false;
  let hasTemplateText = false;
  let hasDeadLink = false;
  let hasEmptyImage = false;

  // The starter's own lines don't count as content; anything else does.
  const readMarkdown = (markdown: string) => {
    if (DEAD_MARKDOWN_LINK.test(markdown.replace(UNSUBSCRIBE_LINK, ""))) hasDeadLink = true;
    const written = markdown
      .split(/\r?\n/)
      .filter((line) => {
        const normalized = normalizeLine(line);
        const heading = line.trim();
        if (TEMPLATE_INSTRUCTION_LINES.has(normalized) || heading === FALLBACK_SAMPLE_HEADING) {
          hasTemplateText = true;
        }
        if (STARTER_LINES.has(normalized) || heading === BLANK_STARTER_HEADING) {
          hasStarterText = true;
        }
        const isPlaceholder = PLACEHOLDER_LINES.has(normalized);
        if (isPlaceholder) hasPlaceholder = true;
        return !isPlaceholder;
      })
      .join("\n");
    if (stripBoilerplate(written)) hasContent = true;
  };

  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const { blockType, settings: rawSettings } = block as {
      blockType?: unknown;
      settings?: Record<string, unknown> | null;
    };
    const type = typeof blockType === "string" ? blockType : "";
    const settings = rawSettings ?? {};
    const text = (key: string) => {
      const value = settings[key];
      return typeof value === "string" ? value.trim() : "";
    };
    if (LAYOUT_BLOCKS.has(type)) continue;
    const samples = Object.entries(BLOCK_SAMPLES[type] ?? {});
    if (samples.some(([key, sample]) => text(key) === sample)) hasTemplateText = true;
    if (MARKDOWN_SETTINGS[type]) {
      for (const key of MARKDOWN_SETTINGS[type]) readMarkdown(text(key));
    } else if (type === "html") {
      if (text("code")) hasContent = true;
    } else if (type === "social") {
      // Profiles without an address are left out of the sent email.
      const links = Array.isArray(settings.links) ? settings.links : [];
      if (links.some((link) => !goesNowhere(link?.url))) hasContent = true;
    } else {
      // Images, buttons and the like are content the creator chose.
      hasContent = true;
      if (type === "link" && goesNowhere(settings.url)) hasDeadLink = true;
      if (type === "image" && !text("src")) hasEmptyImage = true;
    }
  }
  if (hasTemplateText) return "template_text";
  if (hasStarterText) return "body_placeholder";
  if (!hasContent) return hasPlaceholder ? "body_placeholder" : "body_empty";
  if (hasEmptyImage) return "image_missing";
  return hasDeadLink ? "button_link_missing" : null;
}

export function emailReadinessProblem(email: {
  subject?: unknown;
  content?: unknown;
}): EmailReadinessProblem | null {
  if (typeof email.subject !== "string" || !email.subject.trim()) return "subject_empty";
  return emailBodyProblem(email.content);
}

/**
 * Says which half-finished block keeps an email from being saved, even as a
 * draft: the mail service refuses a link without an address and an image
 * without a file. Null when it can be saved.
 */
export function unfinishedBlockMessage(content: unknown): string | null {
  for (const block of blocksOf(content) ?? []) {
    if (!block || typeof block !== "object") continue;
    const { blockType, settings } = block as {
      blockType?: unknown;
      settings?: { url?: unknown; src?: unknown } | null;
    };
    if (blockType === "link" && !settings?.url) {
      return "A button or link in this email has no address. Add its address, or remove it, to save the email.";
    }
    if (blockType === "image" && !settings?.src) {
      return "An image in this email hasn't been chosen. Choose one, or remove it, to save the email.";
    }
  }
  return null;
}
