import { handleSchedule } from '@vercel/schedules';
import { createBlobStateStore } from '../lib/blob-store.js';
import { runScheduledCheck } from '../lib/core.js';

const MAX_STALE_MS = 30 * 60 * 1000;
const seenExecutions = new Set();
const MAX_SEEN_IDS = 100;

function trackExecution(id) {
  if (!id) return true;
  if (seenExecutions.has(id)) return false;
  seenExecutions.add(id);
  if (seenExecutions.size > MAX_SEEN_IDS) {
    const first = seenExecutions.values().next().value;
    if (first !== undefined) seenExecutions.delete(first);
  }
  return true;
}

export const POST = handleSchedule(async (metadata) => {
  if (!trackExecution(metadata?.executionId)) {
    console.log(JSON.stringify({ level: 'info', message: 'duplicate schedule skipped', executionId: metadata.executionId }));
    return;
  }

  const scheduledAtMs = metadata?.scheduledAt instanceof Date ? metadata.scheduledAt.getTime() : NaN;
  if (Number.isFinite(scheduledAtMs) && Date.now() - scheduledAtMs > MAX_STALE_MS) {
    console.log(JSON.stringify({ level: 'info', message: 'stale schedule skipped', scheduledAt: metadata.scheduledAt.toISOString() }));
    return;
  }

  const store = createBlobStateStore(process.env);
  try {
    const result = await runScheduledCheck(process.env, store, { respectInterval: true });
    console.log(JSON.stringify({ level: 'info', message: 'schedule completed', executionId: metadata?.executionId, ok: result.ok, skipped: Boolean(result.skipped), reason: result.reason || null, count: result.count ?? null }));
  } finally {
    await store.flush();
  }
});
