import { describe, expect, test } from "bun:test";
import { schoolCurrencies } from "@courselit/api-contract/money";
import { CURRENCIES_BY_NAME, currenciesByName } from "./currency-options";

describe("currenciesByName", () => {
  test("sorts by name, not by code", () => {
    const sorted = currenciesByName([
      { isoCode: "AED", name: "UAE dirham" },
      { isoCode: "AFN", name: "Afghan afghani" },
      { isoCode: "ANG", name: "Netherlands Antillean guilder" },
      { isoCode: "AOA", name: "Angolan kwanza" },
    ]);
    expect(sorted.map((item) => item.isoCode)).toEqual(["AFN", "AOA", "ANG", "AED"]);
  });

  test("offers exactly the currencies the API accepts", () => {
    expect(CURRENCIES_BY_NAME.map((item) => item.isoCode).sort()).toEqual(
      schoolCurrencies().sort(),
    );
  });

  test("keeps every currency in the settings list", () => {
    const names = CURRENCIES_BY_NAME.map((item) => item.name);
    expect(names.length).toBeGreaterThan(100);
    expect(names[0]?.startsWith("A")).toBe(true);
    expect(names.indexOf("Afghan afghani")).toBeLessThan(
      names.indexOf("Lebanese pound"),
    );
  });
});
