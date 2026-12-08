// Remembers the folder the user picked with "Choose folder" (a FileSystemDirectoryHandle,
// which can only be kept in IndexedDB). Used by the options page and the offscreen writer.
(function (root) {
  'use strict';
  const DB = 'meeting-transcriber';
  const STORE = 'handles';
  const KEY = 'saveFolder';

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function tx(mode, fn) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        t.oncomplete = () => resolve(req && req.result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    } finally {
      db.close();
    }
  }

  const MTFolder = {
    supported: () => typeof root.showDirectoryPicker === 'function',
    get: () => tx('readonly', (s) => s.get(KEY)).then((h) => h || null),
    set: (handle) => tx('readwrite', (s) => s.put(handle, KEY)),
    clear: () => tx('readwrite', (s) => s.delete(KEY)),
    // 'granted' | 'prompt' | 'denied' | 'none'
    async permission(handle) {
      handle = handle || (await MTFolder.get());
      if (!handle) return 'none';
      return handle.queryPermission({ mode: 'readwrite' });
    },
  };
  root.MTFolder = MTFolder;
})(globalThis);
