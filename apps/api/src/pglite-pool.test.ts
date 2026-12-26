import { describe, expect, it } from "bun:test";
import { acquirePglite } from "./pglite-pool.js";

const addUser = `insert into "user" (id, name, email, email_verified, created_at, updated_at)
  values ('u1', 'A', 'a@example.com', true, now(), now())`;
const usersIn = async (client: Awaited<ReturnType<typeof acquirePglite>>) =>
  (await client.query(`select id from "user"`)).rows;

describe("acquirePglite", () => {
  it("hands out an empty database after a test wrote to it", async () => {
    const first = await acquirePglite();
    await first.exec(addUser);
    expect(await usersIn(first)).toHaveLength(1);
    await first.close();
    const second = await acquirePglite();
    expect(await usersIn(second)).toEqual([]);
    await second.close();
  });

  it("gives back the storage too, so rows are read in the order they are added", async () => {
    const sizeOf = async (client: Awaited<ReturnType<typeof acquirePglite>>) =>
      (await client.query(`select pg_relation_size('"user"')::int as size`)).rows;
    const first = await acquirePglite();
    await first.exec(addUser);
    expect(await sizeOf(first)).not.toEqual([{ size: 0 }]);
    await first.close();
    const second = await acquirePglite();
    expect(await sizeOf(second)).toEqual([{ size: 0 }]);
    await second.close();
  });

  it("refuses work from a test that has closed its database", async () => {
    const client = await acquirePglite();
    await client.close();
    expect(() => client.query("select 1")).toThrow("PGlite is closed");
  });

  it("doesn't pass on a database whose schema a test changed", async () => {
    const first = await acquirePglite();
    await first.exec("create table left_behind (id int)");
    await first.close();
    const second = await acquirePglite();
    const { rows } = await second.query("select to_regclass('left_behind') as found");
    expect(rows).toEqual([{ found: null }]);
    await second.close();
  });
});
