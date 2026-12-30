const API = 'https://api_cds.hcmict.io/api/';
const CDS_ORIGIN = 'https://cds.hcmict.io/';
const ALARM_NAME = 'cds-check';
const ALERT_THRESHOLDS = [80, 90, 95];
const DONE_LOCK_TTL_MS = 24 * 3600 * 1000;
const PAUSE_LOCK_TTL_MS = 24 * 3600 * 1000;
const ALERT_TTL_MS = 7 * 24 * 3600 * 1000;
const SAFETY_PAUSE_PCT = 98.5;
const ADAPTIVE_BOOST_PCT = 85;
const ALLOWED_SCAN_INTERVALS = [15, 60, 180, 300];
const DEFAULT_BSC_NOTIFY_TIME = '17:30';
const BSC_DAILY_END_HOUR = 22;
const BSC_OPTIMAL_CLOSE_PCT = 95;
const BSC_MIN_BUFFERED_PCT = 91;
const BSC_MAX_CLOSE_PCT = 99;
const BSC_THEORETICAL_MAX = 1.0275;
const MANUAL_PAUSE_TTL_MS = 12 * 3600 * 1000;
const BSC_OPT_CACHE_TTL_MS = 3600 * 1000;
const MAX_KNOWN_TASKS = 200;
const REQUEST_TIMEOUT_MS = 15000;
const RETRY_DELAYS_MS = [1200, 2200];

const inFlightDone = new Set();

chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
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

function normalizeScanInterval(raw) {
  const n = Number(raw);
  return ALLOWED_SCAN_INTERVALS.includes(n) ? n : 15;
}

function normalizeMonthMMYYYY(raw, nowMs = Date.now()) {
  const s = String(raw || '').trim();
  if (s) {
    const mmyyyy = /^(\d{1,2})\/(\d{4})$/.exec(s);
    if (mmyyyy) {
      const m = Number(mmyyyy[1]);
      if (m >= 1 && m <= 12) return `${pad2(m)}/${mmyyyy[2]}`;
    }
    const yyyymm = /^(\d{4})-(\d{1,2})$/.exec(s);
    if (yyyymm) {
      const m = Number(yyyymm[2]);
      if (m >= 1 && m <= 12) return `${pad2(m)}/${yyyymm[1]}`;
    }
  }
  const p = vnParts(nowMs);
  return `${pad2(p.month)}/${p.year}`;
}

function taskPriorityWeight(t) {
  if (!t || typeof t !== 'object') return 1;
  const num = Number(t.priority_id ?? t.level_priority ?? NaN);
  if (num === 3) return 3;
  if (num === 2) return 2;
  const text = String(t.priority ?? t.priority_name ?? '').normalize('NFC');
  if (/rất quan trọng|very\s*high|urgent/i.test(text)) return 3;
  if (/quan trọng|high/i.test(text)) return 2;
  return 1;
}

function computeBscOptimization(stats, openTasks = []) {
  const doneActual = Number(stats?.hours?.actual) || 0;
  const standard = Number(stats?.hours?.standard) || 0;
  const openPlannedSum = (openTasks || [])
    .filter((t) => t && t.state !== 'done' && Number(t.planned) > 0)
    .reduce((sum, t) => sum + Number(t.planned), 0);
  const target75 = standard * 0.75;

  let recommendedPct = BSC_OPTIMAL_CLOSE_PCT;
  let reason = 'max_efficiency';
  if (
    standard > 0 &&
    openPlannedSum > 0 &&
    doneActual + (BSC_OPTIMAL_CLOSE_PCT / 100) * openPlannedSum < target75
  ) {
    const needed = Math.ceil(((target75 - doneActual) / openPlannedSum) * 1000) / 10;
    recommendedPct = Math.min(BSC_MAX_CLOSE_PCT, Math.max(BSC_OPTIMAL_CLOSE_PCT, needed));
    reason = 'protect_75';
  }

  const currentBsc =
    stats?.bsc?.score !== undefined && stats?.bsc?.score !== null ? Number(stats.bsc.score) : null;
  const headroom =
    currentBsc !== null
      ? Math.max(0, Math.round((BSC_THEORETICAL_MAX - currentBsc) * 10000) / 10000)
      : null;

  return {
    recommendedPct,
    reason,
    maxBsc: BSC_THEORETICAL_MAX,
    currentBsc,
    headroom,
    target75: Math.round(target75 * 100) / 100,
    openPlannedSum: Math.round(openPlannedSum * 100) / 100,
  };
}

