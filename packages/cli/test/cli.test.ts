import { afterEach, describe, expect, spyOn, test } from "bun:test";
import os from "node:os";
import { main } from "../src/cli.ts";
import { canAsk } from "../src/ui.ts";

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  spies.push(
    spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    }),
    spyOn(process.stderr, "write").mockImplementation((chunk) => {
      err.push(String(chunk));
      return true;
    }),
    spyOn(console, "error").mockImplementation((...args) => {
      err.push(args.join(" "));
    }),
  );
  return { out, err };
}

describe("for scripts and agents", () => {
  test("never asks in CI", () => {
    expect(canAsk({ CI: "true" })).toBe(false);
  });

  test("missing answers fail with exit 1, the list on stderr and JSON on stdout", async () => {
    const { out, err } = capture();
    const code = await main([
      "install",
      "--no-input",
      "--json",
      "--skip-checks",
      "--dir",
      `${os.tmpdir()}/courselit-cli-test-missing`,
    ]);
    expect(code).toBe(1);
    expect(JSON.parse(out.join(""))).toMatchObject({ status: "failed" });
    expect(err.join("")).toContain("Missing answers: --media, --domain, --admin-email");
  });

  test("an unknown flag fails with exit 1", async () => {
    capture();
    expect(await main(["install", "--nope"])).toBe(1);
  });
});
