const API = 'https://api_cds.hcmict.io/api/';
const CDS_ORIGIN = 'https://cds.hcmict.io/';
const ALARM_NAME = 'cds-check';
const ALERT_THRESHOLDS = [80, 90, 95];
const DONE_LOCK_TTL_MS = 24 * 3600 * 1000;
const PAUSE_LOCK_TTL_MS = 24 * 3600 * 1000;
const ALERT_TTL_MS = 7 * 24 * 3600 * 1000;
const SAFETY_PAUSE_PCT = 98.5;
const MAX_KNOWN_TASKS = 200;
const REQUEST_TIMEOUT_MS = 15000;
const RETRY_DELAYS_MS = [1200, 2200];

const inFlightDone = new Set();

chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
  registerScript().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
  registerScript().catch(() => {});
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    runScheduledCheck().catch(() => {});
  }
});

async function sessionStore() {
  return chrome.storage.session || chrome.storage.local;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function vnParts(ms = Date.now()) {
  const d = new Date(ms + 7 * 3600 * 1000);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hours = d.getUTCHours();
  const minutes = d.getUTCMinutes();
  const seconds = d.getUTCSeconds();
  return {
    year,
    month,
    day,
    hours,
    minutes,
    seconds,
    ymd: `${year}-${pad2(month)}-${pad2(day)}`,
    dmy: `${pad2(day)}/${pad2(month)}/${year}`,
    hm: `${pad2(hours)}:${pad2(minutes)}`,
  };
}

function nowVN(ms = Date.now()) {
  const p = vnParts(ms);
  return `${p.hm}:${pad2(p.seconds)} ${p.dmy}`;
}

function formatTimeVN(ms) {
  const p = vnParts(ms);
  return `${p.hm} ngày ${pad2(p.day)}/${pad2(p.month)}`;
}

function normalizeDateYMD(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (dmy) {
    return `${dmy[3]}-${pad2(dmy[2])}-${pad2(dmy[1])}`;
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) {
    return `${iso[1]}-${iso[2]}-${iso[3]}`;
  }
  return '';
}

function parseVN(raw) {
  if (!raw) return null;
  const s = String(raw).normalize('NFC').trim();
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/.exec(s);
  if (!m) return null;
  const iso = `${m[3]}-${pad2(m[2])}-${pad2(m[1])}T${pad2(m[4])}:${m[5]}:00+07:00`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function stateOf(t) {
  if (t.status_id == 10 || t.status_id == 3 || Boolean(t.actual_end)) return 'done';
  if (t.status_id == 0) return 'new';
  if (t.status_id == 2 && t.running_flag != 2) return 'run';
  return 'pause';
}

function closeTimeReached(closeTime, nowMs = Date.now()) {
  if (!closeTime) return true;
  const parts = String(closeTime).split(':').map(Number);
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    return true;
  }
  const now = vnParts(nowMs);
  return now.hours * 60 + now.minutes >= parts[0] * 60 + parts[1];
}

function endDateReached(t, settings, nowMs = Date.now()) {
  if (!settings.closeOnEndDate) return true;
  const endYmd = normalizeDateYMD(t.schedule_ed || t.schedule_end);
  if (!endYmd) return false;
  const todayYmd = vnParts(nowMs).ymd;
  if (todayYmd > endYmd) return true;
  if (todayYmd < endYmd) return false;
  return closeTimeReached(settings.closeTime || '17:00', nowMs);
}

function renderContent(template, task) {
  const base = String(template || '').trim();
  return base
    .replaceAll('{{code}}', String(task.code || ''))
    .replaceAll('{{task_name}}', String(task.task_name || task.name || ''));
}

function taskLine(t, used, planned) {
  const name = t.task_name || t.name || '';
  const pct = planned ? Math.round((used / planned) * 1000) / 10 : 0;
  return `${t.code} – ${name}\nThời gian: ${nowVN()}\nĐã dùng: ${pct}% (${used.toFixed(2)}/${planned} giờ)`;
}

function pruneLocks(map, ttlMs, nowMs = Date.now()) {
  const out = {};
  for (const [k, v] of Object.entries(map || {})) {
    const ts = Number(v);
    if (Number.isFinite(ts) && nowMs - ts < ttlMs) {
      out[k] = ts;
    }
  }
  return out;
}

function extractErrorText(text, status) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return `HTTP ${status}`;
  return trimmed.slice(0, 200);
}