function taskTargetPctForBsc(bscOptimize, optimization, baseTargetPct, plannedHours, scanMinutes = 1) {
  const base = Number(baseTargetPct) || BSC_OPTIMAL_CLOSE_PCT;
  if (!bscOptimize) return base;
  if (optimization?.reason === 'protect_75') return base;
  const planned = Number(plannedHours) || 0;
  if (planned <= 0) return base;
  const stepPct = ((Number(scanMinutes) || 0) / 60 / planned) * 100;
  const buffered = Math.floor((95.2 - stepPct) * 10) / 10;
  return Math.min(BSC_OPTIMAL_CLOSE_PCT, Math.max(BSC_MIN_BUFFERED_PCT, buffered));
}

function sortTasksForBsc(tasks, nowMs = Date.now()) {
  const todayYmd = vnParts(nowMs).ymd;
  return (tasks || []).slice().sort((a, b) => {
    const overdueA = Boolean(a.scheduleEnd && a.scheduleEnd < todayYmd);
    const overdueB = Boolean(b.scheduleEnd && b.scheduleEnd < todayYmd);
    if (overdueA !== overdueB) return overdueA ? -1 : 1;

    const prioA = a.priorityWeight ?? taskPriorityWeight(a.raw || a);
    const prioB = b.priorityWeight ?? taskPriorityWeight(b.raw || b);

    if (overdueA && overdueB) {
      if (prioB !== prioA) return prioB - prioA;
      if (a.scheduleEnd !== b.scheduleEnd) return a.scheduleEnd < b.scheduleEnd ? -1 : 1;
      if ((b.pct || 0) !== (a.pct || 0)) return (b.pct || 0) - (a.pct || 0);
      return Number(a.id) - Number(b.id);
    }

    const datedA = Boolean(a.scheduleEnd);
    const datedB = Boolean(b.scheduleEnd);
    if (datedA !== datedB) return datedA ? -1 : 1;
    if (datedA && datedB && a.scheduleEnd !== b.scheduleEnd) {
      return a.scheduleEnd < b.scheduleEnd ? -1 : 1;
    }
    if (prioB !== prioA) return prioB - prioA;
    if ((b.pct || 0) !== (a.pct || 0)) return (b.pct || 0) - (a.pct || 0);
    if ((a.planned || 0) !== (b.planned || 0)) return (a.planned || 0) - (b.planned || 0);
    return Number(a.id) - Number(b.id);
  });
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

async function loadMonthlyStatsLocal(monthRaw = '', nowMs = Date.now()) {
  const st = await sessionStore();
  const { cdsSession } = await st.get('cdsSession');
  const { settings = {} } = await chrome.storage.local.get('settings');
  const uid = Number(cdsSession?.userId || settings.cdsUserId) || 0;
  if (!uid) {
    throw new Error('Thiếu CDS User ID — hãy đăng nhập cds.hcmict.io hoặc điền trong Cấu hình');
  }
  const month = normalizeMonthMMYYYY(monthRaw, nowMs);
  const encodedMonth = encodeURIComponent(month);

  const [detailRes, overdueRes, bscRes, statRes] = await Promise.allSettled([
    api(`report/dashboard/DashboardQLCV/getDetailByMonth?month=${encodedMonth}&assignee_id=${uid}`),
    api(`report/dashboard/DashboardQLCV/getCountWorkingOverDue?assignee_id=${uid}`),
    api(`revenue/DashboardBscUser/GetBscUserOfOneMonth?month=${encodedMonth}&assignee_id=${uid}`),
    api(`revenue/DashboardBscUser/GetStatisticalUserMonth?assignee_id=${uid}&month=${encodedMonth}`),
  ]);

  const results = [detailRes, overdueRes, bscRes, statRes];
  if (results.every((r) => r.status === 'rejected')) {
    const firstErr = results[0].reason;
    throw firstErr instanceof Error ? firstErr : new Error(String(firstErr || 'Không tải được thống kê CDS'));
  }

  const detailRow =
    detailRes.status === 'fulfilled' && Array.isArray(detailRes.value) && detailRes.value[0]
      ? detailRes.value[0]
      : null;
  const statObj =
    statRes.status === 'fulfilled' && statRes.value && typeof statRes.value === 'object'
      ? statRes.value
      : null;
  const bscRow =
    bscRes.status === 'fulfilled' && Array.isArray(bscRes.value) && bscRes.value[0]
      ? bscRes.value[0]
      : null;

  const actual = Number(statObj?.tong_thoi_gian_thuc_hien ?? detailRow?.ActualHourNums ?? 0) || 0;
  const schedule = Number(statObj?.tong_thoi_gian_giao ?? detailRow?.ScheduleHourNums ?? 0) || 0;
  const standard = Number(statObj?.quy_thoi_gian_tieu_chuan ?? detailRow?.StandardHourNums ?? 0) || 0;
  const pctSchedule =
    schedule > 0
      ? Math.round((actual / schedule) * 10000) / 100
      : Number(detailRow?.PercentActualSchedule) || 0;
  const pctStandard =
    standard > 0
      ? Math.round((actual / standard) * 10000) / 100
      : Number(detailRow?.PercentActualStandard) || 0;
  const target75 = standard * 0.75;
  const missingFor75 = standard > 0 && actual < target75 ? Math.round((target75 - actual) * 100) / 100 : 0;

  const overdueCount = overdueRes.status === 'fulfilled' ? Number(overdueRes.value) || 0 : 0;
  const bscScore = bscRow?.bsc !== undefined && bscRow?.bsc !== null ? Number(bscRow.bsc) || 0 : null;
  const bscPct = bscScore !== null ? Math.round(bscScore * 10000) / 100 : null;
  const bscDetails = Array.isArray(bscRow?.details)
    ? bscRow.details.map((d) => ({
        stt: Number(d.stt) || 0,
        fieldName: String(d.field_name || ''),
        tlht: Number(d.tlht) || 0,
        result: Number(d.result) || 0,
        formula: String(d.calculation_formula || ''),
      }))
    : [];

  const baseStats = {
    month,
    hours: {
      actual: Math.round(actual * 100) / 100,
      schedule: Math.round(schedule * 100) / 100,
      standard: Math.round(standard * 100) / 100,
      pctSchedule: Math.round(pctSchedule * 100) / 100,
      pctStandard: Math.round(pctStandard * 100) / 100,
      missingFor75,
    },
    overdueCount,
    bsc: { score: bscScore, pct: bscPct, details: bscDetails },
    summary: {
      total: Number(statObj?.tong_cong_viec) || 0,
      done: Number(statObj?.cong_viec_hoan_thanh) || 0,
      undone: Number(statObj?.cong_viec_chua_hoan_thanh) || 0,
      early: Number(statObj?.cong_viec_hoan_thanh_som_han) || 0,
      ontime: Number(statObj?.cong_viec_hoan_thanh_dung_han) || 0,
      late: Number(statObj?.cong_viec_hoan_thanh_tre_han) || 0,
      undoneLate: Number(statObj?.cong_viec_chua_hoan_thanh_tre_han) || 0,
      ratingSum: Number(statObj?.tong_danh_gia_chat_luong) || 0,
      ratingQuota: Number(statObj?.tong_diem_dinh_muc) || 0,
      violations: Number(statObj?.tong_vi_pham) || 0,
      dissatisfied: Number(statObj?.tong_khong_hai_long) || 0,
    },
  };
  return {
    ...baseStats,
    optimization: computeBscOptimization(baseStats, []),
  };
}

function formatBscTelegramMessage(stats, options = {}) {
  const title = options.title || `📊 Báo cáo Giờ làm & BSC tháng ${stats.month}`;
  const h = stats.hours || {};
  const s = stats.summary || {};
  const b = stats.bsc || {};

  const lines = [
    title,
    `• Giờ thực hiện: ${Number(h.actual || 0).toFixed(2)}/${h.standard || 0}h chuẩn (${Number(h.pctStandard || 0).toFixed(2)}%)`,
    `• So với giờ giao: ${Number(h.actual || 0).toFixed(2)}/${h.schedule || 0}h (${Number(h.pctSchedule || 0).toFixed(2)}%)`,
  ];
  if (h.standard > 0 && h.missingFor75 > 0) {
    lines.push(`⚠ Dưới mốc 75% quỹ chuẩn — còn thiếu ${Number(h.missingFor75).toFixed(2)}h để tính đầy đủ Hiệu suất`);
  }
  lines.push(
    `• Công việc: ${s.done || 0}/${s.total || 0} xong (sớm ${s.early || 0} · đúng ${s.ontime || 0} · trễ ${s.late || 0} · quá hạn ${stats.overdueCount || 0})`
  );
  if (b.score !== null && b.score !== undefined) {
    lines.push('', `🏆 Điểm BSC tháng ${stats.month}: ${Number(b.score).toFixed(4)} (${Number(b.pct ?? b.score * 100).toFixed(2)}%)`);
    for (const d of b.details || []) {
      lines.push(`  - ${d.fieldName}: ${Number(d.tlht).toFixed(2)}% (điểm ${Number(d.result).toFixed(4)})`);
    }
  } else {
    lines.push('', `ℹ Chưa có dữ liệu điểm BSC tháng ${stats.month}.`);
  }
  return lines.join('\n');
}

async function maybeSendLocalDailyBsc(nowMs = Date.now()) {
  const stored = await chrome.storage.local.get(['settings', 'bscReportDate']);
  const s = stored.settings || {};
  if (s.bscNotifyDaily === false || !s.tgToken || !s.tgChat) return;
  const vn = vnParts(nowMs);
  if (vn.hours >= BSC_DAILY_END_HOUR) return;
  if (!closeTimeReached(s.bscNotifyTime || DEFAULT_BSC_NOTIFY_TIME, nowMs)) return;
  if (stored.bscReportDate === vn.ymd) return;
  const stats = await loadMonthlyStatsLocal('', nowMs);
  await telegram(
    formatBscTelegramMessage(stats, {
      title: `📊 Tổng kết ngày ${vn.dmy} (Tháng ${stats.month})`,
    }),
    s
  );
  await chrome.storage.local.set({ bscReportDate: vn.ymd });
}

async function runScheduledCheck() {
  const stored = await chrome.storage.local.get(['settings', 'lastLocalCheckAt', 'lastMaxRunningPct']);
  const settings = stored.settings || {};
  const isWorkerMode = settings.runMode === 'worker' && Boolean(settings.workerUrl);
  const readOnly = isWorkerMode;
  const nowMs = Date.now();

  if (!isWorkerMode) {
    const scanIntervalMinutes = normalizeScanInterval(settings.scanIntervalMinutes);
    const adaptiveScan = settings.bscOptimize !== false ? true : settings.adaptiveScan !== false;
    const effectiveMin =
      adaptiveScan && Number(stored.lastMaxRunningPct) >= ADAPTIVE_BOOST_PCT
        ? 1
        : scanIntervalMinutes;
    if (
      stored.lastLocalCheckAt &&
      effectiveMin > 1 &&
      nowMs - Number(stored.lastLocalCheckAt) < (effectiveMin - 0.2) * 60 * 1000
    ) {
      await maybeSendLocalDailyBsc(nowMs).catch(() => {});
      return { ok: true, skipped: true, reason: 'interval_not_due' };
    }
  }

  const res = await checkTasks(readOnly);
  if (!isWorkerMode && res?.ok) {
    await maybeSendLocalDailyBsc(nowMs).catch(() => {});
  }
  return res;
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
    const { manualPauseLocks: rawManual } = await chrome.storage.local.get('manualPauseLocks');
    const manualPauseLocks = pruneLocks(rawManual, MANUAL_PAUSE_TTL_MS, Date.now());
    if (wasRun) manualPauseLocks[Number(id)] = Date.now();
    else delete manualPauseLocks[Number(id)];
    await chrome.storage.local.set({ manualPauseLocks });
    await telegram(`${wasRun ? '⏸ Đã dừng task' : '▶ Đã chạy task'}\n${taskLine(t, t.used, t.planned)}`);
    return { ok: true, action: wasRun ? 'pause' : 'start', id: Number(id) };
  } catch (e) {
    await telegram('❌ Lỗi thao tác task ' + id + ': ' + e.message);
    return { ok: false, error: e.message };
  }
}

