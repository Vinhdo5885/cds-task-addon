import { createBlobStateStore } from '../../lib/blob-store.js';
import { handleHttpRequest } from '../../lib/core.js';

export async function POST(request) {
  const store = createBlobStateStore(process.env);
  let response;
  try {
    response = await handleHttpRequest(request, process.env, store);
  } finally {
    await store.flush();
  }
  return response;
}

export async function OPTIONS(request) {
  const store = createBlobStateStore(process.env);
  return handleHttpRequest(request, process.env, store);
}
