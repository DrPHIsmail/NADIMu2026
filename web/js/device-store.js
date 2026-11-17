// A resolved write means the device transaction committed.
let opening = null;
export class DeviceStorageError extends Error {
  constructor(cause) {
    super(
      "Simpanan peranti gagal. Kekalkan borang ini dan cuba lagi apabila talian atau ruang simpanan tersedia.",
    );
    this.code = "DEVICE_STORAGE";
    this.cause = cause;
  }
}
function open() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB)
      return reject(new DeviceStorageError("IndexedDB unavailable"));
    const request = indexedDB.open("nadimu-device", 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("records", { keyPath: "key" }).createIndex(
        "owner",
        "owner",
      );
      db.createObjectStore("drafts", { keyPath: "key" });
      db.createObjectStore("meta", { keyPath: "key" });
    };
    request.onerror = () => reject(new DeviceStorageError(request.error));
    request.onblocked = () =>
      reject(new DeviceStorageError("Close older application tabs and retry"));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
  }).catch((error) => {
    opening = null;
    throw error;
  });
  return opening;
}
async function transact(names, mode, work) {
  try {
    const db = await open();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode);
      let result;
      tx.oncomplete = () =>
        resolve(typeof result === "function" ? result() : result);
      tx.onabort = () =>
        reject(tx.error || new Error("Device transaction aborted"));
      tx.onerror = () => {};
      try {
        result = work(tx);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } catch (error) {
    throw error instanceof DeviceStorageError
      ? error
      : new DeviceStorageError(error);
  }
}
const key = (owner, id) => {
  if (!owner || !id)
    throw new DeviceStorageError("Missing storage owner or record ID");
  return `${owner}:${id}`;
};
export const listRecords = (owner) =>
  transact(["records"], "readonly", (tx) => {
    const request = tx.objectStore("records").index("owner").getAll(owner);
    return () =>
      request.result.map(({ key: _, owner: __, ...record }) => record);
  });
export const putRecord = (owner, record) =>
  transact(["records"], "readwrite", (tx) => {
    const records = tx.objectStore("records");
    records.put({ ...record, owner, key: key(owner, record.id) });
    if (record.meta?.replaces && record.meta.replaces !== record.id) {
      const old = records.get(key(owner, record.meta.replaces));
      old.onsuccess = () => {
        if (old.result?.state === "failed") records.delete(old.result.key);
      };
    }
  });
export const deleteRecord = (owner, id) =>
  transact(["records"], "readwrite", (tx) => {
    tx.objectStore("records").delete(key(owner, id));
  });
export const getDraft = (owner, operation) =>
  transact(["drafts"], "readonly", (tx) => {
    const request = tx.objectStore("drafts").get(key(owner, operation));
    return () => request.result?.value || null;
  });
export const putDraft = (owner, operation, value) =>
  transact(["drafts"], "readwrite", (tx) => {
    tx.objectStore("drafts").put({ key: key(owner, operation), value });
  });
export const deleteDraft = (owner, operation) =>
  transact(["drafts"], "readwrite", (tx) => {
    tx.objectStore("drafts").delete(key(owner, operation));
  });
// Migrate atomically. A marker prevents resurrection if old-key removal fails.
export async function migrateLegacy(owner) {
  const marker = key(owner, "legacy-outbox-v1");
  const done = await transact(["meta"], "readonly", (tx) => {
    const request = tx.objectStore("meta").get(marker);
    return () => Boolean(request.result);
  });
  if (done) return;
  let pending, failed;
  try {
    pending = JSON.parse(
      localStorage.getItem(`nadimu:outbox:${owner}`) || "[]",
    );
    failed = JSON.parse(
      localStorage.getItem(`nadimu:outbox-failed:${owner}`) || "[]",
    );
    if (
      ![pending, failed].every(
        (rows) =>
          Array.isArray(rows) && rows.every((r) => r && r.id && r.fn && r.args),
      )
    )
      throw new Error("Invalid legacy records; original storage retained");
  } catch (error) {
    throw new DeviceStorageError(error);
  }
  await transact(["records", "meta"], "readwrite", (tx) => {
    const meta = tx.objectStore("meta");
    const check = meta.get(marker);
    check.onsuccess = () => {
      if (check.result) return;
      const records = tx.objectStore("records");
      for (const [rows, state] of [
        [pending, "pending"],
        [failed, "failed"],
      ]) {
        for (const row of rows)
          records.put({ ...row, state, owner, key: key(owner, row.id) });
      }
      meta.put({ key: marker, migrated_at: new Date().toISOString() });
    };
  });
  try {
    localStorage.removeItem(`nadimu:outbox:${owner}`);
    localStorage.removeItem(`nadimu:outbox-failed:${owner}`);
  } catch (_) {
    /* Marker prevents duplicate import. */
  }
}
