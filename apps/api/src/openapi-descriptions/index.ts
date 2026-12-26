import { contract, mcpToolName } from "@courselit/api-contract";
import { OPERATION_DESCRIPTIONS } from "../mcp-tools/operation-descriptions.js";
import { LEARNER_ACCOUNT_DESCRIPTIONS } from "./learner-account.js";
import { LEARNER_COMMUNITY_DESCRIPTIONS } from "./learner-community.js";
import { SCHOOL_DESCRIPTIONS } from "./school.js";

/** Text written for the API reference. It wins over the text of an AI tool. */
export const REFERENCE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  ...LEARNER_ACCOUNT_DESCRIPTIONS,
  ...LEARNER_COMMUNITY_DESCRIPTIONS,
  ...SCHOOL_DESCRIPTIONS,
};

const endpointByTool = new Map(
  Object.entries(contract as unknown as Record<string, { method: string; path: string }>).map(
    ([operationId, { method, path }]) => [
      mcpToolName(operationId),
      `\`${method} ${path.replace(/:(\w+)/g, "{$1}")}\``,
    ],
  ),
);

/** Wording only an AI assistant needs, and what an API client reads instead. */
const ASSISTANT_WORDING = [
  [" For several page lessons at once, prefer apply_course_outline.", ""],
  [" as the connected user", ""],
  [
    "which means the user confirmed these people agreed to marketing email; ask them first",
    "which states that these people agreed to marketing email",
  ],
  ["; zip is for the download button", "; zip packs the same data into an archive"],
] as const;

/** An AI tool's description for people who call the API: tools become their
 * endpoints, and advice to check with the user first is left out. */
function forApiClients(description: string): string {
  return ASSISTANT_WORDING.reduce<string>(
    (text, [wording, instead]) => text.replace(wording, instead),
    description,
  )
    .replace(/ ?[^.]*\b[Cc]onfirm with the user first\./g, "")
    .replace(/\b[a-z]+(?:_[a-z]+)+\b/g, (name) => endpointByTool.get(name) ?? name)
    .trim();
}

/** What the API reference says about an operation. */
export function operationReference(operationId: string): string | undefined {
  const written = REFERENCE_DESCRIPTIONS[operationId];
  if (written) return written;
  const tool = OPERATION_DESCRIPTIONS[operationId];
  return tool ? forApiClients(tool) : undefined;
}

const TITLES: Readonly<Record<string, string>> = {
  learnerMe: "Get the signed-in learner",
  learnerCheckout: "Start a learner checkout",
  learnerCompleteLesson: "Mark a lesson complete",
  learnerCreateDownloadLink: "Create a download link",
  learnerSignOut: "Sign a learner out",
  razorpayWebhook: "Receive Razorpay events",
  searchUnsplash: "Search Unsplash",
  stripeWebhook: "Receive Stripe events",
};

/** A title for an operation without a summary: `listApiKeys` is "List API keys". */
export function operationTitle(operationId: string): string {
  if (TITLES[operationId]) return TITLES[operationId];
  const words = operationId
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/\b(ai|api|gif|rsvp|scorm|sso)(s?)\b/g, (_, word: string, plural: string) =>
      word.toUpperCase() + plural,
    );
  return words[0]!.toUpperCase() + words.slice(1);
}
