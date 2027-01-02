// CDS Task Vercel Server 0.12-test (100% Vercel — no Cloudflare Worker required)
//
// Storage: private Vercel Blob (via state store wrapper)
// Schedule: Vercel Schedules (*/15 * * * * Asia/Ho_Chi_Minh, private api/cron.js)
//
// Required env var:
//   SYNC_KEY
// Recommended env vars (override values synced from addon):
//   CDS_USERNAME, CDS_PASSWORD, CDS_USER_ID,
//   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
//   TG_WEBHOOK_SECRET (optional), CDS_API_KEY (optional), CDS_TOKEN (optional)

export const SERVER_VERSION = '0.12-test';
export const SERVICE_NAME = 'cds-task-vercel';
export const SCHEDULE_CADENCE = '15m';
export const ALLOWED_SCAN_INTERVALS = [15, 60, 180, 300];
export const ADAPTIVE_BOOST_PCT = 85;
export const BSC_OPTIMAL_CLOSE_PCT = 95;
export const BSC_MIN_BUFFERED_PCT = 91;
export const BSC_MAX_CLOSE_PCT = 99;
export const BSC_THEORETICAL_MAX = 1.0275;

const DEFAULT_BSC_NOTIFY_TIME = '17:30';
const BSC_DAILY_END_HOUR = 22;
const BSC_OPT_CACHE_TTL_S = 6 * 3600;
const MANUAL_PAUSE_TTL_S = 12 * 3600;

const API = 'https://api_cds.hcmict.io/api/';
const SERVICE_URL = 'https://cds.hcmict.io';
const CAS_HOST = 'id.vnpt.com.vn';
const ALERT_THRESHOLDS = [80, 90, 95];
const SAFETY_PAUSE_PCT = 98.5;
const MAX_KNOWN_TASKS = 200;
const DONE_LOCK_TTL_S = 24 * 3600;
const PAUSE_LOCK_TTL_S = 24 * 3600;
const ALERT_TTL_MS = 7 * 24 * 3600 * 1000;
const LOGIN_COOLDOWN_MS = 6 * 3600 * 1000;
const ERROR_ALERT_COOLDOWN_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15000;
const RETRY_DELAYS_MS = [1200, 2200];
const QUIET_START_HOUR = 21;
const QUIET_END_HOUR = 7;

function buildCorsHeaders(req) {
  const origin = req?.headers?.get('origin') || '';
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Telegram-Bot-Api-Secret-Token',
    'Access-Control-Max-Age': '86400',
  };
  if (origin && (origin.startsWith('chrome-extension://') || origin.startsWith('extension://'))) {
    headers['Access-Control-Allow-Origin'] = origin;
  } else {
    headers['Access-Control-Allow-Origin'] = '*';
  }
  return headers;
}

const json = (data, status = 200, req = null) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...buildCorsHeaders(req),
    },
  });

function logInfo(message, extra = {}) {
  console.log(JSON.stringify({ level: 'info', message, ...extra }));
}

