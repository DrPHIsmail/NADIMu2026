import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexedDB, IDBObjectStore } from 'fake-indexeddb';

globalThis.indexedDB = indexedDB;
globalThis.BroadcastChannel = undefined;
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
const legacy = new Map();
globalThis.localStorage = { getItem: (k) => legacy.get(k) ?? null, setItem: (k, v) => legacy.set(k, v), removeItem: (k) => legacy.delete(k) };
const queue = await import('../../web/js/outbox.js');
const store = await import('../../web/js/device-store.js');
const visit = (id) => ({ p: { visit_id: id, operation_id: 'operation-test', address: 'Synthetic test address' } });

test('record preservation and recovery', async (t) => {
  await t.test('legacy pending and rejected records migrate once', async () => {
    legacy.set('nadimu:outbox:legacy', JSON.stringify([{ id: 'one', fn: 'save_visit', args: visit('one'), created_at: '2026-11-18' }]));
    legacy.set('nadimu:outbox-failed:legacy', JSON.stringify([{ id: 'two', fn: 'save_visit', args: visit('two'), created_at: '2026-11-18', error: 'Rejected' }]));
    await queue.initOutbox('legacy');
    assert.equal(queue.pending().length, 1); assert.equal(queue.failedItems().length, 1);
    assert.equal(legacy.has('nadimu:outbox:legacy'), false);
    await queue.initOutbox('legacy');
    assert.equal((await store.listRecords('legacy')).length, 2);
  });
  await t.test('expiry/logout and another account cannot delete or send the original queue', async () => {
    await queue.initOutbox('account-a');
    await queue.enqueue('save_visit', visit('a-visit'));
    queue.detachOutbox();
    await queue.initOutbox('account-b');
    let calls = 0;
    await queue.flush(async () => { calls++; });
    assert.equal(calls, 0);
    await queue.initOutbox('account-a');
    assert.equal(queue.pending()[0].args.p.visit_id, 'a-visit');
  });
  await t.test('quota failure rejects the save and preserves existing records', async () => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'records') throw new DOMException('Synthetic quota exhausted', 'QuotaExceededError');
      return put.apply(this, args);
    };
    try { await assert.rejects(queue.enqueue('save_visit', visit('unsaved')), { code: 'DEVICE_STORAGE' }); }
    finally { IDBObjectStore.prototype.put = put; }
    await queue.initOutbox('account-a');
    assert.deepEqual(queue.pending().map((r) => r.id), ['a-visit']);
  });
  await t.test('concurrent writes retain both independent records', async () => {
    await queue.initOutbox('concurrent');
    await Promise.all([queue.enqueue('save_visit', visit('x')), queue.enqueue('save_visit', visit('y'))]);
    assert.equal((await store.listRecords('concurrent')).length, 2);
  });
  await t.test('network/auth pause retains a record; rejection remains recoverable', async () => {
    await queue.initOutbox('recovery'); await queue.enqueue('save_visit', visit('retry'));
    await queue.flush(async () => { throw { code: 'SESSION_EXPIRED' }; });
    assert.equal(queue.pending().length, 1);
    await queue.flush(async () => { throw { code: 'VALIDATION_ERROR', message: 'Correct this value' }; });
    assert.equal(queue.pending().length, 0); assert.equal(queue.failedItems().length, 1);
    await queue.retryFailed('retry');
    let received;
    await queue.flush(async (_fn, args) => { received = args.p.visit_id; });
    assert.equal(received, 'retry'); assert.equal((await store.listRecords('recovery')).length, 0);
  });
  await t.test('switching accounts during a send never consumes the next account queue', async () => {
    await queue.initOutbox('flight-a'); await queue.enqueue('save_visit', visit('flight-a'));
    let release, entered;
    const started = new Promise((resolve) => { entered = resolve; });
    const sending = queue.flush(async () => { entered(); await new Promise((resolve) => { release = resolve; }); });
    await started; queue.detachOutbox(); await queue.initOutbox('flight-b');
    await queue.enqueue('save_visit', visit('flight-b')); release(); await sending;
    assert.equal(queue.pending()[0].id, 'flight-b');
    assert.equal((await store.listRecords('flight-b')).length, 1);
  });
  await t.test('corrupt legacy data is retained and blocks a false migration success', async () => {
    legacy.set('nadimu:outbox:corrupt', '{broken');
    await queue.initOutbox('corrupt');
    assert.equal(queue.error().code, 'DEVICE_STORAGE');
    await assert.rejects(queue.enqueue('save_visit', visit('new')), { code: 'DEVICE_STORAGE' });
    assert.equal(legacy.get('nadimu:outbox:corrupt'), '{broken');
  });
  await t.test('drafts are scoped to account and operation', async () => {
    await store.putDraft('draft-a', 'op1', { value: 'private test' });
    assert.equal(await store.getDraft('draft-b', 'op1'), null);
    assert.equal(await store.getDraft('draft-a', 'op2'), null);
    assert.deepEqual(await store.getDraft('draft-a', 'op1'), { value: 'private test' });
  });
});
