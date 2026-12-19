import * as clack from "@clack/prompts";
import pc from "picocolors";
import { ConfigError } from "./config.ts";

export interface Choice<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

export interface TextOptions<T> {
  /** Used when the answer is empty. */
  default?: string;
  /** Shown dim in an empty field when there's no default. */
  placeholder?: string;
  /** Shown dim after the question. */
  hint?: string;
  /** Throws a ConfigError to ask again. */
  check?: (value: string) => T;
}

export interface SecretOptions {
  /** An empty answer keeps this value. */
  keep?: string;
  optional?: boolean;
  /** Shown dim after the question. */
  hint?: string;
}

export interface Spinner {
  start(message: string): void;
  stop(message: string): void;
  error(message: string): void;
}

/**
 * What the installer shows and asks. Everything goes to stderr, so stdout
 * carries only `--json`'s result.
 */
export interface Ui {
  /** The warnings shown so far, for `--json`. */
  readonly warnings: string[];
  /** Opens the session; at a terminal, under the CourseLit mark. */
  intro(title: string): void;
  /** Heads a group of questions. Only shown to a person at a terminal. */
  step(n: number, total: number, title: string): void;
  outro(message: string): void;
  info(message: string): void;
  success(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  note(message: string, title?: string): void;
  /** Ends the session after an error. Returns whether it showed the message. */
  fail(message: string): boolean;
  spinner(): Spinner;
  text<T = string>(question: string, opts?: TextOptions<T>): Promise<T>;
  /** Doesn't echo. With `keep`, an empty answer keeps the current value. */
  secret(question: string, opts?: SecretOptions): Promise<string>;
  choose<T extends string>(
    question: string,
    choices: Choice<T>[],
    defaultValue?: T,
  ): Promise<T>;
  confirm(question: string, defaultYes?: boolean): Promise<boolean>;
  close(): void;
}

/**
 * Questions need a person at a terminal. Without one (a script, CI, an AI
 * agent), the installer never asks: every answer must come as a flag, so it
 * can't hang waiting for input that never comes.
 */
export function canAsk(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(process.stdin.isTTY && process.stderr.isTTY && !env.CI);
}

const output = process.stderr;

function stopped(): never {
  clack.cancel("Stopped. Nothing was written.", { output });
  process.exit(130);
}

function answer<T>(value: T): Exclude<T, symbol> {
  if (clack.isCancel(value)) stopped();
  return value as Exclude<T, symbol>;
}

function withHint(question: string, hint?: string) {
  return hint ? `${question} ${pc.dim(`(${hint})`)}` : question;
}

function problem(check: () => unknown): string | undefined {
  try {
    check();
    return undefined;
  } catch (error) {
    if (error instanceof ConfigError) return error.message;
    throw error;
  }
}

/** CourseLit's petal mark (`apps/admin/app/icon.svg`) in its colour. */
const MARK = [
  "              ██",
  "             ▓██▓",
  "             ████",
  "            ██████",
  "           ▓██████▓",
  "     ▓▓████████████████▓▓",
  " ▓▓████████████████████████▓▓",
  "     ▓▓████████████████▓▓",
  "           ▓██████▓",
  "            ██████",
  "             ████",
  "             ▓██▓",
  "              ██",
];
const brand = (text: string) =>
  pc.isColorSupported ? `\x1b[38;2;213;89;72m${text}\x1b[39m` : text;

/** Questions and output for a person at a terminal. */
export class ClackUi implements Ui {
  readonly warnings: string[] = [];

  intro(title: string) {
    output.write(`\n${MARK.map(brand).join("\n")}\n\n`);
    clack.intro(pc.inverse(` ${title} `), { output });
  }
  step(n: number, total: number, title: string) {
    clack.log.step(`${pc.dim(`Step ${n}/${total}`)}  ${pc.bold(title)}`, { output });
  }
  outro(message: string) {
    clack.outro(message, { output });
  }
  info(message: string) {
    clack.log.info(message, { output });
  }
  success(message: string) {
    clack.log.success(message, { output });
  }
  warn(message: string) {
    this.warnings.push(message);
    clack.log.warn(message, { output });
  }
  error(message: string) {
    clack.log.error(message, { output });
  }
  note(message: string, title?: string) {
    clack.note(message, title, { output });
  }
  fail(message: string) {
    clack.cancel(message, { output });
    return true;
  }
  spinner(): Spinner {
    return clack.spinner({ output });
  }

  async text<T = string>(question: string, opts: TextOptions<T> = {}): Promise<T> {
    // clack validates the raw input and fills in the default afterwards.
    const resolve = (value: string | undefined) =>
      (value ?? "").trim() || opts.default || "";
    const check = opts.check ?? ((value: string) => value as T);
    const value = answer(
      await clack.text({
        output,
        message: withHint(question, opts.hint),
        placeholder: opts.default ?? opts.placeholder,
        defaultValue: opts.default,
        validate: (value) => problem(() => check(resolve(value))),
      }),
    );
    return check(resolve(value));
  }

  async secret(question: string, opts: SecretOptions = {}) {
    const value = answer(
      await clack.password({
        output,
        message: withHint(
          question,
          opts.keep ? "Enter keeps the current one" : opts.hint,
        ),
        validate: (value) =>
          value?.trim() || opts.keep || opts.optional ? undefined : "This is required.",
      }),
    );
    return value.trim() || opts.keep || "";
  }

  async choose<T extends string>(
    question: string,
    choices: Choice<T>[],
    defaultValue?: T,
  ): Promise<T> {
    return answer(
      await clack.select<T>({
        output,
        message: question,
        options: choices.map((choice) => ({
          value: choice.value,
          label: choice.label,
          ...(choice.hint ? { hint: choice.hint } : {}),
        })) as clack.Option<T>[],
        ...(defaultValue ? { initialValue: defaultValue } : {}),
      }),
    );
  }

  async confirm(question: string, defaultYes = true) {
    return answer(
      await clack.confirm({ output, message: question, initialValue: defaultYes }),
    );
  }

  close() {}
}

/** Plain lines on stderr for scripts, CI and AI agents. It never asks. */
export class PlainUi implements Ui {
  readonly warnings: string[] = [];
  private readonly write: (line: string) => void;

  constructor(
    write: (line: string) => void = (line) => process.stderr.write(`${line}\n`),
  ) {
    this.write = write;
  }

  intro(title: string) {
    this.write(title);
    this.write("");
  }
  step() {}
  outro(message: string) {
    this.write("");
    this.write(message);
  }
  info(message: string) {
    this.write(message);
  }
  success(message: string) {
    this.write(`✓ ${message}`);
  }
  warn(message: string) {
    this.warnings.push(message);
    this.write(`! ${message}`);
  }
  error(message: string) {
    this.write(`✗ ${message}`);
  }
  note(message: string, title?: string) {
    this.write("");
    if (title) this.write(`${title}:`);
    for (const line of message.split("\n")) this.write(`  ${line}`);
  }
  fail() {
    return false;
  }
  spinner(): Spinner {
    return {
      start: (message) => this.write(`${message}…`),
      stop: (message) => this.success(message),
      error: (message) => this.error(message),
    };
  }
  private noQuestions(): never {
    throw new Error("PlainUi can't ask questions; the answers come from flags.");
  }
  text<T = string>(): Promise<T> {
    this.noQuestions();
  }
  secret(): Promise<string> {
    this.noQuestions();
  }
  choose<T extends string>(): Promise<T> {
    this.noQuestions();
  }
  confirm(): Promise<boolean> {
    this.noQuestions();
  }
  close() {}
}
