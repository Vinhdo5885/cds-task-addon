import { get, put } from '@vercel/blob';
import { createStateStore, STATE_BLOB_PATH } from './state.js';

function isNotFoundError(err) {
  if (!err) return false;
  return err.name === 'BlobNotFoundError' || err.status === 404 || err.statusCode === 404;
}

export function isBlobConfigured(env = process.env) {
  return Boolean(env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID);
}

export function createBlobStateStore(env = process.env) {
  return createStateStore({
    persistent: isBlobConfigured(env),
    async readDoc() {
      try {
        const result = await get(STATE_BLOB_PATH, {
          access: 'private',
          useCache: false,
        });
        if (!result || result.statusCode === 404) {
          return { doc: { version: 1, entries: {} }, etag: null };
        }
        if (result.statusCode !== 200 || !result.stream) {
          throw new Error(`Không đọc được Blob state (HTTP ${result.statusCode})`);
        }
        const text = await new Response(result.stream).text();
        if (!text.trim()) {
          return { doc: { version: 1, entries: {} }, etag: result.blob?.etag || null };
        }
        return {
          doc: JSON.parse(text),
          etag: result.blob?.etag || null,
        };
      } catch (err) {
        if (isNotFoundError(err)) {
          return { doc: { version: 1, entries: {} }, etag: null };
        }
        throw err;
      }
    },

    async writeDoc(doc, etag) {
      const options = {
        access: 'private',
        allowOverwrite: true,
        addRandomSuffix: false,
        contentType: 'application/json',
      };
      if (etag) {
        options.ifMatch = etag;
      }
      const res = await put(STATE_BLOB_PATH, JSON.stringify(doc), options);
      return { etag: res?.etag || null };
    },
  });
}
