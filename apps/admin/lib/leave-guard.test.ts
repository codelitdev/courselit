import { describe, expect, it } from "bun:test";
import { createUnsavedEdits, leavesPage } from "./leave-guard";

const current = "https://admin.example/products/p1/settings?x=1";
const click = { button: 0, modified: false };

describe("leavesPage", () => {
  it("is true for a link to another page of the app", () => {
    expect(leavesPage({ ...click, href: "/products/p1/content" }, current)).toBe(true);
    expect(leavesPage({ ...click, href: "?x=2" }, current)).toBe(true);
    expect(leavesPage({ ...click, href: "/products", target: "_self" }, current)).toBe(
      true,
    );
  });

  it("is false for a link that stays on the page or keeps it open", () => {
    expect(leavesPage({ ...click, href: "#details" }, current)).toBe(false);
    expect(leavesPage({ ...click, href: current }, current)).toBe(false);
    const href = "/products";
    expect(leavesPage({ ...click, href, target: "_blank" }, current)).toBe(false);
    expect(leavesPage({ ...click, href, download: true }, current)).toBe(false);
    expect(leavesPage({ ...click, href, modified: true }, current)).toBe(false);
    expect(leavesPage({ ...click, href, button: 1 }, current)).toBe(false);
  });

  it("leaves other sites and broken links to the browser", () => {
    expect(leavesPage({ ...click, href: "https://other.example/" }, current)).toBe(
      false,
    );
    expect(leavesPage({ ...click, href: "mailto:a@b.example" }, current)).toBe(false);
    expect(leavesPage({ ...click, href: "http://[" }, current)).toBe(false);
  });
});

describe("createUnsavedEdits", () => {
  it("saves every part in turn", async () => {
    const edits = createUnsavedEdits();
    expect(edits.any()).toBe(false);
    const order: string[] = [];
    edits.add(async () => (order.push("a"), true));
    edits.add(async () => (order.push("b"), true));
    expect(edits.any()).toBe(true);
    expect(await edits.saveAll()).toBe(true);
    expect(order).toEqual(["a", "b"]);
  });

  it("reports a part that failed or threw, and still saves the others", async () => {
    const edits = createUnsavedEdits();
    let saved = 0;
    const removeFailing = edits.add(async () => false);
    edits.add(async () => (saved++, true));
    expect(await edits.saveAll()).toBe(false);
    expect(saved).toBe(1);
    removeFailing();
    const removeThrowing = edits.add(() => Promise.reject(new Error("offline")));
    expect(await edits.saveAll()).toBe(false);
    removeThrowing();
    expect(await edits.saveAll()).toBe(true);
  });
});
