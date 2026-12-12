import currencies from "@/data/currencies.json";

export type CurrencyListItem = { name: string; isoCode: string };

/**
 * Currencies sorted by the name a list shows. `data/currencies.json` is in
 * code order, which put "Afghan afghani" (AFN) after "UAE dirham" (AED) in
 * a list that shows only names (#1179).
 */
export function currenciesByName<T extends CurrencyListItem>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) =>
      a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
      a.isoCode.localeCompare(b.isoCode),
  );
}

export const CURRENCIES_BY_NAME: CurrencyListItem[] = currenciesByName(currencies);
