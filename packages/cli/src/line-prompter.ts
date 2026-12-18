import { createInterface, type Interface } from "node:readline";
import { ConfigError } from "./config.ts";

/**
 * Answers piped in one per line, for scripts and tests. On a terminal the
 * installer uses clack instead (see ui.ts).
 */
export class LinePrompter {
  private rl: Interface & { _writeToOutput?: (text: string) => void };
  private muted = false;
  private output: NodeJS.WritableStream;
  private lines: string[] = [];
  private waiting: ((line: string | null) => void) | null = null;
  private closed = false;

  constructor(
    input: NodeJS.ReadableStream = process.stdin,
    output: NodeJS.WritableStream = process.stdout,
  ) {
    this.output = output;
    this.rl = createInterface({
      input,
      output,
      terminal: Boolean((input as any).isTTY),
    });
    const write = this.rl._writeToOutput?.bind(this.rl);
    if (write) {
      this.rl._writeToOutput = (text: string) => {
        if (!this.muted) write(text);
        else if (text.includes("\n")) write("\n");
      };
    }
    this.rl.on("line", (line) => {
      if (this.waiting) {
        const resolve = this.waiting;
        this.waiting = null;
        resolve(line);
      } else {
        this.lines.push(line);
      }
    });
    // Without a listener, readline only pauses on Ctrl+C.
    this.rl.on("SIGINT", () => {
      this.output.write("\nStopped. Nothing was written.\n");
      process.exit(130);
    });
    this.rl.on("close", () => {
      this.closed = true;
      this.waiting?.(null);
      this.waiting = null;
    });
  }

  close() {
    this.rl.close();
  }

  private async ask(prompt: string): Promise<string> {
    this.output.write(prompt);
    const line =
      this.lines.length > 0
        ? this.lines.shift()!
        : this.closed
          ? null
          : await new Promise<string | null>((resolve) => {
              this.waiting = resolve;
            });
    if (line === null) {
      this.output.write("\n");
      throw new ConfigError("The input ended before every question was answered.");
    }
    return line;
  }

  say(text = "") {
    this.output.write(`${text}\n`);
  }

  /** Asks again until `check` accepts the answer. */
  async text<T = string>(
    question: string,
    opts: { default?: string; hint?: string; check?: (value: string) => T } = {},
  ): Promise<T> {
    for (;;) {
      const hint = opts.hint ? `, ${opts.hint}` : "";
      const suffix = opts.default
        ? ` (${opts.default}${hint})`
        : opts.hint
          ? ` (${opts.hint})`
          : "";
      const answer = (await this.ask(`${question}${suffix}: `)).trim();
      const value = answer || opts.default || "";
      try {
        return opts.check ? opts.check(value) : (value as T);
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        this.say(`  ${error.message}`);
      }
    }
  }

  /** Doesn't echo. With `keep`, an empty answer keeps the current value. */
  async secret(
    question: string,
    opts: { keep?: string; optional?: boolean; hint?: string } = {},
  ) {
    for (;;) {
      const note = opts.keep ? "Enter keeps the current one" : opts.hint;
      const hint = note ? ` (${note})` : "";
      this.muted = true;
      let answer: string;
      try {
        answer = await this.ask(`${question}${hint}: `);
      } finally {
        this.muted = false;
      }
      const value = answer.trim() || opts.keep || "";
      if (value || opts.optional) return value;
      this.say("  This is required.");
    }
  }

  async choose<T extends string>(
    question: string,
    choices: { value: T; label: string; hint?: string }[],
    defaultValue?: T,
  ): Promise<T> {
    this.say(question);
    for (const [i, choice] of choices.entries())
      this.say(`  ${i + 1}. ${choice.label}${choice.hint ? ` (${choice.hint})` : ""}`);
    const defaultIndex = Math.max(
      0,
      choices.findIndex((c) => c.value === defaultValue),
    );
    return this.text(`Choose 1-${choices.length}`, {
      default: String(defaultIndex + 1),
      check: (value) => {
        const index = Number(value) - 1;
        const choice = choices[index];
        if (!Number.isInteger(index) || !choice) {
          throw new ConfigError(`Enter a number from 1 to ${choices.length}.`);
        }
        return choice.value;
      },
    });
  }

  async confirm(question: string, defaultYes = true): Promise<boolean> {
    return this.text(`${question} [${defaultYes ? "Y/n" : "y/N"}]`, {
      check: (value) => {
        if (!value) return defaultYes;
        if (/^y(es)?$/i.test(value)) return true;
        if (/^no?$/i.test(value)) return false;
        throw new ConfigError("Answer y or n.");
      },
    });
  }
}