async function api(path, body, options = {}) {
  const st = await sessionStore();
  const { cdsSession } = await st.get('cdsSession');
  const token = options.token || cdsSession?.token;
  if (!token) {
    throw new Error('Chưa có phiên CDS — mở cds.hcmict.io và đăng nhập');
  }

  const { settings = {} } = await chrome.storage.local.get('settings');
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + token,
  };
  if (settings.cdsApiKey) {
    headers['x-api-key'] = settings.cdsApiKey;
  }

  const sep = path.includes('?') ? '&' : '?';
  const url = `${API}${path}${sep}t=${Date.now()}`;

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    const r = await fetch(url, {
      method: body !== undefined ? 'POST' : 'GET',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (r.status === 401) {
      throw new Error('Phiên CDS hết hạn');
    }

    if (r.status === 429) {
      if (attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw new Error('CDS quá tải giới hạn 10 req/giây (HTTP 429), thử lại sau.');
    }

    const contentType = r.headers.get('content-type') || '';
    const rawText = await r.text();

    if (!r.ok) {
      throw new Error(`API CDS lỗi HTTP ${r.status}: ${extractErrorText(rawText, r.status)}`);
    }

    if (!contentType.includes('json')) {
      throw new Error(`API CDS trả dữ liệu không phải JSON: ${extractErrorText(rawText, r.status)}`);
    }

    let j;
    try {
      j = JSON.parse(rawText);
    } catch {
      throw new Error('Không đọc được JSON từ CDS API');
    }

    if (!j.success) {
      throw new Error(j.message || 'API CDS lỗi');
    }

    if (typeof j.data === 'string') {
      try {
        return JSON.parse(j.data);
      } catch {
        return j.data;
      }
    }
    return j.data;
  }

  throw new Error('API CDS lỗi sau nhiều lần thử lại');
}

async function telegram(text, settingsArg) {
  const settings = settingsArg || (await chrome.storage.local.get('settings')).settings || {};
  if (!settings.tgToken || !settings.tgChat) return;
  try {
    await fetch(`https://api.telegram.org/bot${settings.tgToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: settings.tgChat, text }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    // Non-fatal notification failure.
  }
}

async function hasExistingComment(taskId, comment) {
  try {
    const comments = await api(`work/TaskComment/GetTaskComment?taskId=${taskId}`);
    if (!Array.isArray(comments)) return false;
    const target = comment.trim().normalize('NFC');
    return comments.some((c) => String(c.comment || '').trim().normalize('NFC') === target);
  } catch {
    return false;
  }
}

function getLatestRunningStartMs(logs) {
  if (!Array.isArray(logs)) return null;
  const statusLogs = logs.filter((l) => l && (l.type === 4 || l.type == null));
  const pool = statusLogs.length ? statusLogs : logs;
  const last = pool.find((l) => {
    const des = String(l.des1 || '').normalize('NFC');
    return /bắt đầu công việc|tạm dừng công việc|hoàn thành/i.test(des);
  });
  if (!last) return null;
  const des = String(last.des1 || '').normalize('NFC');
  if (!/bắt đầu/i.test(des)) return null;
  return parseVN(last.create_day);
}

async function runScheduledCheck() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const readOnly = settings.runMode === 'worker' && Boolean(settings.workerUrl);
  return checkTasks(readOnly);
}

async function toggleTask(id) {
  try {
    const r = await checkTasks(true);
    if (!r.ok) throw new Error(r.error || 'Không tải được danh sách task');
    const t = (r.tasks || []).find((x) => Number(x.id) === Number(id));
    if (!t) throw new Error('Không tìm thấy task ' + id);
    const wasRun = t.state === 'run';
    const x = await api('work/Task/DoingTask', { task_id: Number(id) });
    if (String(x) !== '1') {
      throw new Error(typeof x === 'string' ? x : 'CDS không xác nhận');
    }
    await telegram(`${wasRun ? '⏸ Đã dừng task' : '▶ Đã chạy task'}\n${taskLine(t, t.used, t.planned)}`);
    return { ok: true, action: wasRun ? 'pause' : 'start', id: Number(id) };
  } catch (e) {
    await telegram('❌ Lỗi thao tác task ' + id + ': ' + e.message);
    return { ok: false, error: e.message };
  }
}

async function checkTasks(forceReadOnly = false) {
  try {
    const st = await sessionStore();
    const { cdsSession } = await st.get('cdsSession');
    const stored = await chrome.storage.local.get([
      'settings',
      'notified',
      'doneLocks',
      'pausedLocks',
      'knownTasks',
    ]);
    const settings = stored.settings || {};
    const uid = Number(cdsSession?.userId || settings.cdsUserId) || 0;
    if (!uid) {
      throw new Error('Thiếu CDS User ID — hãy đăng nhập cds.hcmict.io hoặc điền trong Cấu hình');
    }

    const noAuto = forceReadOnly || (settings.runMode === 'worker' && Boolean(settings.workerUrl));
    const nowMs = Date.now();
    const startDate = vnParts(nowMs - 180 * 24 * 3600 * 1000).dmy;
    const endDate = vnParts(nowMs).dmy;

    const d = await api('work/TaskReport/GetReportTaskByUserCurrentFunc', {
      searchText: '',
      arrUserIds: JSON.stringify([uid]),
      startDate,
      endDate,
    });

    const list = [
      ...(d?.doing_assignee_task || []),
      ...(d?.doing_assignee_task_start || []),
    ].filter((t) => Number(t.assignee_id) === uid);

    let notified = pruneLocks(stored.notified, ALERT_TTL_MS, nowMs);
    let doneLocks = pruneLocks(stored.doneLocks, DONE_LOCK_TTL_MS, nowMs);
    let pausedLocks = pruneLocks(stored.pausedLocks, PAUSE_LOCK_TTL_MS, nowMs);
    let queueChanged = false;
    let queue = Array.isArray(settings.queue) ? settings.queue.map(Number) : [];
    const targetPct = Math.min(100, Math.max(1, Number(settings.percent) || 99));
    const safetyPausePct = Math.min(targetPct, SAFETY_PAUSE_PCT);
    const out = [];
    const taskErrors = [];
    const stateMap = new Map();
    let hasRunning = list.some((t) => stateOf(t) === 'run');
    let knownTasks = Array.isArray(stored.knownTasks) ? stored.knownTasks.map(Number) : null;
    let knownDirty = false;
    const isInitialKnownSeed = knownTasks === null;
    if (isInitialKnownSeed) {
      knownTasks = [];
      knownDirty = true;
    }
    const knownSet = new Set(knownTasks);

    for (const t of list) {
      const taskId = Number(t.task_id);
      let used = Number(t.actual_execution_time) || 0;
      const planned = Number(t.planned_duration_time) || 0;
      const state = stateOf(t);
      const running = state === 'run';

      if (running) {
        try {
          const logs = await api(`work/TaskLog/GetTaskLog?taskId=${taskId}`);
          const sinceMs = getLatestRunningStartMs(logs);
          if (sinceMs) {
            used += Math.max(0, (nowMs - sinceMs) / 36e5);
          }
        } catch {
          // Keep server-reported actual_execution_time if log lookup fails.
        }
      }

      const pct = planned ? (used / planned) * 100 : 0;
      const scheduleEnd = normalizeDateYMD(t.schedule_ed || t.schedule_end);
      let eta = null;
      if (running && planned > 0 && pct < targetPct) {
        const remainingHours = Math.max(0, (planned * targetPct) / 100 - used);
        eta = formatTimeVN(nowMs + remainingHours * 36e5);
      }

      out.push({
        id: taskId,
        code: t.code,
        name: t.task_name || '',
        state,
        running,
        pct: Math.round(pct * 10) / 10,
        used,
        planned,
        scheduleEnd,
        eta,
      });
      stateMap.set(taskId, state);

      if (!knownSet.has(taskId)) {
        knownSet.add(taskId);
        knownTasks.push(taskId);
        knownDirty = true;
        if (!noAuto && !isInitialKnownSeed && settings.notifyNewTasks !== false && state !== 'done') {
          await telegram(
            `📌 Có task mới được giao:\n${t.code} – ${t.task_name || ''}\nHạn: ${scheduleEnd || 'chưa rõ'} · Kế hoạch: ${planned} giờ`,
            settings
          );
        }
      }

      try {
        if (!noAuto && running && planned > 0) {
          for (const th of ALERT_THRESHOLDS) {
            const key = `${taskId}|${th}`;
            if (pct >= th && !notified[key]) {
              notified[key] = nowMs;
              await telegram(`⚠ Task ${t.code} đã chạy ${pct.toFixed(1)}% giờ kế hoạch (mốc ${th}%)`, settings);
            }
          }
        }

        const noteTemplate = settings.taskNotes?.[String(taskId)] || settings.content || '';
        const commentText = renderContent(noteTemplate, t);
        const reachedEnd = endDateReached(t, settings, nowMs);

        // If closeOnEndDate is enabled and task is about to hit 100% before due date,
        // auto-pause at ~98.5% to avoid overflowing planned hours.
        if (
          !noAuto &&
          settings.autoDone &&
          settings.closeOnEndDate &&
          running &&
          planned > 0 &&
          !reachedEnd &&
          pct >= safetyPausePct &&
          !pausedLocks[taskId]
        ) {
          pausedLocks[taskId] = nowMs;
          const pRes = await api('work/Task/DoingTask', { task_id: taskId });
          if (String(pRes) !== '1') {
            delete pausedLocks[taskId];
            throw new Error(`Không tạm dừng bảo vệ được task ${t.code}`);
          }
          await telegram(
            `⏸ Đã tạm dừng bảo vệ task chờ tới ngày kết thúc (${scheduleEnd || 'chưa rõ'} ${settings.closeTime || '17:00'})\n${taskLine(t, used, planned)}`,
            settings
          );
          stateMap.set(taskId, 'pause');
          hasRunning = [...stateMap.values()].some((stVal) => stVal === 'run');
          continue;
        }

        const eligibleState =
          running || (settings.closeOnEndDate && state === 'pause' && reachedEnd);

        if (
          !noAuto &&
          settings.autoDone &&
          commentText &&
          eligibleState &&
          planned > 0 &&
          pct >= targetPct &&
          reachedEnd &&
          !doneLocks[taskId] &&
          !inFlightDone.has(taskId)
        ) {
          inFlightDone.add(taskId);
          try {
            const alreadyCommented = await hasExistingComment(taskId, commentText);
            if (!alreadyCommented) {
              const c = await api('work/TaskComment/AddTaskComment', {
                comment: commentText,
                task_id: taskId,
                file_attachment_ids: [],
              });
              if (String(c) !== '1') {
                throw new Error('CDS không xác nhận nội dung hoàn thành');
              }
            }

            if (state === 'pause') {
              const resumeRes = await api('work/Task/DoingTask', { task_id: taskId });
              if (String(resumeRes) !== '1') {
                throw new Error('CDS không xác nhận bật lại task trước khi hoàn thành');
              }
            }

            const r = await api('work/Task/DoneTask', { task_id: taskId });
            if (String(r) !== '1') {
              throw new Error('CDS không xác nhận hoàn thành task');
            }

            doneLocks[taskId] = nowMs;
            if (queue.includes(taskId)) {
              queue = queue.filter((id) => id !== taskId);
              queueChanged = true;
            }

            let nextMsg = '';
            if (settings.autoNext) {
              const q = queue;
              const next = q
                .map((id) => list.find((y) => Number(y.task_id) === id))
                .find((y) => y && Number(y.task_id) !== taskId && stateOf(y) !== 'run' && stateOf(y) !== 'done');
              if (next) {
                const x = await api('work/Task/DoingTask', { task_id: Number(next.task_id) });
                if (String(x) !== '1') {
                  throw new Error('CDS không xác nhận chạy task tiếp theo ' + (typeof x === 'string' ? x : ''));
                }
                stateMap.set(Number(next.task_id), 'run');
                nextMsg = `\n▶ Tự chạy task tiếp theo: ${next.code} – ${next.task_name || ''}`;
              }
            }

            stateMap.set(taskId, 'done');
            hasRunning = Boolean(nextMsg) || [...stateMap.values()].some((stVal) => stVal === 'run');
            await telegram(`✅ Đã báo hoàn thành task\n${taskLine(t, used, planned)}${nextMsg}`, settings);
          } finally {
            inFlightDone.delete(taskId);
          }
        }
      } catch (taskErr) {
        taskErrors.push(`${t.code}: ${taskErr.message}`);
      }
    }

    if (!noAuto && !hasRunning) {
      try {
        let candidate = null;
        let reason = '';
        if (settings.autoNext && queue.length) {
          candidate = queue
            .map((id) => out.find((y) => y.id === id))
            .find((y) => y && (stateMap.get(y.id) || y.state) !== 'run' && (stateMap.get(y.id) || y.state) !== 'done') || null;
          if (candidate) reason = 'queue';
        }
        if (!candidate && settings.autoStartNew) {
          const newTasks = out
            .filter((y) => (stateMap.get(y.id) || y.state) === 'new')
            .sort((a, b) => {
              const da = a.scheduleEnd || '9999-99-99';
              const db = b.scheduleEnd || '9999-99-99';
              if (da !== db) return da < db ? -1 : 1;
              return a.id - b.id;
            });
          candidate = newTasks[0] || null;
          if (candidate) reason = 'new';
        }
        if (candidate) {
          const x = await api('work/Task/DoingTask', { task_id: candidate.id });
          if (String(x) !== '1') {
            throw new Error(`CDS không xác nhận chạy task ${candidate.code}`);
          }
          candidate.state = 'run';
          candidate.running = true;
          const endLabel = candidate.scheduleEnd || 'chưa rõ';
          const msg =
            reason === 'queue'
              ? `▶ Đã tự chạy task trong hàng đợi:\n${candidate.code} – ${candidate.name}\nHạn: ${endLabel} · Kế hoạch: ${candidate.planned} giờ`
              : `▶ Đã tự chạy task mới được giao:\n${candidate.code} – ${candidate.name}\nHạn: ${endLabel} · Kế hoạch: ${candidate.planned} giờ`;
          await telegram(msg, settings);
        }
      } catch (autoErr) {
        taskErrors.push('auto-start: ' + autoErr.message);
      }
    }

    const storagePatch = { notified, doneLocks, pausedLocks };
    if (knownDirty) {
      storagePatch.knownTasks = knownTasks.slice(-MAX_KNOWN_TASKS);
    }
    if (queueChanged) {
      storagePatch.settings = { ...settings, queue };
    }
    await chrome.storage.local.set(storagePatch);

    return {
      ok: true,
      mode: noAuto ? (settings.runMode === 'worker' ? 'worker-readonly' : 'readonly') : 'local',
      tasks: out,
      ...(queueChanged ? { queue } : {}),
      ...(taskErrors.length ? { warnings: taskErrors } : {}),
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function pushSessionToWorker(session, options = {}) {
  const { force = false } = options;
  if (!session?.token) return { ok: false, error: 'Chưa có token CDS' };
  const stored = await chrome.storage.local.get(['settings', 'lastPushedToken']);
  const settings = stored.settings || {};
  if (!settings.workerUrl || !settings.syncKey) {
    return { ok: false, skipped: true, error: 'Chưa cấu hình Worker URL / Sync key' };
  }
  if (!force && settings.autoSyncToken === false) {
    return { ok: false, skipped: true };
  }
  const key = `${settings.workerUrl}|${session.token}|${session.userId || ''}`;
  if (!force && stored.lastPushedToken === key) {
    return { ok: true, skipped: true };
  }

  try {
    const r = await fetch(`${settings.workerUrl}/admin/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + settings.syncKey,
      },
      body: JSON.stringify({
        token: session.token,
        userId: session.userId || settings.cdsUserId || '',
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await r.text();
    if (!r.ok) {
      return { ok: false, error: `HTTP ${r.status}: ${extractErrorText(text, r.status)}` };
    }
    await chrome.storage.local.set({
      lastPushedToken: key,
      lastSessionSyncAt: Date.now(),
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function registerScript() {
  const { script = '', scriptEnabled } = await chrome.storage.local.get(['script', 'scriptEnabled']);
  if (!scriptEnabled) return { ok: true, enabled: false };
  if (!chrome.userScripts) {
    return { ok: false, error: 'Trình duyệt chưa hỗ trợ userScripts' };
  }
  try {
    const old = await chrome.userScripts.getScripts({ ids: ['cds-user-script'] });
    const def = {
      id: 'cds-user-script',
      matches: ['https://cds.hcmict.io/*', 'https://id.vnpt.com.vn/*'],
      js: [{ code: script }],
      runAt: 'document_idle',
    };
    if (old.length) {
      await chrome.userScripts.update([def]);
    } else {
      await chrome.userScripts.register([def]);
    }
    return { ok: true, enabled: true };
  } catch (e) {
    return {
      ok: false,
      error: e.message + ' — bật Cho phép user script trong chi tiết addon',
    };
  }
}

chrome.runtime.onMessage.addListener((m, sender, send) => {
  (async () => {
    if (m.type === 'CDS_SESSION') {
      if (sender.url && !sender.url.startsWith(CDS_ORIGIN)) {
        send({ ok: false, error: 'Nguồn session không hợp lệ' });
        return;
      }
      if (!m.token) {
        send({ ok: false, error: 'Thiếu token' });
        return;
      }
      const st = await sessionStore();
      const session = { token: String(m.token), userId: m.userId ? String(m.userId) : '' };
      await st.set({ cdsSession: session });
      const syncRes = await pushSessionToWorker(session);
      send({ ok: true, workerSync: syncRes });
    } else if (m.type === 'GET_SESSION') {
      const st = await sessionStore();
      const { cdsSession } = await st.get('cdsSession');
      send({ ok: true, session: cdsSession || null });
    } else if (m.type === 'PUSH_SESSION_NOW') {
      const st = await sessionStore();
      const { cdsSession } = await st.get('cdsSession');
      send(await pushSessionToWorker(cdsSession, { force: true }));
    } else if (m.type === 'CHECK_NOW') {
      send(await checkTasks(Boolean(m.readOnly)));
    } else if (m.type === 'TOGGLE_TASK') {
      send(await toggleTask(m.id));
    } else if (m.type === 'CLEAR_LOCKS') {
      await chrome.storage.local.set({ doneLocks: {}, pausedLocks: {} });
      send({ ok: true });
    } else if (m.type === 'REGISTER_SCRIPT') {
      send(await registerScript());
    } else if (m.type === 'UNREGISTER_SCRIPT') {
      try {
        await chrome.userScripts?.unregister({ ids: ['cds-user-script'] });
      } catch {
        // Ignore if not registered.
      }
      send({ ok: true, enabled: false });
    } else {
      send({ ok: false, error: 'Lệnh không hợp lệ' });
    }
  })();
  return true;
});
