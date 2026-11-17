// Per-account durable outbox. Logout detaches the view, never deletes records.
import { uuid } from "./util.js";
import * as device from "./device-store.js";
let userId = null;
let records = [];
let storageError = null;
let generation = 0;
const flushing = new Map();
const listeners = new Set();
const broadcast =
  typeof BroadcastChannel === "function"
    ? new BroadcastChannel("nadimu-outbox")
    : null;
function emit(event = { type: "change" }) {
  for (const fn of listeners) {
    try {
      fn(event);
    } catch (_) {}
  }
}
async function reload(owner, event) {
  const next = await device.listRecords(owner);
  if (owner !== userId) return;
  records = next.sort((a, b) => a.created_at.localeCompare(b.created_at));
  storageError = null;
  emit(event);
}
function failedStorage(error) {
  storageError = error;
  emit({ type: "storage-error", error });
}
async function changed(owner, event) {
  broadcast?.postMessage({ owner });
  // A view refresh failure cannot undo an acknowledged durable write.
  try {
    await reload(owner, event);
  } catch (error) {
    if (owner === userId) failedStorage(error);
  }
}
broadcast?.addEventListener("message", (event) => {
  if (userId && event.data?.owner === userId)
    reload(userId).catch(failedStorage);
});
export async function initOutbox(uid) {
  const token = ++generation;
  userId = uid;
  records = [];
  storageError = null;
  emit();
  try {
    await device.migrateLegacy(uid);
    if (token === generation) await reload(uid);
  } catch (error) {
    if (token === generation) failedStorage(error);
  }
}
export function detachOutbox() {
  generation++;
  userId = null;
  records = [];
  storageError = null;
  emit();
}
export function onOutbox(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export const pending = () => records.filter((r) => r.state === "pending");
export const failedItems = () => records.filter((r) => r.state === "failed");
export const error = () => storageError;
export async function enqueue(fn, args, meta = {}) {
  const owner = userId;
  if (!owner)
    throw new device.DeviceStorageError("Sign in before storing a record");
  const record = {
    id: args?.p?.visit_id || uuid(),
    fn,
    args,
    meta,
    state: "pending",
    created_at: new Date().toISOString(),
  };
  try {
    await device.migrateLegacy(owner);
    await device.putRecord(owner, record);
  } catch (error) {
    if (owner === userId) failedStorage(error);
    throw error;
  }
  await changed(owner, { type: "queued", item: record });
  return record.id;
}
export async function discardFailed(id) {
  const owner = userId;
  if (!failedItems().some((r) => r.id === id)) return;
  await device.deleteRecord(owner, id);
  await changed(owner);
}
export async function retryFailed(id) {
  const owner = userId;
  const record = failedItems().find((r) => r.id === id);
  if (!record) return;
  await device.putRecord(owner, {
    ...record,
    state: "pending",
    error: null,
    code: null,
  });
  await changed(owner);
}
export async function flush(rpc) {
  const owner = userId;
  const token = generation;
  if (!owner || !navigator.onLine || flushing.has(owner)) return { sent: 0 };
  const run = async () => {
    let sent = 0;
    try {
      await device.migrateLegacy(owner);
      while (owner === userId && token === generation && navigator.onLine) {
        const rows = await device.listRecords(owner);
        const item = rows
          .filter((r) => r.state === "pending")
          .sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
        if (!item) break;
        try {
          await rpc(item.fn, item.args);
        } catch (error) {
          if (error.network || error.code === "SESSION_EXPIRED") {
            if (owner === userId) emit({ type: "paused", error });
            break;
          }
          await device.putRecord(owner, {
            ...item,
            state: "failed",
            error: error.message,
            code: error.code,
            failed_at: new Date().toISOString(),
          });
          await changed(owner, { type: "failed", item, error });
          continue;
        }
        // If removal fails, the same server ID remains safe to retry.
        await device.deleteRecord(owner, item.id);
        sent++;
        await changed(owner, { type: "sent", item });
      }
    } catch (error) {
      if (owner === userId) failedStorage(error);
    }
    return { sent };
  };
  const promise = navigator.locks
    ? navigator.locks.request(`nadimu-send:${owner}`, run)
    : run();
  flushing.set(owner, promise);
  try {
    return await promise;
  } finally {
    flushing.delete(owner);
  }
}