function logError(message, extra = {}) {
  console.error(JSON.stringify({ level: 'error', message, ...extra }));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function vnParts(ms = Date.now()) {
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

export function nowVN(ms = Date.now()) {
  const p = vnParts(ms);
  return `${p.hm}:${pad2(p.seconds)} ${p.dmy}`;
}

export function formatTimeVN(ms) {
  const p = vnParts(ms);
  return `${p.hm} ngày ${pad2(p.day)}/${pad2(p.month)}`;
}

export function normalizeDateYMD(raw) {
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

export function normalizeScanInterval(raw) {
  const n = Number(raw);
  return ALLOWED_SCAN_INTERVALS.includes(n) ? n : 15;
}

export function normalizeMonthMMYYYY(raw, nowMs = Date.now()) {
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

export function parseVN(raw) {
  if (!raw) return null;
  const s = String(raw).normalize('NFC').trim();
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/.exec(s);
  if (!m) return null;
  const iso = `${m[3]}-${pad2(m[2])}-${pad2(m[1])}T${pad2(m[4])}:${m[5]}:00+07:00`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function stateOf(t) {
  if (t.status_id == 10 || t.status_id == 3 || Boolean(t.actual_end)) return 'done';
  if (t.status_id == 0) return 'new';
  if (t.status_id == 2 && t.running_flag != 2) return 'run';
  return 'pause';
}

export function taskPriorityWeight(t) {
  if (!t || typeof t !== 'object') return 1;
  const num = Number(t.priority_id ?? t.level_priority ?? NaN);
  if (num === 3) return 3;
  if (num === 2) return 2;
  const text = String(t.priority ?? t.priority_name ?? '').normalize('NFC');
  if (/rất quan trọng|very\s*high|urgent/i.test(text)) return 3;
  if (/quan trọng|high/i.test(text)) return 2;
  return 1;
}

export function computeBscOptimization(stats, openTasks = []) {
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

export function taskTargetPctForBsc(bscPlan, plannedHours, scanMinutes = 15) {
  const base = Number(bscPlan?.targetPct) || BSC_OPTIMAL_CLOSE_PCT;
  if (!bscPlan?.bscOptimize) return base;
  if (bscPlan.optimization?.reason === 'protect_75') return base;
  const planned = Number(plannedHours) || 0;
  if (planned <= 0) return base;
  const stepPct = ((Number(scanMinutes) || 0) / 60 / planned) * 100;
  const buffered = Math.floor((95.2 - stepPct) * 10) / 10;
  return Math.min(BSC_OPTIMAL_CLOSE_PCT, Math.max(BSC_MIN_BUFFERED_PCT, buffered));
}

export function sortTasksForBsc(tasks, nowMs = Date.now()) {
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

export function closeTimeReached(closeTime, nowMs = Date.now()) {
  if (!closeTime) return true;
  const parts = String(closeTime).split(':').map(Number);
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    return true;
  }
  const now = vnParts(nowMs);
  return now.hours * 60 + now.minutes >= parts[0] * 60 + parts[1];
}

export function endDateReached(t, settings = {}, nowMs = Date.now()) {
  if (!settings.closeOnEndDate) return true;
  const endYmd = normalizeDateYMD(t.schedule_ed || t.schedule_end);
  if (!endYmd) return false;
  const todayYmd = vnParts(nowMs).ymd;
  if (todayYmd > endYmd) return true;
  if (todayYmd < endYmd) return false;
  return closeTimeReached(settings.closeTime || '17:00', nowMs);
}

function isQuietHour(nowMs = Date.now()) {
  const h = vnParts(nowMs).hours;
  return h >= QUIET_START_HOUR || h < QUIET_END_HOUR;
}

function renderContent(template, task) {
  return String(template || '')
    .trim()
    .replaceAll('{{code}}', String(task.code || ''))
    .replaceAll('{{task_name}}', String(task.task_name || task.name || ''));
}

function taskLine(t, used, planned, nowMs = Date.now()) {
  const name = t.task_name || t.name || '';
  const pct = planned ? Math.round((used / planned) * 1000) / 10 : 0;
  return `${t.code} – ${name}\nThời gian: ${nowVN(nowMs)}\nĐã dùng: ${pct}% (${used.toFixed(2)}/${planned} giờ)`;
}

function decodeHtmlEntities(s) {
  return String(s || '')
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
}

function parseTagAttr(tag, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tag);
  if (!m) return null;
  return decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? '');
}

export function extractForm(html, requiredField) {
  const text = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
  const forms = [...text.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)];
  const fieldRe = new RegExp(`\\bname\\s*=\\s*["']?${requiredField}["'\\s>/]`, 'i');

  let matched = forms.find((f) => fieldRe.test(f[2]));
  if (!matched && forms.length === 1) {
    matched = forms[0];
  }

  const formAttrs = matched ? matched[1] : '';
  const formBody = matched ? matched[2] : text;
  const action = parseTagAttr(`<form ${formAttrs}>`, 'action') || '';
  const fields = {};

  for (const m of formBody.matchAll(/<input\b[^>]*>/gi)) {
    const tag = m[0];
    const name = parseTagAttr(tag, 'name');
    if (!name) continue;
    const type = (parseTagAttr(tag, 'type') || 'text').toLowerCase();
    if (type === 'submit' && name !== '_eventId') continue;
    if ((type === 'checkbox' || type === 'radio') && !/\bchecked\b/i.test(tag)) continue;
    const value = parseTagAttr(tag, 'value') ?? '';
    fields[name] = value;
  }

  return { action, fields, found: Boolean(matched) };
}

export async function verifySecret(provided, expected) {
  if (typeof expected !== 'string' || expected.length === 0) return false;
  if (typeof provided !== 'string' || provided.length === 0) return false;
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    globalThis.crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    globalThis.crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  if (typeof globalThis.crypto.subtle.timingSafeEqual === 'function') {
    return globalThis.crypto.subtle.timingSafeEqual(providedHash, expectedHash);
  }
  const a = new Uint8Array(providedHash);
  const b = new Uint8Array(expectedHash);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function readJsonStore(store, key, fallback) {
  const raw = await store.get(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function resolveCreds(env, cfg = {}) {
  const c = cfg.credentials || {};
  return {
    username: env.CDS_USERNAME || c.username || '',
    password: env.CDS_PASSWORD || c.password || '',
    userId: String(env.CDS_USER_ID || c.userId || ''),
    apiKey: env.CDS_API_KEY || c.apiKey || '',
    telegramToken: env.TELEGRAM_BOT_TOKEN || c.telegramToken || '',
    telegramChatId: String(env.TELEGRAM_CHAT_ID || c.telegramChatId || cfg.settings?.tgChat || ''),
    webhookSecret: env.TG_WEBHOOK_SECRET || cfg.webhookSecret || '',
  };
}

async function tg(creds, text) {
  if (!creds?.telegramToken || !creds?.telegramChatId) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${creds.telegramToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: creds.telegramChatId, text }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!r.ok) {
      logError('telegram send failed', { status: r.status });
      return false;
    }
    return true;
  } catch (e) {
    logError('telegram send error', { error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

async function tgErrorWithCooldown(store, creds, message) {
  const nowMs = Date.now();
  const prev = await readJsonStore(store, 'lastErrorAlert', null);
  if (prev && prev.message === message && nowMs - Number(prev.at) < ERROR_ALERT_COOLDOWN_MS) {
    return false;
  }
  await store.put('lastErrorAlert', JSON.stringify({ message, at: nowMs }), {
    expirationTtl: 3600,
  });
  return tg(creds, message);
}

function extractErrorSnippet(rawText, status) {
  const s = String(rawText || '').trim();
  return s ? s.slice(0, 200) : `HTTP ${status}`;
}

async function cdsApi(ctx, path, body) {
  if (!ctx.token) {
    throw new Error('Chưa có CDS_TOKEN');
  }
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + ctx.token,
  };
  if (ctx.creds.apiKey) {
    headers['x-api-key'] = ctx.creds.apiKey;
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
      throw new Error('CDS quá tải giới hạn 10 req/giây (HTTP 429)');
    }

    const contentType = r.headers.get('content-type') || '';
    const rawText = await r.text();

    if (!r.ok) {
      throw new Error(`API CDS lỗi HTTP ${r.status}: ${extractErrorSnippet(rawText, r.status)}`);
    }
    if (!contentType.includes('json')) {
      throw new Error(`API CDS trả dữ liệu không phải JSON: ${extractErrorSnippet(rawText, r.status)}`);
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

function mergeCookies(oldJar, headers) {
  const jar = { ...(oldJar || {}) };
  let list = [];
  if (typeof headers.getSetCookie === 'function') {
    list = headers.getSetCookie();
  } else {
    const single = headers.get('set-cookie');
    if (single) list = [single];
  }
  for (const item of list) {
    const pair = String(item).split(';')[0];
    const eq = pair.indexOf('=');
    if (eq > 0) {
      jar[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
  }
  return jar;
}

function cookieHeader(jar) {
  return Object.entries(jar || {})
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function extractCasError(html) {
  const clean = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
  const blocks = [
    ...clean.matchAll(/<div\b[^>]*(?:id=["']msg["']|class=["'][^"']*(?:errors?|alert)[^"']*["'])[^>]*>([\s\S]*?)<\/div>/gi),
  ];
  for (const b of blocks) {
    const text = decodeHtmlEntities(
      String(b[1] || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    );
    if (text && !/browser does not accept cookies/i.test(text)) {
      return text.slice(0, 180);
    }
  }
  return '';
}

function casHeaders(extra = {}) {
  return {
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
    ...extra,
  };
}

async function casFollow(url, state, init = {}) {
  let currentUrl = url;
  let currentInit = { ...init };

  for (let hop = 0; hop < 6; hop += 1) {
    const headers = casHeaders(currentInit.headers || {});
    const cookieStr = cookieHeader(state.cookies);
    if (cookieStr) headers.Cookie = cookieStr;

    const r = await fetch(currentUrl, {
      ...currentInit,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    state.cookies = mergeCookies(state.cookies, r.headers);
    const loc = r.headers.get('location');

    if (r.status >= 300 && r.status < 400 && loc) {
      const nextUrl = new URL(loc, currentUrl);
      if (nextUrl.searchParams.has('ticket') || nextUrl.origin === SERVICE_URL) {
        return { response: r, finalUrl: currentUrl, ticketLocation: nextUrl.toString() };
      }
      if (nextUrl.hostname === CAS_HOST) {
        currentUrl = nextUrl.toString();
        currentInit = { method: 'GET' };
        continue;
      }
      return { response: r, finalUrl: currentUrl, ticketLocation: nextUrl.toString() };
    }

    return { response: r, finalUrl: currentUrl, ticketLocation: '' };
  }

  throw new Error('CAS redirect quá nhiều lần');
}

export function extractTokenString(data) {
  const candidates = [
    data?.token?.access_token,
    data?.token?.accessToken,
    data?.token?.token,
    typeof data?.token === 'string' ? data.token : '',
    data?.access_token,
    data?.accessToken,
  ];
  for (const c of candidates) {
    if (typeof c === 'string') {
      const trimmed = c.trim();
      if (trimmed && trimmed !== '[object Object]') {
        return trimmed;
      }
    }
  }
  return '';
}

function resolveActionUrl(action, fallbackUrl) {
  if (!action) return fallbackUrl;
  try {
    return new URL(action, fallbackUrl).toString();
  } catch {
    return fallbackUrl;
  }
}

export async function startLogin(env, store, cfg = {}, options = {}) {
  const { force = false, nowMs = Date.now() } = options;
  const creds = resolveCreds(env, cfg);
  const settings = cfg.settings || {};

  if (!creds.username || !creds.password) {
    throw new Error('Chưa cấu hình Email đăng nhập VNPT / Mật khẩu VNPT (trong addon hoặc Vercel env)');
  }

  const existing = await readJsonStore(store, 'loginState', null);
  if (!force && existing?.stage === 'awaitingOtp' && nowMs - Number(existing.createdAt) < 10 * 60 * 1000) {
    return { skipped: true, reason: 'already_awaiting_otp', state: existing };
  }

  if (!force) {
    if (settings.quietHours !== false && isQuietHour(nowMs)) {
      return { skipped: true, reason: 'quiet_hours' };
    }
    const cooldown = await readJsonStore(store, 'loginCooldown', null);
    if (cooldown && nowMs - Number(cooldown.at) < LOGIN_COOLDOWN_MS) {
      return { skipped: true, reason: 'cooldown' };
    }
  }

  const rr = await fetch(
    `${API}auth/authSSO/redirect-sso?service_url=${encodeURIComponent(SERVICE_URL)}`,
    { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
  );
  const rj = await rr.json();
  const casUrl = rj?.data;
  if (!casUrl) {
    throw new Error('CDS không trả URL đăng nhập CAS');
  }

  const state = {
    stage: 'password',
    casUrl,
    actionUrl: casUrl,
    cookies: {},
    hidden: {},
    createdAt: nowMs,
  };

  const getStep = await casFollow(casUrl, state, { method: 'GET' });
  const loginHtml = await getStep.response.text();
  const loginForm = extractForm(loginHtml, 'username');
  const loginPostUrl = resolveActionUrl(loginForm.action, getStep.finalUrl);

  const form = new URLSearchParams({
    ...loginForm.fields,
    username: creds.username,
    password: creds.password,
    _eventId: loginForm.fields._eventId || 'submit',
  });

  const postStep = await casFollow(loginPostUrl, state, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: `https://${CAS_HOST}`,
      Referer: getStep.finalUrl,
    },
    body: form.toString(),
  });

  if (postStep.ticketLocation) {
    const back = new URL(postStep.ticketLocation, postStep.finalUrl);
    const directTicket = back.searchParams.get('ticket');
    if (directTicket) {
      const loginHeaders = { 'Content-Type': 'application/json' };
      if (creds.apiKey) loginHeaders['x-api-key'] = creds.apiKey;
      const lr = await fetch(
        `${API}auth/authSSO/login-sso?ticket=${encodeURIComponent(directTicket)}&service_url=${encodeURIComponent(SERVICE_URL)}`,
        {
          method: 'POST',
          headers: loginHeaders,
          body: '{}',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }
      );
      const lj = await lr.json();
      const data = typeof lj.data === 'string' ? JSON.parse(lj.data) : lj.data;
      const token = extractTokenString(data);
      const userId = data?.user?.user_id || data?.user?.usid || data?.userId || data?.usid;
      if (lj.success && token) {
        await store.put('cdsToken', token);
        if (userId) await store.put('cdsUserId', String(userId));
        await store.delete('loginState');
        await store.delete('loginCooldown');
        await store.delete('lastErrorAlert');
        await tg(creds, '✅ Đăng nhập CDS lại thành công (không cần OTP), Vercel tiếp tục theo dõi task.');
        logInfo('cas login completed without otp', { hasUserId: Boolean(userId) });
        return { ok: true, userId: userId ? String(userId) : '' };
      }
    }
  }

  const otpHtml = await postStep.response.text();

  if (!/validate_pass_otp/i.test(otpHtml)) {
    const casErr = extractCasError(otpHtml);
    const status = postStep.response.status;
    await store.put('loginCooldown', JSON.stringify({ at: nowMs, reason: 'no_otp_form' }), {
      expirationTtl: 6 * 3600,
    });
    logError('cas no otp form', {
      status,
      finalUrl: postStep.finalUrl,
      casError: casErr || null,
      hasCaptcha: /captcha|recaptcha|turnstile/i.test(otpHtml),
    });
    const detail = casErr
      ? `CAS báo (HTTP ${status}): ${casErr}`
      : `HTTP ${status}, độ dài ${otpHtml.length}`;
    throw new Error(`CAS chưa hiện form OTP — ${detail}`);
  }

  const otpForm = extractForm(otpHtml, 'validate_pass_otp');
  state.stage = 'awaitingOtp';
  state.casUrl = postStep.finalUrl;
  state.actionUrl = resolveActionUrl(otpForm.action, postStep.finalUrl);
  state.hidden = {
    lt: otpForm.fields.lt ?? '',
    execution: otpForm.fields.execution ?? '',
    _eventId: otpForm.fields._eventId || 'submit',
  };
  state.createdAt = nowMs;

  await store.put('loginState', JSON.stringify(state), { expirationTtl: 900 });
  await store.put('loginCooldown', JSON.stringify({ at: nowMs, reason: 'otp_sent' }), {
    expirationTtl: 6 * 3600,
  });

  await tg(
    creds,
    '🔑 Phiên CDS hết hạn. Trả lời OTP theo mẫu:\nOTP 123456\n(Hoặc nhắn /login nếu OTP hết hạn)'
  );
  logInfo('cas otp requested');
  return { ok: true, stage: 'awaitingOtp' };
}

export async function completeLogin(env, store, cfg = {}, otp) {
  const creds = resolveCreds(env, cfg);
  const state = await readJsonStore(store, 'loginState', null);
  if (!state || state.stage !== 'awaitingOtp') {
    throw new Error('Chưa có phiên chờ OTP — nhắn /login để bắt đầu');
  }

  const form = new URLSearchParams({
    ...(state.hidden || {}),
    validate_pass_otp: otp,
    _eventId: state.hidden?._eventId || 'submit',
  });

  const postUrl = state.actionUrl || state.casUrl;
  const step = await casFollow(postUrl, state, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: `https://${CAS_HOST}`,
      Referer: state.casUrl,
    },
    body: form.toString(),
  });

  const loc = step.ticketLocation;
  if (!loc) {
    const html = await step.response.text();
    if (/validate_pass_otp/i.test(html)) {
      const retryForm = extractForm(html, 'validate_pass_otp');
      const updatedState = {
        ...state,
        casUrl: step.finalUrl,
        actionUrl: resolveActionUrl(retryForm.action, step.finalUrl),
        hidden: {
          lt: retryForm.fields.lt ?? '',
          execution: retryForm.fields.execution ?? '',
          _eventId: retryForm.fields._eventId || 'submit',
        },
        createdAt: Date.now(),
      };
      await store.put('loginState', JSON.stringify(updatedState), { expirationTtl: 900 });
      throw new Error('OTP không đúng hoặc đã hết hạn — bạn có thể nhắn lại OTP mới');
    }
    throw new Error('CAS chưa chuyển về CDS sau khi gửi OTP');
  }

  const back = new URL(loc, state.casUrl);
  const ticket = back.searchParams.get('ticket');
  if (!ticket) {
    throw new Error('CAS không trả ticket');
  }

  const loginHeaders = { 'Content-Type': 'application/json' };
  if (creds.apiKey) {
    loginHeaders['x-api-key'] = creds.apiKey;
  }
  const lr = await fetch(
    `${API}auth/authSSO/login-sso?ticket=${encodeURIComponent(ticket)}&service_url=${encodeURIComponent(SERVICE_URL)}`,
    {
      method: 'POST',
      headers: loginHeaders,
      body: '{}',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }
  );
  const lj = await lr.json();
  const data = typeof lj.data === 'string' ? JSON.parse(lj.data) : lj.data;
  const token = extractTokenString(data);
  const userId = data?.user?.user_id || data?.user?.usid || data?.userId || data?.usid;

  if (!lj.success || !token) {
    throw new Error(lj.message || 'CDS không trả token sau login-sso');
  }

  await store.put('cdsToken', token);
  if (userId) {
    await store.put('cdsUserId', String(userId));
  }
  await store.delete('loginState');
  await store.delete('loginCooldown');
  await store.delete('lastErrorAlert');

  await tg(creds, '✅ Đăng nhập CDS lại thành công, Vercel tiếp tục theo dõi task.');
  logInfo('cas login completed', { hasUserId: Boolean(userId) });
  return { ok: true, userId: userId ? String(userId) : '' };
}

export function getLatestRunningStartMs(logs) {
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

function pruneAlerts(alerts, nowMs) {
  const out = {};
  for (const [k, v] of Object.entries(alerts || {})) {
    const ts = Number(v);
    if (Number.isFinite(ts) && nowMs - ts < ALERT_TTL_MS) {
      out[k] = ts;
    }
  }
  return out;
}

async function buildApiContext(env, store, cfgOverride) {
  const cfg = cfgOverride || (await readJsonStore(store, 'config', {}));
  const creds = resolveCreds(env, cfg);
  const [storedToken, storedUid] = await Promise.all([
    store.get('cdsToken'),
    store.get('cdsUserId'),
  ]);
  const token = storedToken || env.CDS_TOKEN || '';
  const uid = Number(storedUid || creds.userId) || 0;
  return { cfg, creds, token, uid };
}

async function loadTasks(ctx, nowMs = Date.now(), targetPctOverride = null) {
  if (!ctx.uid) {
    throw new Error('Thiếu CDS User ID — hãy đồng bộ từ addon hoặc đặt CDS_USER_ID');
  }
  const startDate = vnParts(nowMs - 180 * 24 * 3600 * 1000).dmy;
  const endDate = vnParts(nowMs).dmy;
  const d = await cdsApi(ctx, 'work/TaskReport/GetReportTaskByUserCurrentFunc', {
    searchText: '',
    arrUserIds: JSON.stringify([ctx.uid]),
    startDate,
    endDate,
  });
  const list = [
    ...(d?.doing_assignee_task || []),
    ...(d?.doing_assignee_task_start || []),
  ].filter((t) => Number(t.assignee_id) === ctx.uid);

  const defaultTargetPct =
    ctx.cfg.settings?.bscOptimize !== false
      ? BSC_OPTIMAL_CLOSE_PCT
      : Math.min(100, Math.max(1, Number(ctx.cfg.settings?.percent) || 99));
  const targetPct = targetPctOverride ?? defaultTargetPct;

  const enriched = [];
  for (const t of list) {
    const taskId = Number(t.task_id);
    const planned = Number(t.planned_duration_time) || 0;
    let used = Number(t.actual_execution_time) || 0;
    const state = stateOf(t);
    const running = state === 'run';

    if (running) {
      try {
        const logs = await cdsApi(ctx, `work/TaskLog/GetTaskLog?taskId=${taskId}`);
        const sinceMs = getLatestRunningStartMs(logs);
        if (sinceMs) {
          used += Math.max(0, (nowMs - sinceMs) / 36e5);
        }
      } catch {
        // Keep server value if log request fails.
      }
    }

    const pct = planned ? (used / planned) * 100 : 0;
    let eta = null;
    if (running && planned > 0 && pct < targetPct) {
      const remH = Math.max(0, (planned * targetPct) / 100 - used);
      eta = formatTimeVN(nowMs + remH * 36e5);
    }

    enriched.push({
      raw: t,
      id: taskId,
      code: t.code,
      name: t.task_name || '',
      state,
      running,
      used,
      planned,
      pct,
      priorityWeight: taskPriorityWeight(t),
      scheduleEnd: normalizeDateYMD(t.schedule_ed || t.schedule_end),
      eta,
    });
  }

  return enriched;
}

async function resolveBscTarget(store, ctx, tasks, nowMs = Date.now()) {
  const s = ctx.cfg.settings || {};
  const bscOptimize = s.bscOptimize !== false;
  if (!bscOptimize) {
    return {
      bscOptimize: false,
      targetPct: Math.min(100, Math.max(1, Number(s.percent) || 99)),
      optimization: null,
    };
  }

  const curMonth = normalizeMonthMMYYYY('', nowMs);
  let cachedStats = null;
  const cache = await readJsonStore(store, 'bscOptCache', null);
  if (cache && cache.month === curMonth && nowMs - Number(cache.at || 0) <= BSC_OPT_CACHE_TTL_S * 1000 && cache.stats) {
    cachedStats = cache.stats;
  } else {
    try {
      cachedStats = await loadMonthlyStats(ctx, curMonth, nowMs);
      await store.put(
        'bscOptCache',
        JSON.stringify({ month: curMonth, at: nowMs, stats: cachedStats }),
        { expirationTtl: BSC_OPT_CACHE_TTL_S }
      );
    } catch {
      cachedStats = cache?.stats || null;
    }
  }

  const optimization = computeBscOptimization(cachedStats, tasks);
  return {
    bscOptimize: true,
    targetPct: optimization.recommendedPct,
    optimization,
  };
}

export async function loadMonthlyStats(ctx, monthRaw = '', nowMs = Date.now()) {
  if (!ctx.uid) {
    throw new Error('Thiếu CDS User ID — hãy đồng bộ từ addon hoặc đặt CDS_USER_ID');
  }
  const month = normalizeMonthMMYYYY(monthRaw, nowMs);
  const encodedMonth = encodeURIComponent(month);

  const [detailRes, overdueRes, bscRes, statRes] = await Promise.allSettled([
    cdsApi(ctx, `report/dashboard/DashboardQLCV/getDetailByMonth?month=${encodedMonth}&assignee_id=${ctx.uid}`),
    cdsApi(ctx, `report/dashboard/DashboardQLCV/getCountWorkingOverDue?assignee_id=${ctx.uid}`),
    cdsApi(ctx, `revenue/DashboardBscUser/GetBscUserOfOneMonth?month=${encodedMonth}&assignee_id=${ctx.uid}`),
    cdsApi(ctx, `revenue/DashboardBscUser/GetStatisticalUserMonth?assignee_id=${ctx.uid}&month=${encodedMonth}`),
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

  const overdueCount =
    overdueRes.status === 'fulfilled' ? Number(overdueRes.value) || 0 : 0;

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
    bsc: {
      score: bscScore,
      pct: bscPct,
      details: bscDetails,
    },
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

export function formatBscTelegramMessage(stats, options = {}) {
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

async function hasExistingComment(ctx, taskId, comment) {
  try {
    const comments = await cdsApi(ctx, `work/TaskComment/GetTaskComment?taskId=${taskId}`);
    if (!Array.isArray(comments)) return false;
    const target = comment.trim().normalize('NFC');
    return comments.some((c) => String(c.comment || '').trim().normalize('NFC') === target);
  } catch {
    return false;
  }
}

async function completeTaskFlow(store, ctx, task, allTasks, nowMs = Date.now()) {
  const s = ctx.cfg.settings || {};
  const noteTemplate = s.taskNotes?.[String(task.id)] || s.content || '';
  const commentText = renderContent(noteTemplate, task.raw);
  if (!commentText) {
    throw new Error(`Task ${task.code} chưa có nội dung hoàn thành`);
  }

  const alreadyCommented = await hasExistingComment(ctx, task.id, commentText);
  if (!alreadyCommented) {
    const c = await cdsApi(ctx, 'work/TaskComment/AddTaskComment', {
      comment: commentText,
      task_id: task.id,
      file_attachment_ids: [],
    });
    if (String(c) !== '1') {
      throw new Error('CDS không xác nhận nội dung hoàn thành');
    }
  }

  if (task.state === 'pause') {
    const resumeRes = await cdsApi(ctx, 'work/Task/DoingTask', { task_id: task.id });
    if (String(resumeRes) !== '1') {
      throw new Error('CDS không xác nhận bật lại task trước khi hoàn thành');
    }
  }

  const r = await cdsApi(ctx, 'work/Task/DoneTask', { task_id: task.id });
  if (String(r) !== '1') {
    throw new Error('CDS không xác nhận hoàn thành task');
  }

  await store.put(`done:${task.id}`, String(nowMs), { expirationTtl: DONE_LOCK_TTL_S });
  await store.delete('bscOptCache');

  let queue = Array.isArray(s.queue) ? s.queue.map(Number) : [];
  let queueChanged = false;
  if (queue.includes(task.id)) {
    queue = queue.filter((id) => id !== task.id);
    queueChanged = true;
    const nextCfg = { ...ctx.cfg, settings: { ...s, queue } };
    ctx.cfg = nextCfg;
    await store.put('config', JSON.stringify(nextCfg));
  }

  let nextMsg = '';
  const bscOptimize = s.bscOptimize !== false;
  let next = null;
  let nextReason = '';

  if ((s.autoNext || bscOptimize) && queue.length) {
    for (const id of queue) {
      const y = allTasks.find((item) => item.id === id);
      if (y && y.id !== task.id && y.state !== 'run' && y.state !== 'done') {
        if (!(await store.get(`manualPause:${y.id}`))) {
          next = y;
          nextReason = 'queue';
          break;
        }
      }
    }
  }

  if (!next && bscOptimize) {
    const candidates = sortTasksForBsc(
      allTasks.filter((y) => y.id !== task.id && y.state !== 'run' && y.state !== 'done'),
      nowMs
    );
    for (const y of candidates) {
      if (!(await store.get(`manualPause:${y.id}`))) {
        next = y;
        nextReason = 'bsc';
        break;
      }
    }
  }

  if (next) {
    const x = await cdsApi(ctx, 'work/Task/DoingTask', { task_id: next.id });
    if (String(x) !== '1') {
      throw new Error('CDS không xác nhận chạy task tiếp theo ' + (typeof x === 'string' ? x : ''));
    }
    nextMsg =
      nextReason === 'queue'
        ? `\n▶ Tự chạy task tiếp theo: ${next.code} – ${next.name}`
        : `\n⚡ Tự chạy task tối ưu BSC: ${next.code} – ${next.name}`;
  }

  let bscLine = '';
  if (s.bscNotifyOnDone !== false) {
    try {
      const stats = await loadMonthlyStats(ctx, '', nowMs);
      const bscPart =
        stats.bsc.score !== null && stats.bsc.score !== undefined
          ? ` · BSC: ${stats.bsc.score.toFixed(4)} (${stats.bsc.pct.toFixed(1)}%)`
          : '';
      bscLine = `\n📊 Tháng ${stats.month}: ${stats.hours.actual.toFixed(2)}/${stats.hours.standard}h (${stats.hours.pctStandard.toFixed(1)}%)${bscPart}`;
    } catch {
      // Non-fatal: still report task completion even if stats endpoint fails.
    }
  }

  await tg(ctx.creds, `✅ Đã báo hoàn thành task\n${taskLine(task.raw, task.used, task.planned, nowMs)}${nextMsg}${bscLine}`);
  logInfo('task completed', { taskId: task.id, code: task.code, queueChanged });
  return { ok: true, nextMsg };
}

export async function check(env, store, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const ctx = await buildApiContext(env, store);
  const s = ctx.cfg.settings || {};

  const tasks = await loadTasks(ctx, nowMs);
  const bscPlan = await resolveBscTarget(store, ctx, tasks, nowMs);
  const targetPct = bscPlan.targetPct;
  const effectiveCloseOnEndDate = bscPlan.bscOptimize ? false : Boolean(s.closeOnEndDate);
  const effectiveSettings = { ...s, closeOnEndDate: effectiveCloseOnEndDate };

  if (bscPlan.bscOptimize) {
    for (const t of tasks) {
      const taskTargetPct = taskTargetPctForBsc(bscPlan, t.planned, 15);
      if (t.running && t.planned > 0 && t.pct < taskTargetPct) {
        const remH = Math.max(0, (t.planned * taskTargetPct) / 100 - t.used);
        t.eta = formatTimeVN(nowMs + remH * 36e5);
      } else {
        t.eta = null;
      }
    }
  }

  const prevAlerts = await readJsonStore(store, 'alerts', {});
  const alerts = pruneAlerts(prevAlerts, nowMs);
  let alertsDirty = Object.keys(alerts).length !== Object.keys(prevAlerts).length;

  const errors = [];

  // Detect newly assigned tasks without spamming on the very first run.
  const rawKnown = await store.get('knownTasks');
  if (rawKnown === null) {
    const seeded = tasks.map((t) => t.id).slice(-MAX_KNOWN_TASKS);
    await store.put('knownTasks', JSON.stringify(seeded));
  } else {
    let knownList = [];
    try {
      const parsed = JSON.parse(rawKnown);
      if (Array.isArray(parsed)) knownList = parsed.map(Number);
    } catch {
      knownList = [];
    }
    const knownSet = new Set(knownList);
    let knownDirty = false;
    for (const task of tasks) {
      if (!knownSet.has(task.id)) {
        knownSet.add(task.id);
        knownList.push(task.id);
        knownDirty = true;
        if (s.notifyNewTasks !== false && task.state !== 'done') {
          const endLabel = task.scheduleEnd || 'chưa rõ';
          await tg(
            ctx.creds,
            `📌 Có task mới được giao:\n${task.code} – ${task.name}\nHạn: ${endLabel} · Kế hoạch: ${task.planned} giờ`
          );
        }
      }
    }
    if (knownDirty) {
      await store.put('knownTasks', JSON.stringify(knownList.slice(-MAX_KNOWN_TASKS)));
    }
  }

  let hasRunning = tasks.some((t) => t.running);

  for (const task of tasks) {
    try {
      if (task.running && task.planned > 0) {
        for (const th of ALERT_THRESHOLDS) {
          const key = `${task.id}|${th}`;
          if (task.pct >= th && !alerts[key]) {
            alerts[key] = nowMs;
            alertsDirty = true;
            await tg(
              ctx.creds,
              `⚠ Task ${task.code} đã chạy ${task.pct.toFixed(1)}% giờ kế hoạch (mốc ${th}%)`
            );
          }
        }
      }

      const reachedEnd = endDateReached(task.raw, effectiveSettings, nowMs);
      const taskTargetPct = taskTargetPctForBsc(bscPlan, task.planned, 15);
      const safetyPausePct = Math.min(taskTargetPct, SAFETY_PAUSE_PCT);

      if (
        s.autoDone &&
        effectiveCloseOnEndDate &&
        task.running &&
        task.planned > 0 &&
        !reachedEnd &&
        task.pct >= safetyPausePct
      ) {
        const pLock = `pause:${task.id}`;
        if (!(await store.get(pLock))) {
          const pRes = await cdsApi(ctx, 'work/Task/DoingTask', { task_id: task.id });
          if (String(pRes) !== '1') {
            throw new Error(`Không tạm dừng bảo vệ được task ${task.code}`);
          }
          await store.put(pLock, String(nowMs), { expirationTtl: PAUSE_LOCK_TTL_S });
          task.state = 'pause';
          task.running = false;
          hasRunning = tasks.some((t) => t.running);
          await tg(
            ctx.creds,
            `⏸ Đã tạm dừng bảo vệ task chờ tới ngày kết thúc (${task.scheduleEnd || 'chưa rõ'} ${s.closeTime || '17:00'})\n${taskLine(task.raw, task.used, task.planned, nowMs)}`
          );
          continue;
        }
      }

      const eligibleState =
        task.running || (effectiveCloseOnEndDate && task.state === 'pause' && reachedEnd);
      const noteTemplate = s.taskNotes?.[String(task.id)] || s.content || '';
      if (
        s.autoDone &&
        noteTemplate.trim() &&
        eligibleState &&
        task.planned > 0 &&
        task.pct >= taskTargetPct &&
        reachedEnd
      ) {
        if (await store.get(`done:${task.id}`)) continue;
        const doneRes = await completeTaskFlow(store, ctx, task, tasks, nowMs);
        task.state = 'done';
        task.running = false;
        hasRunning = Boolean(doneRes?.nextMsg) || tasks.some((t) => t.running);
      }
    } catch (e) {
      const msg = `${task.code}: ${e instanceof Error ? e.message : String(e)}`;
      errors.push(msg);
      logError('task check error', { taskId: task.id, error: msg });
    }
  }

  // If no task is currently running, auto-start queued task, BSC-optimal task, or newly assigned task.
  if (!hasRunning) {
    try {
      const curSettings = ctx.cfg.settings || {};
      const queue = Array.isArray(curSettings.queue) ? curSettings.queue.map(Number) : [];
      const isManualPaused = async (id) => Boolean(await store.get(`manualPause:${id}`));
      let candidate = null;
      let reason = '';

      if ((curSettings.autoNext || bscPlan.bscOptimize) && queue.length) {
        for (const id of queue) {
          const y = tasks.find((item) => item.id === id);
          if (y && y.state !== 'run' && y.state !== 'done' && !(await isManualPaused(y.id))) {
            candidate = y;
            reason = 'queue';
            break;
          }
        }
      }

      if (!candidate && bscPlan.bscOptimize) {
        const bscCandidates = sortTasksForBsc(
          tasks.filter((y) => y.state === 'new' || y.state === 'pause'),
          nowMs
        );
        for (const y of bscCandidates) {
          if (!(await isManualPaused(y.id))) {
            candidate = y;
            reason = 'bsc';
            break;
          }
        }
      }

      if (!candidate && curSettings.autoStartNew) {
        const newTasks = tasks
          .filter((y) => y.state === 'new')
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
        const x = await cdsApi(ctx, 'work/Task/DoingTask', { task_id: candidate.id });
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
        await tg(ctx.creds, msg);
        logInfo('idle auto-start', { taskId: candidate.id, code: candidate.code, reason });
      }
    } catch (e) {
      const msg = `auto-start: ${e instanceof Error ? e.message : String(e)}`;
      errors.push(msg);
      logError('idle auto-start error', { error: msg });
    }
  }

  if (alertsDirty) {
    await store.put('alerts', JSON.stringify(alerts));
  }

  let maxRunningPct = 0;
  for (const t of tasks) {
    if (t.running && t.planned > 0 && t.pct > maxRunningPct) {
      maxRunningPct = t.pct;
    }
  }
  maxRunningPct = Math.round(maxRunningPct * 10) / 10;

  await store.put(
    'lastCheck',
    JSON.stringify({
      at: nowMs,
      count: tasks.length,
      maxRunningPct,
      targetPct,
      bscOptimize: bscPlan.bscOptimize,
      errors: errors.slice(0, 5),
    })
  );

  if (errors.length) {
    await tgErrorWithCooldown(store, ctx.creds, `❌ CDS Vercel lỗi:\n${errors.join('\n')}`);
  }

  return {
    count: tasks.length,
    maxRunningPct,
    targetPct,
    bscOptimize: bscPlan.bscOptimize,
    errors,
    checkedAt: nowMs,
  };
}

export async function maybeSendScheduledBscReport(env, store, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const cfg = await readJsonStore(store, 'config', {});
  const s = cfg.settings || {};
  if (s.bscNotifyDaily === false) {
    return { sent: false, reason: 'disabled' };
  }

  const vn = vnParts(nowMs);
  if (vn.hours >= BSC_DAILY_END_HOUR) {
    return { sent: false, reason: 'after_hours' };
  }
  const notifyTime = s.bscNotifyTime || DEFAULT_BSC_NOTIFY_TIME;
  if (!closeTimeReached(notifyTime, nowMs)) {
    return { sent: false, reason: 'before_time' };
  }

  const lastDate = await store.get('bscReportDate');
  if (lastDate === vn.ymd) {
    return { sent: false, reason: 'already_sent' };
  }

  const ctx = await buildApiContext(env, store, cfg);
  if (!ctx.token || !ctx.uid || !ctx.creds.telegramToken || !ctx.creds.telegramChatId) {
    return { sent: false, reason: 'missing_config' };
  }

  const stats = await loadMonthlyStats(ctx, '', nowMs);
  const text = formatBscTelegramMessage(stats, {
    title: `📊 Tổng kết ngày ${vn.dmy} (Tháng ${stats.month})`,
  });
  const ok = await tg(ctx.creds, text);
  if (!ok) {
    return { sent: false, reason: 'telegram_failed' };
  }
  await store.put('bscReportDate', vn.ymd, { expirationTtl: 7 * 24 * 3600 });
  logInfo('daily bsc report sent', { date: vn.ymd, month: stats.month });
  return { sent: true, date: vn.ymd, month: stats.month };
}

export async function runScheduledCheck(env, store, options = {}) {
  const nowMs = options.nowMs || Date.now();
  if (options.respectInterval) {
    const cfg = await readJsonStore(store, 'config', {});
    const s = cfg.settings || {};
    const scanIntervalMinutes = normalizeScanInterval(s.scanIntervalMinutes);
    const adaptiveScan = s.bscOptimize !== false ? true : s.adaptiveScan !== false;
    const lastCheck = await readJsonStore(store, 'lastCheck', null);
    const effectiveIntervalMin =
      adaptiveScan && Number(lastCheck?.maxRunningPct) >= ADAPTIVE_BOOST_PCT
        ? 15
        : scanIntervalMinutes;
    if (
      lastCheck?.at &&
      effectiveIntervalMin > 15 &&
      nowMs - Number(lastCheck.at) < (effectiveIntervalMin - 2) * 60 * 1000
    ) {
      let bscReport = null;
      try {
        bscReport = await maybeSendScheduledBscReport(env, store, { nowMs });
      } catch (bscErr) {
        logError('daily bsc report failed', { error: bscErr instanceof Error ? bscErr.message : String(bscErr) });
      }
      return {
        ok: true,
        skipped: true,
        reason: 'interval_not_due',
        effectiveIntervalMin,
        bscReport,
      };
    }
  }

  try {
    const res = await check(env, store, { ...options, nowMs });
    let bscReport = null;
    try {
      bscReport = await maybeSendScheduledBscReport(env, store, { nowMs });
    } catch (bscErr) {
      logError('daily bsc report failed', { error: bscErr instanceof Error ? bscErr.message : String(bscErr) });
    }
    return { ok: true, ...res, bscReport };
  } catch (e) {
    const errMsg = e instanceof Error ? e.message : String(e);
    const cfg = await readJsonStore(store, 'config', {});
    const creds = resolveCreds(env, cfg);
    logError('scheduled check failed', { error: errMsg });

    if (/hết hạn|Chưa có CDS_TOKEN/.test(errMsg)) {
      try {
        const res = await startLogin(env, store, cfg, { force: false, nowMs });
        if (res?.skipped) {
          logInfo('startLogin skipped', { reason: res.reason });
        }
        return { ok: false, error: errMsg, login: res };
      } catch (loginErr) {
        const msg = loginErr instanceof Error ? loginErr.message : String(loginErr);
        await tgErrorWithCooldown(store, creds, '❌ Không mở được đăng nhập CDS: ' + msg);
        return { ok: false, error: msg };
      }
    }

    await tgErrorWithCooldown(store, creds, '❌ CDS Vercel: ' + errMsg);
    return { ok: false, error: errMsg };
  }
}

function findTaskByQuery(tasks, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return null;
  return (
    tasks.find((t) => String(t.id) === q) ||
    tasks.find((t) => String(t.code || '').toLowerCase() === q) ||
    tasks.find((t) => String(t.code || '').toLowerCase().includes(q)) ||
    null
  );
}

async function handleTelegramCommand(env, store, cfg, text) {
  const ctx = await buildApiContext(env, store, cfg);
  const trimmed = String(text || '').trim();

  const otpMatch = /^OTP\s+(\d{4,8})$/i.exec(trimmed);
  if (otpMatch) {
    try {
      await completeLogin(env, store, cfg, otpMatch[1]);
    } catch (e) {
      await tg(ctx.creds, '❌ Đăng nhập CDS lỗi: ' + (e instanceof Error ? e.message : String(e)));
    }
    return;
  }

  if (/^\/login\b/i.test(trimmed)) {
    try {
      await startLogin(env, store, cfg, { force: true });
    } catch (e) {
      await tg(ctx.creds, '❌ Không mở được đăng nhập CDS: ' + (e instanceof Error ? e.message : String(e)));
    }
    return;
  }

  if (/^\/help\b/i.test(trimmed)) {
    await tg(
      ctx.creds,
      [
        'Lệnh CDS Task Vercel:',
        '/status — Xem task đang làm, % và ETA',
        '/bsc [MM/YYYY] — Xem giờ làm tháng và điểm BSC',
        '/start <mã> — Chạy task',
        '/pause <mã> — Tạm dừng task',
        '/done <mã> — Ghi nội dung và báo hoàn thành',
        '/login — Chủ động xin OTP đăng nhập lại',
        'OTP 123456 — Gửi mã OTP sau khi server yêu cầu',
      ].join('\n')
    );
    return;
  }

  const bscMatch = /^\/bsc(?:\s+([0-9/-]+))?\b/i.exec(trimmed);
  if (bscMatch) {
    try {
      const stats = await loadMonthlyStats(ctx, bscMatch[1] || '');
      await tg(ctx.creds, formatBscTelegramMessage(stats));
    } catch (e) {
      await tg(ctx.creds, '❌ Lỗi /bsc: ' + (e instanceof Error ? e.message : String(e)));
    }
    return;
  }

  if (/^\/status\b/i.test(trimmed)) {
    try {
      const tasks = await loadTasks(ctx);
      if (!tasks.length) {
        await tg(ctx.creds, 'ℹ Không có task nào đang thực hiện.');
        return;
      }
      const q = Array.isArray(ctx.cfg.settings?.queue) ? ctx.cfg.settings.queue.map(Number) : [];
      const lines = tasks.map((t) => {
        const icon = t.state === 'run' ? '▶' : t.state === 'done' ? '✅' : t.state === 'new' ? '🆕' : '⏸';
        const qIdx = q.indexOf(t.id);
        const qTag = qIdx >= 0 ? ` [#${qIdx + 1}]` : '';
        const etaPart = t.eta ? ` · ETA ${t.eta}` : '';
        return `${icon} ${t.code}${qTag} — ${t.pct.toFixed(1)}% (${t.used.toFixed(2)}/${t.planned}h)${etaPart}`;
      });
      await tg(ctx.creds, `📋 Trạng thái CDS (${nowVN()}):\n${lines.join('\n')}`);
    } catch (e) {
      await tg(ctx.creds, '❌ Lỗi /status: ' + (e instanceof Error ? e.message : String(e)));
    }
    return;
  }

  const startMatch = /^\/start\s+(.+)$/i.exec(trimmed);
  if (startMatch) {
    try {
      const tasks = await loadTasks(ctx);
      const t = findTaskByQuery(tasks, startMatch[1]);
      if (!t) {
        await tg(ctx.creds, `❌ Không tìm thấy task "${startMatch[1]}"`);
        return;
      }
      if (t.state === 'run') {
        await tg(ctx.creds, `ℹ Task ${t.code} đang chạy rồi.`);
        return;
      }
      if (t.state === 'done') {
        await tg(ctx.creds, `ℹ Task ${t.code} đã hoàn thành.`);
        return;
      }
      const res = await cdsApi(ctx, 'work/Task/DoingTask', { task_id: t.id });
      if (String(res) !== '1') throw new Error('CDS không xác nhận chạy task');
      await store.delete(`manualPause:${t.id}`);
      await tg(ctx.creds, `▶ Đã chạy task\n${taskLine(t.raw, t.used, t.planned)}`);
    } catch (e) {
      await tg(ctx.creds, '❌ Lỗi /start: ' + (e instanceof Error ? e.message : String(e)));
    }
    return;
  }

  const pauseMatch = /^\/pause\s+(.+)$/i.exec(trimmed);
  if (pauseMatch) {
    try {
      const tasks = await loadTasks(ctx);
      const t = findTaskByQuery(tasks, pauseMatch[1]);
      if (!t) {
        await tg(ctx.creds, `❌ Không tìm thấy task "${pauseMatch[1]}"`);
        return;
      }
      if (t.state !== 'run') {
        await tg(ctx.creds, `ℹ Task ${t.code} hiện không ở trạng thái đang chạy.`);
        return;
      }
      const res = await cdsApi(ctx, 'work/Task/DoingTask', { task_id: t.id });
      if (String(res) !== '1') throw new Error('CDS không xác nhận tạm dừng task');
      await store.put(`manualPause:${t.id}`, String(Date.now()), { expirationTtl: MANUAL_PAUSE_TTL_S });
      await tg(ctx.creds, `⏸ Đã dừng task\n${taskLine(t.raw, t.used, t.planned)}`);
    } catch (e) {
      await tg(ctx.creds, '❌ Lỗi /pause: ' + (e instanceof Error ? e.message : String(e)));
    }
    return;
  }

  const doneMatch = /^\/done\s+(.+)$/i.exec(trimmed);
  if (doneMatch) {
    try {
      const tasks = await loadTasks(ctx);
      const t = findTaskByQuery(tasks, doneMatch[1]);
      if (!t) {
        await tg(ctx.creds, `❌ Không tìm thấy task "${doneMatch[1]}"`);
        return;
      }
      if (t.state === 'done') {
        await tg(ctx.creds, `ℹ Task ${t.code} đã hoàn thành rồi.`);
        return;
      }
      await completeTaskFlow(store, ctx, t, tasks);
    } catch (e) {
      await tg(ctx.creds, '❌ Lỗi /done: ' + (e instanceof Error ? e.message : String(e)));
    }
  }
}

async function authorizeAdmin(req, env) {
  if (!env.SYNC_KEY) {
    return json({ ok: false, error: 'Vercel chưa cấu hình biến môi trường SYNC_KEY' }, 500, req);
  }
  const auth = req.headers.get('Authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  if (!match) {
    return json({ ok: false, error: 'Thiếu Bearer SYNC_KEY' }, 401, req);
  }
  const valid = await verifySecret(match[1], env.SYNC_KEY);
  if (!valid) {
    return json({ ok: false, error: 'Sai sync key' }, 401, req);
  }
  return null;
}

function mergeConfig(oldCfg, incoming) {
  const prevCreds = oldCfg?.credentials || {};
  const nextCreds = incoming?.credentials || {};
  const mergedCreds = { ...prevCreds };

  for (const field of ['username', 'password', 'userId', 'apiKey', 'telegramToken', 'telegramChatId']) {
    const val = nextCreds[field];
    if (typeof val === 'string') {
      if (field === 'password') {
        if (val.length > 0) mergedCreds[field] = val;
      } else if (val.trim().length > 0) {
        mergedCreds[field] = val.trim();
      }
    } else if (typeof val === 'number') {
      mergedCreds[field] = String(val);
    }
  }

  return {
    settings: { ...(oldCfg?.settings || {}), ...(incoming?.settings || {}) },
    credentials: mergedCreds,
    webhookSecret:
      typeof incoming?.webhookSecret === 'string' && incoming.webhookSecret.trim().length > 0
        ? incoming.webhookSecret.trim()
        : oldCfg?.webhookSecret || '',
    updatedAt: Date.now(),
  };
}

function normalizePath(pathname) {
  const p = String(pathname || '/').replace(/\/+$/, '') || '/';
  if (p.startsWith('/api/')) return p.slice(4);
  return p;
}

export async function handleHttpRequest(req, env, store) {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }

  try {
    const u = new URL(req.url);
    const route = normalizePath(u.pathname);

    if (route === '/health' && req.method === 'GET') {
      return json({ ok: true, service: SERVICE_NAME, version: SERVER_VERSION }, 200, req);
    }

    if (route === '/admin/status' && req.method === 'GET') {
      const deny = await authorizeAdmin(req, env);
      if (deny) return deny;
      const cfg = await readJsonStore(store, 'config', {});
      const creds = resolveCreds(env, cfg);
      const [token, storedUid, loginState, lastCheck] = await Promise.all([
        store.get('cdsToken'),
        store.get('cdsUserId'),
        readJsonStore(store, 'loginState', null),
        readJsonStore(store, 'lastCheck', null),
      ]);
      const queue = Array.isArray(cfg.settings?.queue) ? cfg.settings.queue : [];
      return json(
        {
          ok: true,
          service: SERVICE_NAME,
          version: SERVER_VERSION,
          hasToken: Boolean(token || env.CDS_TOKEN),
          hasUserId: Boolean(storedUid || creds.userId),
          hasCredentials: Boolean(creds.username && creds.password),
          hasTelegram: Boolean(creds.telegramToken && creds.telegramChatId),
          hasWebhookSecret: Boolean(creds.webhookSecret),
          blobConfigured: Boolean(store.isPersistent?.()),
          scheduleCadence: SCHEDULE_CADENCE,
          scanIntervalMinutes: normalizeScanInterval(cfg.settings?.scanIntervalMinutes),
          adaptiveScan: cfg.settings?.adaptiveScan !== false,
          bscNotifyDaily: cfg.settings?.bscNotifyDaily !== false,
          bscNotifyTime: cfg.settings?.bscNotifyTime || DEFAULT_BSC_NOTIFY_TIME,
          bscNotifyOnDone: cfg.settings?.bscNotifyOnDone !== false,
          bscOptimize: cfg.settings?.bscOptimize !== false,
          effectiveTargetPct:
            lastCheck?.targetPct ??
            (cfg.settings?.bscOptimize !== false
              ? BSC_OPTIMAL_CLOSE_PCT
              : Number(cfg.settings?.percent) || 99),
          maxRunningPct: lastCheck?.maxRunningPct ?? 0,
          loginStage: loginState?.stage || 'idle',
          autoDone: Boolean(cfg.settings?.autoDone),
          closeOnEndDate: Boolean(cfg.settings?.closeOnEndDate),
          queueCount: queue.length,
          lastCheck,
          configUpdatedAt: cfg.updatedAt || null,
        },
        200,
        req
      );
    }

    if (route === '/admin/config' && req.method === 'POST') {
      const deny = await authorizeAdmin(req, env);
      if (deny) return deny;
      const body = await req.json();
      const oldCfg = await readJsonStore(store, 'config', {});
      const merged = mergeConfig(oldCfg, body);
      await store.put('config', JSON.stringify(merged));

      let sessionSaved = false;
      if (body?.session?.token) {
        await store.put('cdsToken', String(body.session.token));
        if (body.session.userId) {
          await store.put('cdsUserId', String(body.session.userId));
        }
        await store.delete('loginState');
        await store.delete('loginCooldown');
        sessionSaved = true;
      }
      logInfo('admin config updated', { sessionSaved });
      return json({ ok: true, saved: true, sessionSaved }, 200, req);
    }

    if (route === '/admin/session' && req.method === 'POST') {
      const deny = await authorizeAdmin(req, env);
      if (deny) return deny;
      const body = await req.json();
      if (!body?.token) {
        return json({ ok: false, error: 'Thiếu token' }, 400, req);
      }
      await store.put('cdsToken', String(body.token));
      if (body.userId) {
        await store.put('cdsUserId', String(body.userId));
      }
      await store.delete('loginState');
      await store.delete('loginCooldown');
      await store.delete('lastErrorAlert');
      logInfo('admin session synced', { hasUserId: Boolean(body.userId) });
      return json({ ok: true, saved: true }, 200, req);
    }

    if (route === '/admin/check' && req.method === 'POST') {
      const deny = await authorizeAdmin(req, env);
      if (deny) return deny;
      const res = await runScheduledCheck(env, store);
      return json(res, res.ok ? 200 : 500, req);
    }

    if (route === '/admin/bsc' && req.method === 'GET') {
      const deny = await authorizeAdmin(req, env);
      if (deny) return deny;
      const ctx = await buildApiContext(env, store);
      const monthParam = u.searchParams.get('month') || '';
      const stats = await loadMonthlyStats(ctx, monthParam);
      return json({ ok: true, ...stats }, 200, req);
    }

    if (route === '/admin/bsc-notify' && req.method === 'POST') {
      const deny = await authorizeAdmin(req, env);
      if (deny) return deny;
      let body = {};
      try {
        body = (await req.json()) || {};
      } catch {
        body = {};
      }
      const ctx = await buildApiContext(env, store);
      if (!ctx.creds.telegramToken || !ctx.creds.telegramChatId) {
        return json({ ok: false, error: 'Chưa cấu hình Telegram Bot token / Chat ID trên Vercel' }, 400, req);
      }
      const stats = await loadMonthlyStats(ctx, body.month || '');
      const ok = await tg(ctx.creds, formatBscTelegramMessage(stats));
      if (!ok) {
        return json({ ok: false, error: 'Gửi Telegram thất bại — kiểm tra Bot token và Chat ID' }, 502, req);
      }
      return json({ ok: true, sent: true, stats }, 200, req);
    }

    if (route === '/telegram' && req.method === 'POST') {
      const cfg = await readJsonStore(store, 'config', {});
      const creds = resolveCreds(env, cfg);

      if (creds.webhookSecret) {
        const headerSecret = req.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
        const okSecret = await verifySecret(headerSecret, creds.webhookSecret);
        if (!okSecret) {
          return json({ ok: false, error: 'Unauthorized webhook' }, 401, req);
        }
      }

      const body = await req.json();
      const msg = body?.message || {};
      if (!creds.telegramChatId || String(msg.chat?.id) !== String(creds.telegramChatId)) {
        return json({ ok: true, ignored: true }, 200, req);
      }

      await handleTelegramCommand(env, store, cfg, msg.text || '');
      return json({ ok: true }, 200, req);
    }

    return json({ ok: false, error: 'Not found' }, 404, req);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    logError('unhandled fetch error', { error });
    return json({ ok: false, error: 'Internal error' }, 500, req);
  }
}
