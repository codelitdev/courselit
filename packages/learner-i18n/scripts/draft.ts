/**
 * Drafts missing translations with Claude.
 *
 *   bun run --filter @courselit/learner-i18n i18n:draft        # all languages
 *   bun run --filter @courselit/learner-i18n i18n:draft -- de  # one language
 *
 * For each language, it sends the English text of every key the catalogue
 * lacks, with the glossary, and writes back only translations that parse as
 * ICU and keep the English arguments and tags. Existing translations are never
 * changed. Review the diff like any other change.
 *
 * Credentials: ANTHROPIC_API_KEY, or an `ant auth login` profile.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod/v4";
import {
  flattenMessages,
  translationProblem,
  unflattenMessages,
} from "../src/catalogue-checks.ts";
import {
  LEARNER_LOCALE_LABELS,
  LEARNER_LOCALES,
  type LearnerLocale,
} from "../src/locales.ts";
import { listNamespaces } from "./generate-catalogues.ts";

type MessageTree = { [key: string]: string | MessageTree };

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const messagesDir = join(root, "src", "messages");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

/** One JSON file per namespace: src/messages/<locale>/<namespace>.json. */
const namespaces = listNamespaces();
const readCatalogue = (locale: string): MessageTree =>
  Object.fromEntries(
    namespaces.map((namespace) => {
      const file = join(messagesDir, locale, `${namespace}.json`);
      return [namespace, existsSync(file) ? (readJson(file) as MessageTree) : {}];
    }),
  );
const englishTree = readCatalogue("en");
const english = flattenMessages(englishTree);
const glossary = readJson(join(root, "glossary.json")) as {
  register: Record<string, string>;
  terms: Record<string, Record<string, string>>;
  keepInEnglish: string[];
};

const Translations = z.object({
  translations: z.array(z.object({ key: z.string(), message: z.string() })),
});

const client = new Anthropic();

async function translate(
  locale: LearnerLocale,
  entries: [string, string][],
): Promise<Map<string, string>> {
  const terms = Object.entries(glossary.terms)
    .map(([term, byLocale]) => `- ${term} → ${byLocale[locale]}`)
    .join("\n");
  const system = [
    `You translate user-interface text for CourseLit, an online course platform, from English into ${LEARNER_LOCALE_LABELS[locale]} (${locale}).`,
    "The text is shown to learners: buttons, labels, messages and emails on a school's website.",
    glossary.register[locale] ?? "",
    "Messages use ICU MessageFormat. Keep every {argument}, the plural/select structure and every <tag> exactly as in the English; translate only the human-readable text, including the text inside plural and select branches. Use the plural categories this language needs.",
    `Use these terms consistently:\n${terms}`,
    `Keep these in English: ${glossary.keepInEnglish.join(", ")}.`,
    "Be concise and natural, like a well-localized consumer product. Return one translation per key, using the keys exactly as given.",
  ]
    .filter(Boolean)
    .join("\n\n");

  // If a classifier declines a request, the API retries it on a fallback model.
  const stream = client.beta.messages.stream({
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    model: "claude-opus-5-5",
    max_tokens: 64000,
    output_config: { effort: "high", format: zodOutputFormat(Translations) },
    system,
    messages: [
      {
        role: "user",
        content: JSON.stringify(entries.map(([key, message]) => ({ key, message }))),
      },
    ],
  });
  const response = await stream.finalMessage();
  if (response.stop_reason !== "end_turn") {
    throw new Error(`${locale}: stopped with ${response.stop_reason}`);
  }
  const text = response.content.find((block) => block.type === "text")?.text ?? "";
  const parsed = Translations.parse(JSON.parse(text));
  return new Map(parsed.translations.map(({ key, message }) => [key, message]));
}

const requested = process.argv.slice(2);
const targets = LEARNER_LOCALES.filter(
  (locale) => locale !== "en" && (requested.length === 0 || requested.includes(locale)),
);
if (requested.length > 0 && targets.length !== requested.length) {
  console.error(`Unknown language. Use any of: ${LEARNER_LOCALES.slice(1).join(", ")}`);
  process.exit(1);
}

let failed = false;
for (const locale of targets) {
  const current = flattenMessages(readCatalogue(locale));
  const missing = [...english].filter(([key]) => !current.has(key));
  if (missing.length === 0) {
    console.log(`${locale}: complete`);
    continue;
  }

  console.log(`${locale}: drafting ${missing.length} message(s)…`);
  let drafted: Map<string, string>;
  try {
    drafted = await translate(locale, missing);
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      console.error(
        "No Claude credentials: set ANTHROPIC_API_KEY or run `ant auth login`.",
      );
      process.exit(1);
    }
    if (error instanceof Anthropic.APIError) {
      console.error(`${locale}: API error ${error.status}: ${error.message}`);
      failed = true;
      continue;
    }
    throw error;
  }

  let added = 0;
  for (const [key, source] of missing) {
    const message = drafted.get(key);
    const problem =
      message === undefined
        ? "no translation returned"
        : translationProblem(source, message);
    if (problem) {
      console.error(`  ${key}: skipped (${problem})`);
      failed = true;
      continue;
    }
    current.set(key, message!);
    added++;
  }
  const tree = unflattenMessages(current, englishTree);
  for (const namespace of namespaces) {
    writeFileSync(
      join(messagesDir, locale, `${namespace}.json`),
      `${JSON.stringify(tree[namespace] ?? {}, null, 2)}\n`,
    );
  }
  console.log(`${locale}: added ${added} of ${missing.length}`);
}

if (failed) {
  console.error("Some messages were not drafted; rerun or translate them by hand.");
  process.exit(1);
}
