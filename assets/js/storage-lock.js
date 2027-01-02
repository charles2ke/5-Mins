const LOCK_TIMEOUT_MS = 3000;

/** Serialize a synchronous localStorage update, abandoning stalled locks. */
export function withStorageLock(dbName, storeName, key, change) {
  return new Promise((resolve, reject) => {
    let db;
    let transaction;
    let finished = false;
    let changed = false;
    let result;
    const finish = (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (db) db.close();
      if (error && !changed) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      if (transaction) {
        try {
          transaction.abort();
        } catch {
          // The transaction may already have completed.
        }
      }
      finish(new Error("Storage lock timed out."));
    }, LOCK_TIMEOUT_MS);
    try {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => {
        if (finished) {
          request.transaction.abort();
        } else if (!request.result.objectStoreNames.contains(storeName)) {
          request.result.createObjectStore(storeName);
        }
      };
      request.onerror = () => finish(request.error);
      request.onsuccess = () => {
        if (finished) {
          request.result.close();
          return;
        }
        db = request.result;
        try {
          transaction = db.transaction(storeName, "readwrite");
          const read = transaction.objectStore(storeName).get(key);
          read.onsuccess = () => {
            if (finished) return;
            try {
              result = change();
              changed = true;
            } catch (error) {
              try {
                transaction.abort();
              } finally {
                finish(error);
              }
            }
          };
          transaction.oncomplete = () => finish();
          transaction.onerror = () => finish(transaction.error);
          transaction.onabort = () => finish(transaction.error ?? new Error("Storage lock aborted."));
        } catch (error) {
          finish(error);
        }
      };
    } catch (error) {
      finish(error);
    }
  });
}
