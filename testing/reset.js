import { baseline, resetCategory, resetGroups } from './reset-data.js';
import { logicalPath } from './firestore-scope.js';

const batchSize = 200;
const changed = () => new Error('測試資料已變動，請重新預覽再重設。');
const busy = () => new Error('已有重設作業進行中，請等候完成或在十分鐘後重試。');

function fingerprint(data) {
  return JSON.stringify(data, (_, value) => value && Object.getPrototypeOf(value) === Object.prototype ?
    Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

export function openTestReset(store, db, user) {
  const lease = store.doc(db, 'testMaintenance/reset');

  async function preview() {
    const snapshots = await Promise.all(resetGroups.map(group =>
      store.getDocsFromServer(store.collectionGroup(db, group))));
    return snapshots.flatMap(snapshot => snapshot.docs).map(doc => {
      const path = logicalPath(doc.ref.path);
      return {path, category: resetCategory(path), revision: fingerprint(doc.data()), restored: baseline.has(path)};
    })
      .filter(item => item.category).sort((a, b) => a.path.localeCompare(b.path));
  }

  async function reset(expected, progress) {
    const token = crypto.randomUUID();
    await store.runTransaction(db, async transaction => {
      const current = (await transaction.get(lease)).data();
      if (current?.startedAt?.toMillis() + 600000 > Date.now()) throw busy();
      transaction.set(lease, {token, uid: user.uid, startedAt: store.serverTimestamp()});
    });

    async function withLease(action) {
      await store.runTransaction(db, async transaction => {
        const current = (await transaction.get(lease)).data();
        if (current?.token !== token) throw busy();
        action(transaction);
      });
    }

    try {
      const current = await preview();
      if (fingerprint(expected) !== fingerprint(current)) throw changed();
      const toDelete = current.filter(item => !item.restored);
      for (let index = 0; index < toDelete.length; index += batchSize) {
        const part = toDelete.slice(index, index + batchSize);
        await withLease(transaction => {
          for (const {path} of part) transaction.delete(store.doc(db, path));
        });
        progress(index + part.length, toDelete.length);
      }
      await withLease(transaction => {
        for (const [path, data] of baseline) transaction.set(store.doc(db, path), data);
        transaction.delete(lease);
      });
    } catch (error) {
      await withLease(transaction => transaction.delete(lease)).catch(() => {});
      throw error;
    }
  }

  return {preview, reset};
}
