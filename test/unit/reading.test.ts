import { env as testEnv } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import {
  finishedBooks,
  hasDevice,
  listDeviceProgress,
  listReading,
  markFinished,
  putProgress,
  setDeviceName,
  unmarkFinished,
} from "../../src/db/queries.js";
import { groupDevices, MAX_DEVICE_NAME, parseDeviceName } from "../../src/sync/devices.js";
import type { Env } from "../../src/types.js";

const env = testEnv as unknown as Env;
const migrations = import.meta.glob("../../migrations/*.sql", { query: "?raw", import: "default", eager: true });

beforeAll(async () => {
  for (const path of Object.keys(migrations).sort()) {
    const sql = migrations[path]!.replace(/--.*$/gm, "");
    for (const statement of sql.split(";")) if (statement.trim()) await env.DB.prepare(statement).run();
  }
  for (const id of ["u1", "u2"]) {
    await env.DB.prepare(
      "INSERT INTO users (id, username, opds_verifier, kosync_verifier, created_at, password_set_at) VALUES (?, ?, '', '', 0, 0)",
    ).bind(id, id).run();
  }
  for (const [id, alt] of [["emma", "emma-alt"], ["moby", null], ["dracula", null]]) {
    await env.DB.prepare(
      `INSERT INTO books (id, r2_key, format, mime, filename, byte_size, partial_md5, partial_md5_alt, title, sort_title, added_at, added_by, updated_at)
       VALUES (?, ?, 'epub', '', '', 1, ?, ?, ?, ?, 0, 'u1', 0)`,
    ).bind(id, id, id, alt, id, id).run();
  }
  await push("u1", "emma", "phone", 0.09, 100);
  await push("u1", "emma", "kindle", 0.14, 200);
  await push("u1", "moby", "kindle", 0.99, 150);
  await push("u2", "emma", "kobo", 0.5, 300);
});

function push(user: string, document: string, device: string, percentage: number, at: number) {
  return putProgress(env.DB, { user_id: user, document, device_id: device, device, percentage, progress: "x", metadata: null, updated_at: at });
}
const devicesOf = async (user: string) => groupDevices(await listDeviceProgress(env.DB, { userId: user }));

describe("currently reading", () => {
  it("gives each book's latest position on any device, and only this user's", async () => {
    expect((await listReading(env.DB, "u1")).map((r) => [r.id, r.percentage])).toEqual([["emma", 0.14], ["moby", 0.99]]);
  });

  it("lists a book once when devices filed it under different hashes", async () => {
    await push("u2", "emma-alt", "nook", 0.6, 400);
    expect((await listReading(env.DB, "u2")).map((r) => [r.id, r.percentage, r.updated_at])).toEqual([["emma", 0.6, 400]]);
  });

  it("leaves out a finished book at any percentage, for that user only, until it is unmarked", async () => {
    await markFinished(env.DB, "u1", "emma");
    await markFinished(env.DB, "u1", "emma");
    expect((await listReading(env.DB, "u1")).map((r) => r.id)).toEqual(["moby"]);
    expect((await listReading(env.DB, "u2")).map((r) => r.id)).toEqual(["emma"]);

    // An e-reader syncing once more on closing must not bring it back.
    await push("u1", "emma", "kindle", 0.15, 500);
    expect((await listReading(env.DB, "u1")).map((r) => r.id)).toEqual(["moby"]);
    expect([...(await finishedBooks(env.DB, "u1")).keys()]).toEqual(["emma"]);

    await unmarkFinished(env.DB, "u1", "emma");
    expect((await listReading(env.DB, "u1")).map((r) => r.id)).toEqual(["emma", "moby"]);
  });
});

describe("devices", () => {
  it("says which devices are behind the latest place, and where that is", async () => {
    const [kindle, phone] = await devicesOf("u1");
    expect(kindle).toMatchObject({ deviceId: "kindle", behindCount: 0 });
    expect(kindle!.books.map((b) => b.bookId)).toEqual(["emma", "moby"]);
    expect(phone).toMatchObject({ deviceId: "phone", behindCount: 1 });
    expect(phone!.books[0]!.latest).toEqual({ percentage: 0.15, device: "kindle" });
  });

  it("does not call a device behind in a finished book", async () => {
    await markFinished(env.DB, "u1", "emma");
    const phone = (await devicesOf("u1")).find((d) => d.deviceId === "phone")!;
    expect(phone.behindCount).toBe(0);
    expect(phone.books[0]!.finished).toBe(true);
    await unmarkFinished(env.DB, "u1", "emma");
  });

  it("keeps a given name through later pushes, and drops it when cleared", async () => {
    await setDeviceName(env.DB, "u1", "kindle", "Bedside Kindle");
    await push("u1", "moby", "kindle", 0.99, 600);
    let kindle = (await devicesOf("u1"))[0]!;
    expect(kindle).toMatchObject({ name: "Bedside Kindle", reportedName: "kindle" });
    await setDeviceName(env.DB, "u1", "kindle", null);
    kindle = (await devicesOf("u1"))[0]!;
    expect(kindle.name).toBe("kindle");
  });

  it("only knows a user's own devices", async () => {
    expect(await hasDevice(env.DB, "u1", "phone")).toBe(true);
    expect(await hasDevice(env.DB, "u2", "phone")).toBe(false);
  });

  it("validates a rename", () => {
    expect(parseDeviceName({ device_id: "", name: "  My   Kobo " })).toEqual({ deviceId: "", name: "My Kobo" });
    expect(parseDeviceName({ device_id: "a", name: " " })).toEqual({ deviceId: "a", name: null });
    expect(parseDeviceName({ name: "x" })).toHaveProperty("error");
    expect(parseDeviceName({ device_id: "a" })).toHaveProperty("error");
    expect(parseDeviceName({ device_id: "a", name: "x".repeat(MAX_DEVICE_NAME + 1) })).toHaveProperty("error");
  });
});
