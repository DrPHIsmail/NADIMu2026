// Offline outbox: write calls made without a connection are kept on the device
// (per user) and sent in order when the connection returns. Every queued call is
// idempotent on the server (the device generates the IDs), so retries are safe.
import { uuid } from './util.js';

let userId = null;
let items = [];
let failed = [];
let flushing = false;
const listeners = new Set();

const key = (kind) => `nadimu:${kind}:${userId}`;

function load() {
  try {
    items = JSON.parse(localStorage.getItem(key('outbox')) || '[]');
    failed = JSON.parse(localStorage.getItem(key('outbox-failed')) || '[]');
  } catch (_) {
    items = [];
    failed = [];
  }
}

function save() {
  try {
    localStorage.setItem(key('outbox'), JSON.stringify(items));
    localStorage.setItem(key('outbox-failed'), JSON.stringify(failed));
  } catch (_) { /* storage full or blocked: items stay in memory */ }
}

function emit(event) {
  for (const fn of listeners) {
    try { fn(event || { type: 'change' }); } catch (_) { /* ignore listener errors */ }
  }
}

export function initOutbox(uid) {
  userId = uid;
  load();
  emit();
}

export function onOutbox(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const pending = () => items.slice();
export const failedItems = () => failed.slice();

export function enqueue(fn, args, meta = {}) {
  items.push({ id: uuid(), fn, args, meta, created_at: new Date().toISOString() });
  save();
  emit({ type: 'queued' });
}

export function discardFailed(id) {
  failed = failed.filter((f) => f.id !== id);
  save();
  emit();
}

// Sends queued calls in order. Stops at the first network error; a call the
// server rejects (validation) moves to the failed list so it cannot block others.
export async function flush(rpc) {
  if (flushing || !items.length || !navigator.onLine) return { sent: 0 };
  flushing = true;
  let sent = 0;
  try {
    while (items.length) {
      const it = items[0];
      try {
        await rpc(it.fn, it.args);
        items.shift();
        sent += 1;
        save();
        emit({ type: 'sent', item: it });
      } catch (e) {
        if (e.network || e.code === 'SESSION_EXPIRED') break;
        items.shift();
        failed.push({ ...it, error: e.message, code: e.code, failed_at: new Date().toISOString() });
        save();
        emit({ type: 'failed', item: it, error: e });
      }
    }
  } finally {
    flushing = false;
  }
  return { sent };
}

export function clearAll() {
  items = [];
  failed = [];
  save();
  emit();
}