async function doneTaskManual(id) {
  const taskId = Number(id);
  try {
    const r = await checkTasks(true);
    if (!r.ok) throw new Error(r.error || 'Không tải được danh sách task');
    const tasks = r.tasks || [];
    const t = tasks.find((x) => Number(x.id) === taskId);
    if (!t) throw new Error('Không tìm thấy task ' + taskId);
    if (t.state === 'done') {
      return { ok: false, error: 'Task đã hoàn thành rồi' };
    }

    const stored = await chrome.storage.local.get(['settings', 'doneLocks', 'manualPauseLocks']);
    const settings = stored.settings || {};
    const manualPauseLocks = pruneLocks(stored.manualPauseLocks, MANUAL_PAUSE_TTL_MS, Date.now());
    const noteTemplate = settings.taskNotes?.[String(taskId)] || settings.content || '';
    const commentText = renderContent(noteTemplate, { code: t.code, task_name: t.name });
    if (!commentText) {
      return {
        ok: false,
        error: 'Chưa có nội dung hoàn thành — bấm ✎ nhập ghi chú riêng hoặc điền trong Cấu hình',
      };
    }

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

    if (t.state === 'pause') {
      const resumeRes = await api('work/Task/DoingTask', { task_id: taskId });
      if (String(resumeRes) !== '1') {
        throw new Error('CDS không xác nhận bật lại task trước khi hoàn thành');
      }
    }

    const doneRes = await api('work/Task/DoneTask', { task_id: taskId });
    if (String(doneRes) !== '1') {
      throw new Error('CDS không xác nhận hoàn thành task');
    }

    const nowMs = Date.now();
    const doneLocks = pruneLocks(stored.doneLocks, DONE_LOCK_TTL_MS, nowMs);
    doneLocks[taskId] = nowMs;

    let queue = Array.isArray(settings.queue) ? settings.queue.map(Number) : [];
    const storagePatch = { doneLocks, bscOptCache: null };
    if (queue.includes(taskId)) {
      queue = queue.filter((qId) => qId !== taskId);
      storagePatch.settings = { ...settings, queue };
    }

    let nextMsg = '';
    const bscOptimize = settings.bscOptimize !== false;
    let next = null;
    let nextReason = '';
    if ((settings.autoNext || bscOptimize) && queue.length) {
      next = queue
        .map((qId) => tasks.find((y) => Number(y.id) === qId))
        .find((y) => y && Number(y.id) !== taskId && y.state !== 'run' && y.state !== 'done' && !manualPauseLocks[Number(y.id)]) || null;
      if (next) nextReason = 'queue';
    }
    if (!next && bscOptimize) {
      next = sortTasksForBsc(
        tasks.filter((y) => Number(y.id) !== taskId && y.state !== 'run' && y.state !== 'done' && !manualPauseLocks[Number(y.id)]),
        nowMs
      )[0] || null;
      if (next) nextReason = 'bsc';
    }
    if (next) {
      const x = await api('work/Task/DoingTask', { task_id: Number(next.id) });
      if (String(x) !== '1') {
        throw new Error('CDS không xác nhận chạy task tiếp theo ' + (typeof x === 'string' ? x : ''));
      }
      nextMsg =
        nextReason === 'queue'
          ? `\n▶ Tự chạy task tiếp theo: ${next.code} – ${next.name}`
          : `\n⚡ Tự chạy task tối ưu BSC: ${next.code} – ${next.name}`;
    }

    await chrome.storage.local.set(storagePatch);

    let bscLine = '';
    if (settings.bscNotifyOnDone !== false) {
      try {
        const stats = await loadMonthlyStatsLocal('', nowMs);
        const bscPart =
          stats.bsc.score !== null && stats.bsc.score !== undefined
            ? ` · BSC: ${stats.bsc.score.toFixed(4)} (${stats.bsc.pct.toFixed(1)}%)`
            : '';
        bscLine = `\n📊 Tháng ${stats.month}: ${stats.hours.actual.toFixed(2)}/${stats.hours.standard}h (${stats.hours.pctStandard.toFixed(1)}%)${bscPart}`;
      } catch {
        // Non-fatal.
      }
    }

    await telegram(`✅ Đã báo hoàn thành task\n${taskLine(t, t.used, t.planned)}${nextMsg}${bscLine}`, settings);
    return { ok: true, id: taskId, code: t.code, nextMsg };
  } catch (e) {
    await telegram('❌ Lỗi đóng task ' + taskId + ': ' + e.message);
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
      'manualPauseLocks',
      'knownTasks',
      'bscOptCache',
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
    const manualPauseLocks = pruneLocks(stored.manualPauseLocks, MANUAL_PAUSE_TTL_MS, nowMs);
    let queueChanged = false;
    let bscCacheCleared = false;
    let queue = Array.isArray(settings.queue) ? settings.queue.map(Number) : [];
    const bscOptimize = settings.bscOptimize !== false;
    const effectiveCloseOnEndDate = bscOptimize ? false : Boolean(settings.closeOnEndDate);
    const effectiveSettings = { ...settings, closeOnEndDate: effectiveCloseOnEndDate };

    let nextBscCache = stored.bscOptCache || null;
    let bscOptimization = null;
    let targetPct = Math.min(100, Math.max(1, Number(settings.percent) || 99));
    if (bscOptimize) {
      const curMonth = normalizeMonthMMYYYY('', nowMs);
      let cachedStats = null;
      if (
        nextBscCache &&
        nextBscCache.month === curMonth &&
        nowMs - Number(nextBscCache.at || 0) <= BSC_OPT_CACHE_TTL_MS &&
        nextBscCache.stats
      ) {
        cachedStats = nextBscCache.stats;
      } else {
        try {
          cachedStats = await loadMonthlyStatsLocal(curMonth, nowMs);
          nextBscCache = { month: curMonth, at: nowMs, stats: cachedStats };
        } catch {
          cachedStats = nextBscCache?.stats || null;
        }
      }
      const openTasksPreview = list
        .filter((t) => stateOf(t) !== 'done')
        .map((t) => ({ state: stateOf(t), planned: Number(t.planned_duration_time) || 0 }));
      bscOptimization = computeBscOptimization(cachedStats, openTasksPreview);
      targetPct = bscOptimization.recommendedPct;
    }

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
      const taskTargetPct = taskTargetPctForBsc(bscOptimize, bscOptimization, targetPct, planned, 1);
      const taskSafetyPausePct = Math.min(taskTargetPct, SAFETY_PAUSE_PCT);
      const scheduleEnd = normalizeDateYMD(t.schedule_ed || t.schedule_end);
      let eta = null;
      if (running && planned > 0 && pct < taskTargetPct) {
        const remainingHours = Math.max(0, (planned * taskTargetPct) / 100 - used);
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
        priorityWeight: taskPriorityWeight(t),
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
        const reachedEnd = endDateReached(t, effectiveSettings, nowMs);

        // If closeOnEndDate is enabled (and not overridden by Auto-BSC) and task is about to hit 100% before due date,
        // auto-pause at ~98.5% to avoid overflowing planned hours.
        if (
          !noAuto &&
          settings.autoDone &&
          effectiveCloseOnEndDate &&
          running &&
          planned > 0 &&
          !reachedEnd &&
          pct >= taskSafetyPausePct &&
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
          running || (effectiveCloseOnEndDate && state === 'pause' && reachedEnd);

        if (
          !noAuto &&
          settings.autoDone &&
          commentText &&
          eligibleState &&
          planned > 0 &&
          pct >= taskTargetPct &&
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
            bscCacheCleared = true;
            if (queue.includes(taskId)) {
              queue = queue.filter((id) => id !== taskId);
              queueChanged = true;
            }

            let nextMsg = '';
            let next = null;
            let nextReason = '';
            if ((settings.autoNext || bscOptimize) && queue.length) {
              next = queue
                .map((id) => list.find((y) => Number(y.task_id) === id))
                .find((y) => y && Number(y.task_id) !== taskId && stateOf(y) !== 'run' && stateOf(y) !== 'done' && !manualPauseLocks[Number(y.task_id)]) || null;
              if (next) nextReason = 'queue';
            }
            if (!next && bscOptimize) {
              const candidates = sortTasksForBsc(
                out.filter((y) => y.id !== taskId && (stateMap.get(y.id) || y.state) !== 'run' && (stateMap.get(y.id) || y.state) !== 'done' && !manualPauseLocks[y.id]),
                nowMs
              );
              const pick = candidates[0];
              if (pick) {
                next = list.find((y) => Number(y.task_id) === pick.id) || null;
                if (next) nextReason = 'bsc';
              }
            }
            if (next) {
              const x = await api('work/Task/DoingTask', { task_id: Number(next.task_id) });
              if (String(x) !== '1') {
                throw new Error('CDS không xác nhận chạy task tiếp theo ' + (typeof x === 'string' ? x : ''));
              }
              stateMap.set(Number(next.task_id), 'run');
              nextMsg =
                nextReason === 'queue'
                  ? `\n▶ Tự chạy task tiếp theo: ${next.code} – ${next.task_name || ''}`
                  : `\n⚡ Tự chạy task tối ưu BSC: ${next.code} – ${next.task_name || ''}`;
            }

            stateMap.set(taskId, 'done');
            hasRunning = Boolean(nextMsg) || [...stateMap.values()].some((stVal) => stVal === 'run');
            let bscLine = '';
            if (settings.bscNotifyOnDone !== false) {
              try {
                const stats = await loadMonthlyStatsLocal('', nowMs);
                const bscPart =
                  stats.bsc.score !== null && stats.bsc.score !== undefined
                    ? ` · BSC: ${stats.bsc.score.toFixed(4)} (${stats.bsc.pct.toFixed(1)}%)`
                    : '';
                bscLine = `\n📊 Tháng ${stats.month}: ${stats.hours.actual.toFixed(2)}/${stats.hours.standard}h (${stats.hours.pctStandard.toFixed(1)}%)${bscPart}`;
              } catch {
                // Non-fatal.
              }
            }
            await telegram(`✅ Đã báo hoàn thành task\n${taskLine(t, used, planned)}${nextMsg}${bscLine}`, settings);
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
        if ((settings.autoNext || bscOptimize) && queue.length) {
          candidate = queue
            .map((id) => out.find((y) => y.id === id))
            .find((y) => y && (stateMap.get(y.id) || y.state) !== 'run' && (stateMap.get(y.id) || y.state) !== 'done' && !manualPauseLocks[y.id]) || null;
          if (candidate) reason = 'queue';
        }
        if (!candidate && bscOptimize) {
          candidate = sortTasksForBsc(
            out.filter((y) => {
              const stVal = stateMap.get(y.id) || y.state;
              return (stVal === 'new' || stVal === 'pause') && !manualPauseLocks[y.id];
            }),
            nowMs
          )[0] || null;
          if (candidate) reason = 'bsc';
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
              : reason === 'bsc'
                ? `⚡ Tự chạy task tối ưu BSC (đóng ${targetPct}%):\n${candidate.code} – ${candidate.name}\nHạn: ${endLabel} · Kế hoạch: ${candidate.planned} giờ`
                : `▶ Đã tự chạy task mới được giao:\n${candidate.code} – ${candidate.name}\nHạn: ${endLabel} · Kế hoạch: ${candidate.planned} giờ`;
          await telegram(msg, settings);
        }
      } catch (autoErr) {
        taskErrors.push('auto-start: ' + autoErr.message);
      }
    }

    let maxRunningPct = 0;
    for (const item of out) {
      if (item.running && item.planned > 0 && item.pct > maxRunningPct) {
        maxRunningPct = item.pct;
      }
    }
    const storagePatch = {
      notified,
      doneLocks,
      pausedLocks,
      manualPauseLocks,
      bscOptCache: bscCacheCleared ? null : nextBscCache,
      lastLocalCheckAt: nowMs,
      lastMaxRunningPct: Math.round(maxRunningPct * 10) / 10,
    };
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
      effectiveTargetPct: targetPct,
      bscOptimization,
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
    return { ok: false, skipped: true, error: 'Chưa cấu hình Vercel URL / Sync key' };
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
    } else if (m.type === 'DONE_TASK') {
      send(await doneTaskManual(m.id));
    } else if (m.type === 'CLEAR_LOCKS') {
      await chrome.storage.local.set({ doneLocks: {}, pausedLocks: {} });
      send({ ok: true });
    } else if (m.type === 'GET_MONTHLY_STATS') {
      try {
        const stats = await loadMonthlyStatsLocal(m.month || '');
        send({ ok: true, ...stats });
      } catch (e) {
        send({ ok: false, error: e.message });
      }
    } else if (m.type === 'SEND_BSC_TELEGRAM') {
      try {
        const { settings = {} } = await chrome.storage.local.get('settings');
        if (!settings.tgToken || !settings.tgChat) {
          throw new Error('Chưa nhập Bot token / Chat ID trong Cấu hình');
        }
        const stats = await loadMonthlyStatsLocal(m.month || '');
        const r = await fetch(`https://api.telegram.org/bot${settings.tgToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: settings.tgChat, text: formatBscTelegramMessage(stats) }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) {
          throw new Error(j.description || 'HTTP ' + r.status);
        }
        send({ ok: true, sent: true, stats });
      } catch (e) {
        send({ ok: false, error: e.message });
      }
    } else {
      send({ ok: false, error: 'Lệnh không hợp lệ' });
    }
  })();
  return true;
});
