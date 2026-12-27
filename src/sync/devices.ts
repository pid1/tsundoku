import type { DeviceProgressRow } from "../types.js";
import { IN_SYNC_EPSILON, titleFromMetadata } from "./status.js";

/** Longest name a reader may give a device. */
export const MAX_DEVICE_NAME = 60;

export interface DeviceBook {
  title: string;
  bookId: string | null;
  percentage: number;
  updatedAt: number;
  finished: boolean;
  /** Where the reader has got to since, on another device. Null when this device has the latest place. */
  latest: { percentage: number; device: string } | null;
}

export interface Device {
  deviceId: string;
  name: string;
  /** What the device calls itself, which is its name until the reader gives it one. */
  reportedName: string;
  lastSyncedAt: number;
  /** Books still being read whose latest place came from another device. */
  behindCount: number;
  /** Most recently read first. */
  books: DeviceBook[];
}

/**
 * One reader's devices, most recently synced first, each with the books it has
 * saved a place in. "Behind" is measured against the latest place, not the
 * furthest, because the latest is the one kosync hands out.
 */
export function groupDevices(rows: DeviceProgressRow[]): Device[] {
  const newestFirst = [...rows].sort((a, b) => b.updated_at - a.updated_at);

  // A book has two document hashes, and devices may differ in which they use.
  const bookKey = (row: DeviceProgressRow): string => row.book_id ?? row.document;
  const latest = new Map<string, DeviceProgressRow>();
  for (const row of newestFirst) if (!latest.has(bookKey(row))) latest.set(bookKey(row), row);

  const devices = new Map<string, Device>();
  const seen = new Set<string>();
  for (const row of newestFirst) {
    let device = devices.get(row.device_id);
    if (!device) {
      device = {
        deviceId: row.device_id,
        name: row.device || "Unnamed device",
        reportedName: row.reported_device || "Unnamed device",
        lastSyncedAt: row.updated_at,
        behindCount: 0,
        books: [],
      };
      devices.set(row.device_id, device);
    }

    const pair = JSON.stringify([row.device_id, bookKey(row)]);
    if (seen.has(pair)) continue;
    seen.add(pair);

    const newest = latest.get(bookKey(row))!;
    const behind =
      newest.device_id !== row.device_id && Math.abs(newest.percentage - row.percentage) >= IN_SYNC_EPSILON;
    const finished = row.finished_at !== null;
    if (behind && !finished) device.behindCount += 1;
    device.books.push({
      title: row.book_title ?? titleFromMetadata(row.metadata) ?? "A book that isn't in the library",
      bookId: row.book_id,
      percentage: row.percentage,
      updatedAt: row.updated_at,
      finished,
      latest: behind ? { percentage: newest.percentage, device: newest.device || "Unnamed device" } : null,
    });
  }
  return [...devices.values()];
}

/** Validates a rename. An empty name goes back to what the device calls itself. */
export function parseDeviceName(body: unknown): { deviceId: string; name: string | null } | { error: string } {
  if (!body || typeof body !== "object") return { error: "Expected a JSON object" };
  const input = body as Record<string, unknown>;
  // "" is a real id: kosync allows a push without one.
  if (typeof input.device_id !== "string") return { error: "device_id is required" };
  if (typeof input.name !== "string") return { error: "name is required" };
  const name = input.name.replace(/\s+/g, " ").trim();
  if (name.length > MAX_DEVICE_NAME) return { error: `A device name can be at most ${MAX_DEVICE_NAME} characters` };
  return { deviceId: input.device_id, name: name || null };
}
