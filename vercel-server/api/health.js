import { createBlobStateStore } from '../lib/blob-store.js';
import { handleHttpRequest } from '../lib/core.js';

export async function GET(request) {
  const store = createBlobStateStore(process.env);
  try {
    return await handleHttpRequest(request, process.env, store);
  } finally {
    await store.flush().catch((err) => {
      console.error(JSON.stringify({ level: 'error', message: 'blob flush failed', error: err?.message || String(err) }));
    });
  }
}
