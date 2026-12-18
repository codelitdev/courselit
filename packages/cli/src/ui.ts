import * as clack from "@clack/prompts";
import pc from "picocolors";
import { ConfigError } from "./config.ts";
import { LinePrompter } from "./line-prompter.ts";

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

/** What the installer shows and asks. */
export interface Ui {
  intro(title: string): void;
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

/** clack on a terminal; plain lines when input or output is piped. */
export function createUi(): Ui {
  return process.stdin.isTTY && process.stdout.isTTY ? new ClackUi() : new PlainUi();
}

function stopped(): never {
  clack.cancel("Stopped. Nothing was written.");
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

export class ClackUi implements Ui {
  intro(title: string) {
    clack.intro(pc.inverse(` ${title} `));
  }
  outro(message: string) {
    clack.outro(message);
  }
  info(message: string) {
    clack.log.info(message);
  }
  success(message: string) {
    clack.log.success(message);
  }
  warn(message: string) {
    clack.log.warn(message);
  }
  error(message: string) {
    clack.log.error(message);
  }
  note(message: string, title?: string) {
    clack.note(message, title);
  }
  fail(message: string) {
    clack.cancel(message);
    return true;
  }
  spinner(): Spinner {
    return clack.spinner();
  }

  async text<T = string>(question: string, opts: TextOptions<T> = {}): Promise<T> {
    // clack validates the raw input and fills in the default afterwards.
    const resolve = (value: string | undefined) =>
      (value ?? "").trim() || opts.default || "";
    const check = opts.check ?? ((value: string) => value as T);
    const value = answer(
      await clack.text({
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
    return answer(await clack.confirm({ message: question, initialValue: defaultYes }));
  }

  close() {}
}

/**
 * Plain lines for scripts, CI and piped answers. Questions are read only when
 * asked, so `--ci` never touches stdin.
 */
export class PlainUi implements Ui {
  private prompter: LinePrompter | null = null;

  private readonly write: (line: string) => void;

  constructor(write: (line: string) => void = (line) => console.log(line)) {
    this.write = write;
  }

  private get p() {
    this.prompter ??= new LinePrompter();
    return this.prompter;
  }

  intro(title: string) {
    this.write(title);
    this.write("");
  }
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
  text<T = string>(question: string, opts: TextOptions<T> = {}) {
    return this.p.text<T>(question, opts);
  }
  secret(question: string, opts: SecretOptions = {}) {
    return this.p.secret(question, opts);
  }
  choose<T extends string>(question: string, choices: Choice<T>[], defaultValue?: T) {
    return this.p.choose(question, choices, defaultValue);
  }
  confirm(question: string, defaultYes = true) {
    return this.p.confirm(question, defaultYes);
  }
  close() {
    this.prompter?.close();
  }
}
