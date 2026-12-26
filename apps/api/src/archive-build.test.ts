import { describe, expect, it } from "bun:test";
import { unzipSync } from "fflate";
import { createKeyedQueue, createTaskLimiter, zipFiles } from "./archive-build.js";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

describe("archive building", () => {
  it("runs a limited number of tasks at once and the rest in order", async () => {
    const run = createTaskLimiter(2);
    const gates = [gate(), gate(), gate(), gate()];
    const started: number[] = [];
    const results = gates.map(({ opened }, index) =>
      run(async () => {
        started.push(index);
        await opened;
        if (index === 0) throw new Error("failed");
        return index;
      }).catch((error: Error) => error.message),
    );
    await settle();
    expect(started).toEqual([0, 1]);
    gates[0]!.open();
    await settle();
    expect(started).toEqual([0, 1, 2]);
    for (const { open } of gates) open();
    expect(await Promise.all(results)).toEqual(["failed", 1, 2, 3]);
    expect(await run(async () => "free again")).toBe("free again");
  });

  it("runs tasks with the same key one after another, even after a failure", async () => {
    const run = createKeyedQueue();
    const first = gate();
    const started: string[] = [];
    const failing = run("a", async () => {
      started.push("a1");
      await first.opened;
      throw new Error("failed");
    }).catch((error: Error) => error.message);
    const second = run("a", async () => started.push("a2"));
    await run("b", async () => started.push("b1"));
    expect(started).toEqual(["a1", "b1"]);
    first.open();
    expect(await failing).toBe("failed");
    await second;
    expect(started).toEqual(["a1", "b1", "a2"]);
  });

  it("zips small and large files", async () => {
    const large = new Uint8Array(2_000_000).fill(7);
    const files = unzipSync(
      await zipFiles({
        "files/a.txt": new TextEncoder().encode("hello"),
        "files/b.bin": large,
      }),
    );
    expect(new TextDecoder().decode(files["files/a.txt"])).toBe("hello");
    expect(files["files/b.bin"]).toEqual(large);
  });

  it("stores files that are compressed already", async () => {
    const content = new Uint8Array(1_000_000).fill(7);
    const zipped = await zipFiles({
      "files/video.MP4": content,
      "files/notes.txt": content,
    });
    const sizes: Record<string, number> = {};
    const files = unzipSync(zipped, {
      filter: (file) => {
        sizes[file.name] = file.size;
        return true;
      },
    });
    expect(sizes["files/video.MP4"]).toBe(content.length);
    expect(sizes["files/notes.txt"]).toBeLessThan(content.length / 100);
    expect(files["files/video.MP4"]).toEqual(content);
  });
});
