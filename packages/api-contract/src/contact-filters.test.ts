import { describe, expect, it } from "bun:test";
import { contactFilterSetSchema, MAX_CONTACT_FILTERS } from "./index.js";

const filterSet = (filters: unknown) => ({ version: 1, aggregator: "or", filters });
const email = { name: "email", condition: "Contains", value: "a" };

describe("contact filter sets", () => {
  it("takes up to the most filters a set can hold", () => {
    const filters = Array.from({ length: MAX_CONTACT_FILTERS }, () => email);
    expect(contactFilterSetSchema.parse(filterSet(filters)).filters).toHaveLength(
      MAX_CONTACT_FILTERS,
    );
    expect(contactFilterSetSchema.parse(filterSet([])).filters).toEqual([]);
  });

  it("answers a longer list with one issue, without reading its filters", () => {
    const start = performance.now();
    const result = contactFilterSetSchema.safeParse(
      filterSet(Array.from({ length: 60_000 }, () => ({}))),
    );
    expect(performance.now() - start).toBeLessThan(200);
    expect(result.success).toBe(false);
    expect(result.error!.issues).toHaveLength(1);
    expect(result.error!.issues[0]).toMatchObject({
      code: "too_big",
      path: ["filters"],
    });
  });

  it("still reports what is wrong with a filter", () => {
    expect(
      contactFilterSetSchema.safeParse(filterSet([{ name: "email" }])).success,
    ).toBe(false);
    expect(contactFilterSetSchema.safeParse(filterSet("email")).success).toBe(false);
  });
});
