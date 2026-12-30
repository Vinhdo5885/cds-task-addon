// State store abstraction for CDS Task Vercel backend.
// Pure JS (no @vercel/blob import) so unit tests run locally without node_modules.
//
// Stores all key/value entries inside a single JSON document (cds-state.json)
// to stay well within Vercel Blob Hobby limits (2,000 PUTs / 10,000 GETs per month).

export const STATE_BLOB_PATH = 'cds-state.json';
export const DEFAULT_HEARTBEAT_MS = 2 * 3600 * 1000;

let warmLastCheck = null;
let warmLastCheckSavedAt = 0;

export function resetWarmCache() {
  warmLastCheck = null;
  warmLastCheckSavedAt = 0;
}

function emptyDoc() {
  return { version: 1, entries: {} };
}

function cloneDoc(doc) {
  const srcEntries = doc && typeof doc.entries === 'object' && doc.entries ? doc.entries : {};
  const entries = {};
  for (const [k, entry] of Object.entries(srcEntries)) {
    if (entry && typeof entry === 'object' && 'v' in entry) {
      entries[k] = entry.exp !== undefined ? { v: String(entry.v), exp: Number(entry.exp) } : { v: String(entry.v) };
    }
  }
  return { version: 1, entries };
}

function pruneExpired(doc, nowMs) {
  const entries = doc.entries || {};
  for (const [k, entry] of Object.entries(entries)) {
    if (!entry || typeof entry !== 'object') {
      delete entries[k];
      continue;
    }
    if (entry.exp !== undefined && Number(entry.exp) <= nowMs) {
      delete entries[k];
    }
  }
}

function applyOps(doc, ops) {
  for (const [k, op] of ops.entries()) {
    if (op.type === 'del') {
      delete doc.entries[k];
    } else if (op.type === 'set') {
      const rec = { v: op.v };
      if (op.exp !== undefined) rec.exp = op.exp;
      doc.entries[k] = rec;
    }
  }
}

function isPreconditionError(err) {
  if (!err) return false;
  return (
    err.name === 'BlobPreconditionFailedError' ||
    err.status === 412 ||
    err.statusCode === 412
  );
}

export function createStateStore({
  readDoc,
  writeDoc,
  now = () => Date.now(),
  heartbeatIntervalMs = DEFAULT_HEARTBEAT_MS,
  persistent = true,
  useWarmCache = true,
}) {
  let loaded = false;
  let doc = emptyDoc();
  let etag = null;
  let durableDirty = false;
  let pendingLastCheck = null;
  let needsWrite = false;
  const pendingOps = new Map();

  async function ensureLoaded() {
    if (loaded) return;
    const res = await readDoc();
    doc = cloneDoc(res?.doc);
    etag = res?.etag || null;
    loaded = true;
    pruneExpired(doc, now());
    if (useWarmCache && warmLastCheck === null && doc.entries.lastCheck?.v) {
      warmLastCheck = doc.entries.lastCheck.v;
    }
  }

  return {
    isPersistent() {
      return Boolean(persistent);
    },

    async get(key) {
      if (key === 'lastCheck' && useWarmCache && warmLastCheck !== null) {
        return warmLastCheck;
      }
      await ensureLoaded();
      const entry = doc.entries[key];
      if (!entry) return null;
      if (entry.exp !== undefined && Number(entry.exp) <= now()) {
        delete doc.entries[key];
        return null;
      }
      return entry.v;
    },

    async put(key, value, options = {}) {
      const strVal = String(value);
      const ttlSec = Number(options?.expirationTtl);
      const exp = Number.isFinite(ttlSec) && ttlSec > 0 ? now() + ttlSec * 1000 : undefined;

      if (key === 'lastCheck') {
        if (useWarmCache) warmLastCheck = strVal;
        pendingLastCheck = { type: 'set', v: strVal, exp };
        await ensureLoaded();
        const hasPersisted = Boolean(doc.entries.lastCheck?.v);
        const rec = { v: strVal };
        if (exp !== undefined) rec.exp = exp;
        doc.entries[key] = rec;
        const nowMs = now();
        const dueForHeartbeat =
          !useWarmCache ||
          !hasPersisted ||
          warmLastCheckSavedAt === 0 ||
          nowMs - warmLastCheckSavedAt >= heartbeatIntervalMs;
        if (durableDirty || dueForHeartbeat) {
          pendingOps.set(key, pendingLastCheck);
          needsWrite = true;
        }
        return;
      }

      await ensureLoaded();
      const rec = { v: strVal };
      if (exp !== undefined) rec.exp = exp;
      doc.entries[key] = rec;
      pendingOps.set(key, { type: 'set', v: strVal, exp });
      durableDirty = true;
      needsWrite = true;
    },

    async delete(key) {
      if (key === 'lastCheck') {
        if (useWarmCache) warmLastCheck = null;
        pendingLastCheck = null;
      }
      await ensureLoaded();
      if (key in doc.entries) {
        delete doc.entries[key];
      }
      pendingOps.set(key, { type: 'del' });
      durableDirty = true;
      needsWrite = true;
    },

    async flush() {
      if (!needsWrite && !durableDirty) return false;
      await ensureLoaded();
      if (pendingLastCheck && !pendingOps.has('lastCheck')) {
        pendingOps.set('lastCheck', pendingLastCheck);
      }
      if (pendingOps.size === 0) return false;

      const opsToApply = new Map(pendingOps);
      const workDoc = cloneDoc(doc);
      pruneExpired(workDoc, now());
      applyOps(workDoc, opsToApply);

      try {
        const res = await writeDoc(workDoc, etag);
        doc = workDoc;
        etag = res?.etag || etag;
      } catch (err) {
        if (!isPreconditionError(err)) throw err;
        // Optimistic concurrency retry: re-read latest document and replay pending ops once.
        const fresh = await readDoc();
        const merged = cloneDoc(fresh?.doc);
        pruneExpired(merged, now());
        applyOps(merged, opsToApply);
        const res2 = await writeDoc(merged, fresh?.etag || null);
        doc = merged;
        etag = res2?.etag || fresh?.etag || null;
      }

      if (opsToApply.has('lastCheck') && useWarmCache) {
        warmLastCheckSavedAt = now();
      }
      pendingOps.clear();
      pendingLastCheck = null;
      durableDirty = false;
      needsWrite = false;
      return true;
    },
  };
}

export function createMemoryStateStore(initial = {}, options = {}) {
  const now = options.now || (() => Date.now());
  const entries = {};
  for (const [k, v] of Object.entries(initial)) {
    entries[k] = { v: String(v) };
  }
  const backing = { doc: { version: 1, entries }, etag: 'mem-1' };
  let writes = 0;
  let reads = 0;
  let ver = 1;

  const store = createStateStore({
    now,
    heartbeatIntervalMs: options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS,
    persistent: true,
    useWarmCache: options.useWarmCache ?? false,
    async readDoc() {
      reads += 1;
      return { doc: cloneDoc(backing.doc), etag: backing.etag };
    },
    async writeDoc(nextDoc) {
      writes += 1;
      ver += 1;
      backing.doc = cloneDoc(nextDoc);
      backing.etag = `mem-${ver}`;
      return { etag: backing.etag };
    },
  });

  store._stats = () => ({ reads, writes });
  store._dump = () => {
    const out = {};
    for (const [k, entry] of Object.entries(backing.doc.entries)) {
      out[k] = entry.v;
    }
    return out;
  };
  return store;
}
