import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeDateYMD,
  normalizeScanInterval,
  normalizeMonthMMYYYY,
  parseVN,
  stateOf,
  taskPriorityWeight,
  computeBscOptimization,
  taskTargetPctForBsc,
  sortTasksForBsc,
  BSC_THEORETICAL_MAX,
  endDateReached,
  extractForm,
  extractTokenString,
  verifySecret,
  getLatestRunningStartMs,
  loadMonthlyStats,
  formatBscTelegramMessage,
  maybeSendScheduledBscReport,
  check,
  startLogin,
  completeLogin,
  runScheduledCheck,
  handleHttpRequest,
} from '../vercel-server/lib/core.js';
import {
  createStateStore,
  createMemoryStateStore,
  resetWarmCache,
} from '../vercel-server/lib/state.js';

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function htmlResp(html, status = 200, headers = {}) {
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
  });
}

describe('Date, state, and log helpers', () => {
  it('normalizeDateYMD supports DD/MM/YYYY, YYYY-MM-DD, and ISO datetime', () => {
    assert.equal(normalizeDateYMD('30/12/2026'), '2026-12-30');
    assert.equal(normalizeDateYMD('8/1/2026'), '2026-01-08');
    assert.equal(normalizeDateYMD('2026-12-31T00:00:00'), '2026-12-31');
    assert.equal(normalizeDateYMD('2026-12-30'), '2026-12-30');
    assert.equal(normalizeDateYMD(''), '');
  });

  it('endDateReached handles closeOnEndDate false and DD/MM/YYYY boundaries', () => {
    assert.equal(
      endDateReached(
        { schedule_end: '30/12/2026' },
        { closeOnEndDate: false, closeTime: '17:00' },
        Date.parse('2026-12-29T08:00:00+07:00')
      ),
      true
    );

    const taskLate = { schedule_end: '30/12/2026' };
    const cfg = { closeOnEndDate: true, closeTime: '17:00' };
    assert.equal(endDateReached(taskLate, cfg, Date.parse('2026-12-29T18:00:00+07:00')), false);
    assert.equal(endDateReached(taskLate, cfg, Date.parse('2026-12-30T16:59:00+07:00')), false);
    assert.equal(endDateReached(taskLate, cfg, Date.parse('2026-12-30T17:00:00+07:00')), true);
    assert.equal(endDateReached(taskLate, cfg, Date.parse('2026-12-31T09:00:00+07:00')), true);

    const taskEarly = { schedule_end: '08/12/2026' };
    assert.equal(endDateReached(taskEarly, cfg, Date.parse('2026-12-01T18:00:00+07:00')), false);
  });

  it('stateOf maps all 5 CDS task statuses accurately', () => {
    assert.equal(stateOf({ status_id: 0, running_flag: 0 }), 'new');
    assert.equal(stateOf({ status_id: 2, running_flag: 1 }), 'run');
    assert.equal(stateOf({ status_id: 2, running_flag: 2 }), 'pause');
    assert.equal(stateOf({ status_id: 10, running_flag: 1 }), 'done');
    assert.equal(stateOf({ status_id: 3, running_flag: 1 }), 'done');
  });

  it('parseVN and getLatestRunningStartMs handle NFD Unicode and type 4 logs', () => {
    const startMs = parseVN('28/12/2026 08:22');
    assert.equal(startMs, Date.parse('2026-12-28T08:22:00+07:00'));

    const nfdStart = 'đã bắt đầu công việc'.normalize('NFD');
    const logsRunning = [
      { type: 7, des1: 'đã tạo công việc'.normalize('NFD'), create_day: '29/12/2026 09:00' },
      { type: 4, des1: nfdStart, create_day: '28/12/2026 08:22' },
    ];
    assert.equal(getLatestRunningStartMs(logsRunning), startMs);

    const logsPaused = [
      { type: 4, des1: 'đã tạm dừng công việc'.normalize('NFD'), create_day: '29/12/2026 07:55' },
      { type: 4, des1: nfdStart, create_day: '28/12/2026 08:22' },
    ];
    assert.equal(getLatestRunningStartMs(logsPaused), null);
  });
});

describe('Security & CAS form parsing', () => {
  it('extractForm isolates target form and preserves execution/lt/_eventId', () => {
    const longExec = 'exec-' + 'A'.repeat(240);
    const html = `
      <html><body>
        <form action="/cas/cancel" method="post">
          <input type="hidden" name="_eventId" value="cancel">
        </form>
        <form action="/cas/login?service=https%3A%2F%2Fcds.hcmict.io" method="post">
          <input type="text" name="validate_pass_otp" value="">
          <input type="hidden" name="lt" value="">
          <input type="hidden" name="execution" value="${longExec}">
          <input type="hidden" name="_eventId" value="submit">
        </form>
      </body></html>
    `;
    const form = extractForm(html, 'validate_pass_otp');
    assert.equal(form.found, true);
    assert.equal(form.action, '/cas/login?service=https%3A%2F%2Fcds.hcmict.io');
    assert.equal(form.fields.lt, '');
    assert.equal(form.fields.execution, longExec);
    assert.equal(form.fields._eventId, 'submit');

    const commentedHtml = `
      <form id="fm1" action="/cas/login" method="post">
        <input type="text" name="username" value="">
        <input type="password" name="password" value="">
        <input type="hidden" name="lt" value="LT-123">
        <input type="hidden" name="execution" value="EX-123">
        <input type="hidden" name="_eventId" value="submit">
        <!-- <input class="btn-reset" name="reset" value="CLEAR" type="reset" /> -->
        <!-- <input name="rememberMe" value="true" type="checkbox" checked /> -->
      </form>
    `;
    const cleanForm = extractForm(commentedHtml, 'username');
    assert.equal('reset' in cleanForm.fields, false);
    assert.equal('rememberMe' in cleanForm.fields, false);
    assert.equal(cleanForm.fields.lt, 'LT-123');
    assert.equal(cleanForm.fields.execution, 'EX-123');
  });

  it('extractTokenString extracts nested access_token and rejects object placeholders', () => {
    assert.equal(extractTokenString({ token: { access_token: 'jwt-1' } }), 'jwt-1');
    assert.equal(extractTokenString({ token: 'jwt-2' }), 'jwt-2');
    assert.equal(extractTokenString({ access_token: 'jwt-3' }), 'jwt-3');
    assert.equal(extractTokenString({ token: {} }), '');
    assert.equal(extractTokenString({ token: '[object Object]' }), '');
  });

  it('verifySecret rejects empty, undefined, and mismatched keys', async () => {
    assert.equal(await verifySecret('undefined', undefined), false);
    assert.equal(await verifySecret('', ''), false);
    assert.equal(await verifySecret('abc', ''), false);
    assert.equal(await verifySecret('wrong-key', 'real-secret'), false);
    assert.equal(await verifySecret('real-secret', 'real-secret'), true);
  });
});

describe('State store (Blob optimization, TTL, and 412 retry)', () => {
  beforeEach(() => {
    resetWarmCache();
  });

  it('skips Blob PUT for frequent lastCheck updates within heartbeat window and flushes immediately on durable writes', async () => {
    let nowMs = Date.parse('2026-12-29T10:00:00+07:00');
    let writes = 0;
    let backingDoc = { version: 1, entries: {} };
    let backingEtag = 'e-1';

    const makeStore = () =>
      createStateStore({
        now: () => nowMs,
        heartbeatIntervalMs: 2 * 3600 * 1000,
        useWarmCache: true,
        async readDoc() {
          return { doc: structuredClone(backingDoc), etag: backingEtag };
        },
        async writeDoc(nextDoc) {
          writes += 1;
          backingDoc = structuredClone(nextDoc);
          backingEtag = `e-${writes + 1}`;
          return { etag: backingEtag };
        },
      });

    // Tick 1: never persisted before -> MUST write once
    const s1 = makeStore();
    await s1.put('lastCheck', JSON.stringify({ at: nowMs, count: 1 }));
    assert.equal(await s1.flush(), true);
    assert.equal(writes, 1);

    // Tick 2: 15 minutes later, only lastCheck changed -> MUST skip write, warm cache still updated
    nowMs += 15 * 60 * 1000;
    const s2 = makeStore();
    await s2.put('lastCheck', JSON.stringify({ at: nowMs, count: 2 }));
    assert.equal(await s2.flush(), false);
    assert.equal(writes, 1);
    assert.equal(JSON.parse(await s2.get('lastCheck')).count, 2);

    // Tick 3: durable write + lastCheck -> MUST write both immediately
    nowMs += 15 * 60 * 1000;
    const s3 = makeStore();
    await s3.put('cdsToken', 'tok-durable');
    await s3.put('lastCheck', JSON.stringify({ at: nowMs, count: 3 }));
    assert.equal(await s3.flush(), true);
    assert.equal(writes, 2);
    assert.equal(backingDoc.entries.cdsToken.v, 'tok-durable');
    assert.equal(JSON.parse(backingDoc.entries.lastCheck.v).count, 3);

    // Tick 4: after 2 hours heartbeat window -> MUST write lastCheck
    nowMs += 2 * 3600 * 1000 + 1000;
    const s4 = makeStore();
    await s4.put('lastCheck', JSON.stringify({ at: nowMs, count: 4 }));
    assert.equal(await s4.flush(), true);
    assert.equal(writes, 3);
  });

  it('expires entries with expirationTtl and prunes them on flush', async () => {
    let nowMs = 1_000_000;
    const store = createMemoryStateStore({}, { now: () => nowMs });
    await store.put('loginState', '{"stage":"awaitingOtp"}', { expirationTtl: 60 });
    await store.flush();
    assert.equal(await store.get('loginState'), '{"stage":"awaitingOtp"}');

    nowMs += 61_000;
    assert.equal(await store.get('loginState'), null);

    await store.put('cdsToken', 'fresh');
    await store.flush();
    assert.equal('loginState' in store._dump(), false);
    assert.equal(store._dump().cdsToken, 'fresh');
  });

  it('retries once on BlobPreconditionFailedError (412) and preserves concurrent edits', async () => {
    let readCount = 0;
    let writeCount = 0;
    let serverDoc = { version: 1, entries: { existing: { v: 'keep' } } };
    let serverEtag = 'v1';

    const store = createStateStore({
      useWarmCache: false,
      async readDoc() {
        readCount += 1;
        return { doc: structuredClone(serverDoc), etag: serverEtag };
      },
      async writeDoc(nextDoc, expectedEtag) {
        writeCount += 1;
        if (writeCount === 1) {
          // Simulate concurrent update before our write landed
          serverDoc = {
            version: 1,
            entries: { ...serverDoc.entries, concurrentKey: { v: 'from-other-fn' } },
          };
          serverEtag = 'v2';
          const err = new Error('Precondition failed');
          err.name = 'BlobPreconditionFailedError';
          throw err;
        }
        assert.equal(expectedEtag, 'v2');
        serverDoc = structuredClone(nextDoc);
        serverEtag = 'v3';
        return { etag: serverEtag };
      },
    });

    await store.put('myKey', 'myVal');
    assert.equal(await store.flush(), true);
    assert.equal(readCount, 2);
    assert.equal(writeCount, 2);
    assert.equal(serverDoc.entries.existing.v, 'keep');
    assert.equal(serverDoc.entries.concurrentKey.v, 'from-other-fn');
    assert.equal(serverDoc.entries.myKey.v, 'myVal');
  });
});

describe('Vercel Server HTTP endpoints & scheduled logic', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = realFetch;
    resetWarmCache();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('/health, /admin/config, /admin/status, /admin/session, and /admin/check work securely', async () => {
    const store = createMemoryStateStore();
    const envNoKey = {};

    const rHealth = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/health'),
      envNoKey,
      store
    );
    assert.equal(rHealth.status, 200);
    const health = await rHealth.json();
    assert.equal(health.ok, true);
    assert.equal(health.service, 'cds-task-vercel');
    assert.equal(health.version, '0.12-test');

    const rOptions = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/admin/config', {
        method: 'OPTIONS',
        headers: { Origin: 'chrome-extension://abcdef' },
      }),
      envNoKey,
      store
    );
    assert.equal(rOptions.status, 204);
    assert.equal(rOptions.headers.get('Access-Control-Allow-Origin'), 'chrome-extension://abcdef');

    const rNoSecret = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/admin/config', {
        method: 'POST',
        headers: { Authorization: 'Bearer undefined', 'Content-Type': 'application/json' },
        body: '{}',
      }),
      envNoKey,
      store
    );
    assert.equal(rNoSecret.status, 500);

    const env = { SYNC_KEY: 'super-sync-key' };
    const rBad = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/admin/config', {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong', 'Content-Type': 'application/json' },
        body: '{}',
      }),
      env,
      store
    );
    assert.equal(rBad.status, 401);

    const rSave1 = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/admin/config', {
        method: 'POST',
        headers: { Authorization: 'Bearer super-sync-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: { autoDone: true, closeOnEndDate: false, queue: [101], content: 'Done {{code}}' },
          credentials: { username: 'user@vnpt.vn', password: 'pw1', userId: '999', telegramToken: 'botX', telegramChatId: '12345' },
          webhookSecret: 'wh-secret',
          session: { token: 'tok-1', userId: '999' },
        }),
      }),
      env,
      store
    );
    assert.equal(rSave1.status, 200);
    assert.equal((await rSave1.json()).sessionSaved, true);

    // Second save with empty password must keep previously stored password
    const rSave2 = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/admin/config', {
        method: 'POST',
        headers: { Authorization: 'Bearer super-sync-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: { percent: 96 },
          credentials: { username: '', password: '' },
        }),
      }),
      env,
      store
    );
    assert.equal(rSave2.status, 200);
    const savedCfg = JSON.parse(await store.get('config'));
    assert.equal(savedCfg.credentials.password, 'pw1');
    assert.equal(savedCfg.settings.percent, 96);
    assert.equal(savedCfg.webhookSecret, 'wh-secret');

    const rSess = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/admin/session', {
        method: 'POST',
        headers: { Authorization: 'Bearer super-sync-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'tok-2', userId: '999' }),
      }),
      env,
      store
    );
    assert.equal(rSess.status, 200);
    assert.equal(await store.get('cdsToken'), 'tok-2');

    const rStatus = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/api/admin/status', {
        headers: { Authorization: 'Bearer super-sync-key' },
      }),
      env,
      store
    );
    assert.equal(rStatus.status, 200);
    const status = await rStatus.json();
    assert.equal(status.hasToken, true);
    assert.equal(status.hasCredentials, true);
    assert.equal(status.hasWebhookSecret, true);
    assert.equal(status.blobConfigured, true);
    assert.equal(status.scheduleCadence, '15m');
    assert.equal(status.queueCount, 1);

    // /admin/check requires auth and executes check directly
    const rCheckDeny = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/admin/check', { method: 'POST' }),
      env,
      store
    );
    assert.equal(rCheckDeny.status, 401);

    globalThis.fetch = async (url) => {
      if (String(url).includes('GetReportTaskByUserCurrentFunc')) {
        assert.match(String(url), /^https:\/\/api_cds\.hcmict\.io\/api\//);
        return jsonResp({ success: true, data: { doing_assignee_task: [] } });
      }
      return jsonResp({ ok: true });
    };
    const rCheckOk = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/admin/check', {
        method: 'POST',
        headers: { Authorization: 'Bearer super-sync-key' },
      }),
      env,
      store
    );
    assert.equal(rCheckOk.status, 200);
    const checkJson = await rCheckOk.json();
    assert.equal(checkJson.ok, true);
    assert.equal(checkJson.count, 0);
  });

  it('/telegram enforces secret_token, refreshes execution on wrong OTP, and completes login with user_id', async () => {
    const store = createMemoryStateStore({
      config: JSON.stringify({
        settings: { quietHours: false },
        credentials: {
          username: 'demo@vnpt.vn',
          password: 'demo-password',
          telegramToken: 'bot-demo',
          telegramChatId: '555',
        },
        webhookSecret: 'tg-sec-123',
      }),
    });
    const env = { SYNC_KEY: 'sync-1' };
    const tgMessages = [];
    let otpPosts = 0;

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith('https://api.telegram.org/')) {
        tgMessages.push(JSON.parse(init.body).text);
        return jsonResp({ ok: true });
      }
      if (u.includes('redirect-sso')) {
        return jsonResp({
          success: true,
          data: 'https://id.vnpt.com.vn/cas/login?service=https%3A%2F%2Fcds.hcmict.io',
        });
      }
      if (u.startsWith('https://id.vnpt.com.vn/cas/login')) {
        if ((init.method || 'GET') === 'GET') {
          return htmlResp(
            '<form action="/cas/login?service=https%3A%2F%2Fcds.hcmict.io"><input name="username"><input name="password"><input type="hidden" name="lt" value="LT-1"><input type="hidden" name="execution" value="exec-1"><input type="hidden" name="_eventId" value="submit"></form>',
            200,
            { 'set-cookie': 'JSESSIONID=abc; Path=/cas' }
          );
        }
        const body = String(init.body || '');
        if (body.includes('username=')) {
          return htmlResp(
            '<form action="/cas/login?service=https%3A%2F%2Fcds.hcmict.io"><input name="validate_pass_otp"><input type="hidden" name="lt" value=""><input type="hidden" name="execution" value="exec-otp-1"><input type="hidden" name="_eventId" value="submit"></form>'
          );
        }
        if (body.includes('validate_pass_otp=')) {
          otpPosts += 1;
          if (otpPosts === 1) {
            assert.match(body, /execution=exec-otp-1/);
            return htmlResp(
              '<form action="/cas/login?service=https%3A%2F%2Fcds.hcmict.io"><input name="validate_pass_otp"><input type="hidden" name="lt" value=""><input type="hidden" name="execution" value="exec-otp-2"><input type="hidden" name="_eventId" value="submit"></form>'
            );
          }
          assert.match(body, /execution=exec-otp-2/);
          return new Response('', {
            status: 302,
            headers: {
              Location: 'https://cds.hcmict.io?ticket=ST-MOCK-TICKET',
            },
          });
        }
      }
      if (u.includes('login-sso')) {
        assert.match(u, /ticket=ST-MOCK-TICKET/);
        assert.match(u, /service_url=https%3A%2F%2Fcds\.hcmict\.io$/);
        return jsonResp({
          success: true,
          data: {
            token: { access_token: 'cds-new-token', expires_in: 86400 },
            user: { user_id: 4242, username: 'demo' },
          },
        });
      }
      throw new Error('Unexpected URL: ' + u);
    };

    const rReject = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/telegram', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'wrong',
        },
        body: JSON.stringify({ message: { chat: { id: 555 }, text: '/login' } }),
      }),
      env,
      store
    );
    assert.equal(rReject.status, 401);

    const rLogin = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/telegram', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'tg-sec-123',
        },
        body: JSON.stringify({ message: { chat: { id: 555 }, text: '/login' } }),
      }),
      env,
      store
    );
    assert.equal(rLogin.status, 200);
    assert.equal(JSON.parse(await store.get('loginState')).hidden.execution, 'exec-otp-1');

    await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/telegram', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'tg-sec-123',
        },
        body: JSON.stringify({ message: { chat: { id: 555 }, text: 'OTP 000000' } }),
      }),
      env,
      store
    );
    assert.equal(JSON.parse(await store.get('loginState')).hidden.execution, 'exec-otp-2');

    await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/telegram', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'tg-sec-123',
        },
        body: JSON.stringify({ message: { chat: { id: 555 }, text: 'OTP 123456' } }),
      }),
      env,
      store
    );
    assert.equal(await store.get('cdsToken'), 'cds-new-token');
    assert.equal(await store.get('cdsUserId'), '4242');
    assert.equal(await store.get('loginState'), null);
    assert.ok(tgMessages.some((m) => m.includes('Đăng nhập CDS lại thành công')));
  });

  it('startLogin respects quietHours and cooldown when not forced', async () => {
    const store = createMemoryStateStore({
      config: JSON.stringify({
        settings: { quietHours: true },
        credentials: { username: 'demo@vnpt.vn', password: 'pw', telegramToken: 'b', telegramChatId: '1' },
      }),
    });
    const nightMs = Date.parse('2026-12-29T23:30:00+07:00');
    const rNight = await startLogin({}, store, JSON.parse(await store.get('config')), {
      force: false,
      nowMs: nightMs,
    });
    assert.equal(rNight.skipped, true);
    assert.equal(rNight.reason, 'quiet_hours');

    await store.put('loginCooldown', JSON.stringify({ at: Date.parse('2026-12-29T09:00:00+07:00') }));
    const rCool = await startLogin({}, store, JSON.parse(await store.get('config')), {
      force: false,
      nowMs: Date.parse('2026-12-29T09:15:00+07:00'),
    });
    assert.equal(rCool.skipped, true);
    assert.equal(rCool.reason, 'cooldown');
  });

  it('startLogin surfaces exact CAS error text and HTTP status when OTP form is missing', async () => {
    const store = createMemoryStateStore({
      config: JSON.stringify({
        settings: { quietHours: false },
        credentials: { username: 'demo@vnpt.vn', password: 'pw', telegramToken: 'b', telegramChatId: '1' },
      }),
    });
    let sentBody = '';
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes('redirect-sso')) {
        return jsonResp({ success: true, data: 'https://id.vnpt.com.vn/cas/login?service=https%3A%2F%2Fcds.hcmict.io' });
      }
      if (u.includes('id.vnpt.com.vn/cas/login')) {
        if ((init.method || 'GET') === 'GET') {
          return htmlResp(
            '<form id="fm1" action="/cas/login?service=https%3A%2F%2Fcds.hcmict.io" method="post">' +
              '<input name="username"><input name="password">' +
              '<input type="hidden" name="lt" value="LT-1"><input type="hidden" name="execution" value="EX-1">' +
              '<input type="hidden" name="_eventId" value="submit">' +
              '<!-- <input name="reset" value="CLEAR" type="reset" /> -->' +
            '</form>'
          );
        }
        sentBody = String(init.body || '');
        return htmlResp(
          '<div id="cookiesDisabled" class="errors"><span>Your browser does not accept cookies.</span></div>' +
          '<div id="msg" class="errors">Đăng nhập không thành công, kiểm tra tên đăng nhập/mật khẩu !</div>',
          200
        );
      }
      throw new Error('Unexpected URL: ' + u);
    };
    const cfg = JSON.parse(await store.get('config'));
    await assert.rejects(
      () => startLogin({}, store, cfg, { force: true }),
      /HTTP 200.*Đăng nhập không thành công/
    );
    assert.equal(sentBody.includes('reset='), false);
  });

  it('check retries 429, alerts 80%, dedups comment, completes task, and runs autoNext', async () => {
    const store = createMemoryStateStore({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: {
          bscOptimize: false,
          autoDone: true,
          autoNext: true,
          closeOnEndDate: false,
          percent: 99,
          content: 'Hoàn thành {{code}}',
          queue: [101, 102],
        },
        credentials: { telegramToken: 'bot', telegramChatId: '999' },
      }),
    });
    let reportCalls = 0;
    let addedComments = 0;
    const doingCalls = [];
    const doneCalls = [];
    const tgMessages = [];

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith('https://api.telegram.org/')) {
        tgMessages.push(JSON.parse(init.body).text);
        return jsonResp({ ok: true });
      }
      if (u.includes('GetReportTaskByUserCurrentFunc')) {
        reportCalls += 1;
        if (reportCalls === 1) {
          return new Response('API calls quota exceeded! maximum admitted 10 per 1s.', {
            status: 429,
          });
        }
        return jsonResp({
          success: true,
          data: JSON.stringify({
            doing_assignee_task: [
              {
                task_id: 101,
                code: '000.101',
                task_name: 'Task A',
                assignee_id: 777,
                status_id: 2,
                running_flag: 1,
                actual_execution_time: 23.8,
                planned_duration_time: 24,
                schedule_end: '31/12/2026',
              },
              {
                task_id: 102,
                code: '000.102',
                task_name: 'Task B',
                assignee_id: 777,
                status_id: 2,
                running_flag: 2,
                actual_execution_time: 0,
                planned_duration_time: 24,
                schedule_end: '31/12/2026',
              },
            ],
          }),
        });
      }
      if (u.includes('GetTaskLog')) return jsonResp({ success: true, data: [] });
      if (u.includes('GetTaskComment')) {
        return jsonResp({
          success: true,
          data: [{ comment: 'Hoàn thành 000.101' }],
        });
      }
      if (u.includes('AddTaskComment')) {
        addedComments += 1;
        return jsonResp({ success: true, data: '1' });
      }
      if (u.includes('DoneTask')) {
        doneCalls.push(JSON.parse(init.body).task_id);
        return jsonResp({ success: true, data: '1' });
      }
      if (u.includes('DoingTask')) {
        doingCalls.push(JSON.parse(init.body).task_id);
        return jsonResp({ success: true, data: '1' });
      }
      throw new Error('Unexpected URL: ' + u);
    };

    const res = await check({}, store, { nowMs: Date.parse('2026-12-29T10:00:00+07:00') });
    assert.equal(res.count, 2);
    assert.equal(reportCalls, 2);
    assert.equal(addedComments, 0);
    assert.deepEqual(doneCalls, [101]);
    assert.deepEqual(doingCalls, [102]);
    assert.ok(tgMessages.some((m) => m.includes('mốc 80%')));
    assert.ok(tgMessages.some((m) => m.includes('Tự chạy task tiếp theo: 000.102')));
    assert.ok(await store.get('done:101'));

    const updatedCfg = JSON.parse(await store.get('config'));
    assert.deepEqual(updatedCfg.settings.queue, [102]);
  });

  it('check auto-pauses at 98.5% when closeOnEndDate is enabled before due date', async () => {
    const store = createMemoryStateStore({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: {
          bscOptimize: false,
          autoDone: true,
          closeOnEndDate: true,
          closeTime: '17:00',
          percent: 99,
          content: 'Done',
        },
        credentials: { telegramToken: 'bot', telegramChatId: '999' },
      }),
    });
    const doingCalls = [];
    const doneCalls = [];
    const tgMessages = [];

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith('https://api.telegram.org/')) {
        tgMessages.push(JSON.parse(init.body).text);
        return jsonResp({ ok: true });
      }
      if (u.includes('GetReportTaskByUserCurrentFunc')) {
        return jsonResp({
          success: true,
          data: {
            doing_assignee_task: [
              {
                task_id: 201,
                code: '000.201',
                task_name: 'Wait end date',
                assignee_id: 777,
                status_id: 2,
                running_flag: 1,
                actual_execution_time: 23.7,
                planned_duration_time: 24,
                schedule_end: '31/12/2026',
              },
            ],
          },
        });
      }
      if (u.includes('GetTaskLog')) return jsonResp({ success: true, data: [] });
      if (u.includes('DoingTask')) {
        doingCalls.push(JSON.parse(init.body).task_id);
        return jsonResp({ success: true, data: '1' });
      }
      if (u.includes('DoneTask')) {
        doneCalls.push(JSON.parse(init.body).task_id);
        return jsonResp({ success: true, data: '1' });
      }
      throw new Error('Unexpected URL: ' + u);
    };

    await check({}, store, { nowMs: Date.parse('2026-12-29T10:00:00+07:00') });
    assert.deepEqual(doingCalls, [201]);
    assert.deepEqual(doneCalls, []);
    assert.ok(tgMessages.some((m) => m.includes('tạm dừng bảo vệ')));
  });

  it('check does not permanently lock task when AddTaskComment fails', async () => {
    const store = createMemoryStateStore({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: { bscOptimize: false, autoDone: true, closeOnEndDate: false, percent: 99, content: 'Done' },
        credentials: { telegramToken: 'bot', telegramChatId: '999' },
      }),
    });

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.startsWith('https://api.telegram.org/')) return jsonResp({ ok: true });
      if (u.includes('GetReportTaskByUserCurrentFunc')) {
        return jsonResp({
          success: true,
          data: {
            doing_assignee_task: [
              {
                task_id: 301,
                code: '000.301',
                task_name: 'Retryable',
                assignee_id: 777,
                status_id: 2,
                running_flag: 1,
                actual_execution_time: 23.9,
                planned_duration_time: 24,
              },
            ],
          },
        });
      }
      if (u.includes('GetTaskLog')) return jsonResp({ success: true, data: [] });
      if (u.includes('GetTaskComment')) return jsonResp({ success: true, data: [] });
      if (u.includes('AddTaskComment')) return jsonResp({ success: false, message: 'Server busy' });
      throw new Error('Unexpected URL: ' + u);
    };

    const res = await check({}, store, { nowMs: Date.parse('2026-12-29T10:00:00+07:00') });
    assert.equal(res.errors.length, 1);
    assert.equal(await store.get('done:301'), null);
  });

  it('/telegram commands /status, /start, /pause respond safely without accidental toggle', async () => {
    const store = createMemoryStateStore({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: { queue: [402] },
        credentials: { telegramToken: 'bot', telegramChatId: '555' },
      }),
    });
    const env = { SYNC_KEY: 's' };
    const tgMessages = [];
    const doingCalls = [];

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith('https://api.telegram.org/')) {
        tgMessages.push(JSON.parse(init.body).text);
        return jsonResp({ ok: true });
      }
      if (u.includes('GetReportTaskByUserCurrentFunc')) {
        return jsonResp({
          success: true,
          data: {
            doing_assignee_task: [
              {
                task_id: 401,
                code: '000.401',
                task_name: 'Running',
                assignee_id: 777,
                status_id: 2,
                running_flag: 1,
                actual_execution_time: 10,
                planned_duration_time: 24,
              },
              {
                task_id: 402,
                code: '000.402',
                task_name: 'Paused',
                assignee_id: 777,
                status_id: 2,
                running_flag: 2,
                actual_execution_time: 2,
                planned_duration_time: 24,
              },
            ],
          },
        });
      }
      if (u.includes('GetTaskLog')) return jsonResp({ success: true, data: [] });
      if (u.includes('DoingTask')) {
        doingCalls.push(JSON.parse(init.body).task_id);
        return jsonResp({ success: true, data: '1' });
      }
      throw new Error('Unexpected URL: ' + u);
    };

    const sendCmd = (text) =>
      handleHttpRequest(
        new Request('https://cds-vercel-relay.vercel.app/telegram', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: { chat: { id: 555 }, text } }),
        }),
        env,
        store
      );

    await sendCmd('/status');
    await sendCmd('/start 000.401');
    await sendCmd('/start 000.402');
    await sendCmd('/pause 000.401');

    assert.ok(tgMessages.some((m) => m.includes('000.401') && m.includes('[#1]')));
    assert.deepEqual(doingCalls, [402, 401]);
  });

  it('runScheduledCheck updates lastCheck cleanly and handles missing token via startLogin fallback', async () => {
    const store = createMemoryStateStore({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({ settings: {}, credentials: {} }),
    });
    globalThis.fetch = async (url) => {
      if (String(url).includes('GetReportTaskByUserCurrentFunc')) {
        return jsonResp({ success: true, data: { doing_assignee_task: [] } });
      }
      return jsonResp({ ok: true });
    };
    const r = await runScheduledCheck({}, store);
    assert.equal(r.ok, true);
    assert.equal(r.count, 0);
    assert.equal(JSON.parse(await store.get('lastCheck')).count, 0);
  });

  it('notifyNewTasks seeds silently then alerts on new tasks; autoStartNew runs state=new only when idle', async () => {
    const store = createMemoryStateStore({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: {
          bscOptimize: false,
          notifyNewTasks: true,
          autoStartNew: true,
          autoNext: false,
        },
        credentials: { telegramToken: 'bot', telegramChatId: '555' },
      }),
    });
    const tgMessages = [];
    const doingCalls = [];
    let currentTasks = [
      {
        task_id: 501,
        code: '000.501',
        task_name: 'Paused task',
        assignee_id: 777,
        status_id: 2,
        running_flag: 2,
        actual_execution_time: 5,
        planned_duration_time: 24,
        schedule_end: '30/12/2026',
      },
    ];

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith('https://api.telegram.org/')) {
        tgMessages.push(JSON.parse(init.body).text);
        return jsonResp({ ok: true });
      }
      if (u.includes('GetReportTaskByUserCurrentFunc')) {
        return jsonResp({ success: true, data: { doing_assignee_task: currentTasks } });
      }
      if (u.includes('GetTaskLog')) return jsonResp({ success: true, data: [] });
      if (u.includes('DoingTask')) {
        doingCalls.push(JSON.parse(init.body).task_id);
        return jsonResp({ success: true, data: '1' });
      }
      throw new Error('Unexpected URL: ' + u);
    };

    await check({}, store);
    assert.equal(tgMessages.length, 0);
    assert.deepEqual(doingCalls, []);

    currentTasks = [
      ...currentTasks,
      {
        task_id: 502,
        code: '000.502',
        task_name: 'Later task',
        assignee_id: 777,
        status_id: 0,
        running_flag: 0,
        actual_execution_time: 0,
        planned_duration_time: 24,
        schedule_end: '05/01/2027',
      },
      {
        task_id: 503,
        code: '000.503',
        task_name: 'Earlier task',
        assignee_id: 777,
        status_id: 0,
        running_flag: 0,
        actual_execution_time: 0,
        planned_duration_time: 24,
        schedule_end: '02/01/2027',
      },
    ];
    await check({}, store);
    assert.ok(tgMessages.some((m) => m.includes('Có task mới được giao') && m.includes('000.502')));
    assert.ok(tgMessages.some((m) => m.includes('Có task mới được giao') && m.includes('000.503')));
    assert.deepEqual(doingCalls, [503]);

    currentTasks = currentTasks.map((t) =>
      t.task_id === 503 ? { ...t, status_id: 2, running_flag: 1 } : t
    );
    await check({}, store);
    assert.deepEqual(doingCalls, [503]);
  });

  it('normalizeScanInterval and normalizeMonthMMYYYY validate inputs safely', () => {
    assert.equal(normalizeScanInterval(15), 15);
    assert.equal(normalizeScanInterval('60'), 60);
    assert.equal(normalizeScanInterval(180), 180);
    assert.equal(normalizeScanInterval(300), 300);
    assert.equal(normalizeScanInterval(42), 15);
    assert.equal(normalizeScanInterval(undefined), 15);

    const nowMs = Date.parse('2026-12-30T10:00:00+07:00');
    assert.equal(normalizeMonthMMYYYY('', nowMs), '12/2026');
    assert.equal(normalizeMonthMMYYYY('2026-11', nowMs), '11/2026');
    assert.equal(normalizeMonthMMYYYY('5/2026', nowMs), '05/2026');
    assert.equal(normalizeMonthMMYYYY('13/2026', nowMs), '12/2026');
  });

  it('loadMonthlyStats and formatBscTelegramMessage aggregate 4 APIs and warn below 75% standard hours', async () => {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('getDetailByMonth')) {
        return jsonResp({
          success: true,
          data: [{
            Month: '12/2026',
            ActualHourNums: 120,
            ScheduleHourNums: 168,
            StandardHourNums: 184,
            PercentActualSchedule: 71.43,
            PercentActualStandard: 65.22,
          }],
        });
      }
      if (u.includes('getCountWorkingOverDue')) {
        return jsonResp({ success: true, data: 1 });
      }
      if (u.includes('GetBscUserOfOneMonth')) {
        return jsonResp({
          success: true,
          data: [{
            bsc: 1.0078,
            details: [
              { stt: 1, field_name: 'Hiệu suất', tlht: 101.38, result: 0.1521, calculation_formula: 'F1' },
              { stt: 2, field_name: 'Tiến độ công việc', tlht: 101.43, result: 0.4057, calculation_formula: 'F2' },
            ],
          }],
        });
      }
      if (u.includes('GetStatisticalUserMonth')) {
        return jsonResp({
          success: true,
          data: {
            tong_cong_viec: 8,
            cong_viec_hoan_thanh: 7,
            cong_viec_hoan_thanh_som_han: 2,
            cong_viec_hoan_thanh_dung_han: 4,
            cong_viec_hoan_thanh_tre_han: 1,
            tong_danh_gia_chat_luong: 21,
            tong_diem_dinh_muc: 21,
          },
        });
      }
      throw new Error('Unexpected URL: ' + u);
    };

    const stats = await loadMonthlyStats({ token: 'tok', uid: 777, creds: {} }, '2026-12');
    assert.equal(stats.month, '12/2026');
    assert.equal(stats.hours.actual, 120);
    assert.equal(stats.hours.missingFor75, 18);
    assert.equal(stats.overdueCount, 1);
    assert.equal(stats.bsc.score, 1.0078);
    assert.equal(stats.bsc.details.length, 2);

    const msg = formatBscTelegramMessage(stats);
    assert.ok(msg.includes('120.00/184h'));
    assert.ok(msg.includes('Dưới mốc 75%'));
    assert.ok(msg.includes('18.00h'));
    assert.ok(msg.includes('1.0078'));
    assert.ok(msg.includes('Hiệu suất'));

    // Partial failure (overdue fails) still returns valid stats; GetStatisticalUserMonth takes precedence over getDetailByMonth
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('getCountWorkingOverDue')) return new Response('err', { status: 500 });
      if (u.includes('getDetailByMonth')) return jsonResp({ success: true, data: [{ ActualHourNums: 184.39, ScheduleHourNums: 176, StandardHourNums: 168 }] });
      if (u.includes('GetBscUserOfOneMonth')) return jsonResp({ success: true, data: [] });
      if (u.includes('GetStatisticalUserMonth')) {
        return jsonResp({
          success: true,
          data: {
            tong_thoi_gian_thuc_hien: 173.67,
            tong_thoi_gian_giao: 168,
            quy_thoi_gian_tieu_chuan: 160,
            tong_cong_viec: 7,
            cong_viec_hoan_thanh: 7,
          },
        });
      }
      return jsonResp({ ok: true });
    };
    const partial = await loadMonthlyStats({ token: 'tok', uid: 777, creds: {} }, '11/2026');
    assert.equal(partial.hours.actual, 173.67);
    assert.equal(partial.hours.schedule, 168);
    assert.equal(partial.hours.standard, 160);
    assert.equal(partial.hours.missingFor75, 0);
    assert.equal(partial.overdueCount, 0);
    assert.equal(partial.bsc.score, null);
    assert.equal(partial.optimization.maxBsc, 1.0275);
  });

  it('respects scanIntervalMinutes, boosts to 15m at >=85%, and sends daily BSC report once per day', async () => {
    const baseMs = Date.parse('2026-12-30T17:35:00+07:00');
    const store = createMemoryStateStore({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: {
          scanIntervalMinutes: 180,
          adaptiveScan: true,
          bscNotifyDaily: true,
          bscNotifyTime: '17:30',
        },
        credentials: { telegramToken: 'bot', telegramChatId: '555' },
      }),
      lastCheck: JSON.stringify({
        at: baseMs - 30 * 60 * 1000,
        count: 1,
        maxRunningPct: 50,
      }),
    });

    const tgMessages = [];
    let taskReportCalls = 0;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith('https://api.telegram.org/')) {
        tgMessages.push(JSON.parse(init.body).text);
        return jsonResp({ ok: true });
      }
      if (u.includes('GetReportTaskByUserCurrentFunc')) {
        taskReportCalls += 1;
        return jsonResp({ success: true, data: { doing_assignee_task: [] } });
      }
      if (u.includes('getDetailByMonth')) {
        return jsonResp({ success: true, data: [{ ActualHourNums: 165.71, ScheduleHourNums: 168, StandardHourNums: 184, PercentActualSchedule: 98.64, PercentActualStandard: 90.06 }] });
      }
      if (u.includes('getCountWorkingOverDue')) return jsonResp({ success: true, data: 0 });
      if (u.includes('GetBscUserOfOneMonth')) return jsonResp({ success: true, data: [{ bsc: 1.0078, details: [] }] });
      if (u.includes('GetStatisticalUserMonth')) return jsonResp({ success: true, data: { tong_cong_viec: 8, cong_viec_hoan_thanh: 7 } });
      throw new Error('Unexpected URL: ' + u);
    };

    // 30m < 180m -> skips task scan, STILL sends daily BSC report at 17:35
    const r1 = await runScheduledCheck({}, store, { respectInterval: true, nowMs: baseMs });
    assert.equal(r1.skipped, true);
    assert.equal(r1.effectiveIntervalMin, 180);
    assert.equal(taskReportCalls, 0);
    assert.equal(r1.bscReport.sent, true);
    assert.equal(tgMessages.length, 1);
    assert.ok(tgMessages[0].includes('Tổng kết ngày 30/12/2026'));

    // Second call same day -> MUST NOT send duplicate BSC report
    const r2 = await maybeSendScheduledBscReport({}, store, { nowMs: baseMs + 15 * 60 * 1000 });
    assert.equal(r2.sent, false);
    assert.equal(r2.reason, 'already_sent');

    // When maxRunningPct >= 85%, adaptive boost forces 15m interval so 30m triggers task scan
    await store.put('lastCheck', JSON.stringify({ at: baseMs - 30 * 60 * 1000, count: 1, maxRunningPct: 88 }));
    const r3 = await runScheduledCheck({}, store, { respectInterval: true, nowMs: baseMs });
    assert.equal(r3.skipped, undefined);
    assert.equal(taskReportCalls, 1);
  });

  it('/admin/bsc, /admin/bsc-notify, Telegram /bsc, and completeTaskFlow BSC summary all work', async () => {
    const store = createMemoryStateStore({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: {
          bscOptimize: false,
          autoDone: true,
          closeOnEndDate: false,
          percent: 99,
          content: 'Done {{code}}',
          bscNotifyOnDone: true,
        },
        credentials: { telegramToken: 'bot', telegramChatId: '555' },
      }),
    });
    const env = { SYNC_KEY: 'sk-bsc' };
    const tgMessages = [];
    const seenMonths = [];

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith('https://api.telegram.org/')) {
        tgMessages.push(JSON.parse(init.body).text);
        return jsonResp({ ok: true });
      }
      if (u.includes('getDetailByMonth')) {
        const m = new URL(u).searchParams.get('month');
        seenMonths.push(m);
        return jsonResp({ success: true, data: [{ ActualHourNums: 165.71, ScheduleHourNums: 168, StandardHourNums: 184, PercentActualSchedule: 98.64, PercentActualStandard: 90.06 }] });
      }
      if (u.includes('getCountWorkingOverDue')) return jsonResp({ success: true, data: 0 });
      if (u.includes('GetBscUserOfOneMonth')) return jsonResp({ success: true, data: [{ bsc: 1.0078, details: [{ stt: 1, field_name: 'Hiệu suất', tlht: 101.38, result: 0.1521 }] }] });
      if (u.includes('GetStatisticalUserMonth')) return jsonResp({ success: true, data: { tong_cong_viec: 8, cong_viec_hoan_thanh: 7 } });
      if (u.includes('GetReportTaskByUserCurrentFunc')) {
        return jsonResp({
          success: true,
          data: {
            doing_assignee_task: [{
              task_id: 901,
              code: '000.901',
              task_name: 'BSC done test',
              assignee_id: 777,
              status_id: 2,
              running_flag: 1,
              actual_execution_time: 23.9,
              planned_duration_time: 24,
            }],
          },
        });
      }
      if (u.includes('GetTaskLog')) return jsonResp({ success: true, data: [] });
      if (u.includes('GetTaskComment')) return jsonResp({ success: true, data: [] });
      if (u.includes('AddTaskComment')) return jsonResp({ success: true, data: '1' });
      if (u.includes('DoneTask')) return jsonResp({ success: true, data: '1' });
      throw new Error('Unexpected URL: ' + u);
    };

    // Auth required
    const rDeny = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/admin/bsc'),
      env,
      store
    );
    assert.equal(rDeny.status, 401);

    // GET /admin/bsc
    const rBsc = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/admin/bsc?month=2026-11', {
        headers: { Authorization: 'Bearer sk-bsc' },
      }),
      env,
      store
    );
    assert.equal(rBsc.status, 200);
    const bscJson = await rBsc.json();
    assert.equal(bscJson.ok, true);
    assert.equal(bscJson.month, '11/2026');
    assert.equal(bscJson.bsc.score, 1.0078);

    // POST /admin/bsc-notify
    const rNotify = await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/admin/bsc-notify', {
        method: 'POST',
        headers: { Authorization: 'Bearer sk-bsc', 'Content-Type': 'application/json' },
        body: JSON.stringify({ month: '12/2026' }),
      }),
      env,
      store
    );
    assert.equal(rNotify.status, 200);
    assert.equal((await rNotify.json()).sent, true);

    // Telegram /bsc 11/2026
    await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: { chat: { id: 555 }, text: '/bsc 11/2026' } }),
      }),
      env,
      store
    );
    assert.ok(seenMonths.includes('11/2026'));
    assert.ok(tgMessages.some((m) => m.includes('Điểm BSC tháng 11/2026')));

    // completeTaskFlow attaches monthly BSC line
    await check(env, store, { nowMs: Date.parse('2026-12-30T10:00:00+07:00') });
    assert.ok(tgMessages.some((m) => m.includes('Đã báo hoàn thành task') && m.includes('BSC: 1.0078')));
  });

  it('computeBscOptimization and sortTasksForBsc pick optimal threshold and priority order', () => {
    assert.equal(taskPriorityWeight({ priority: 'Bình thường' }), 1);
    assert.equal(taskPriorityWeight({ priority: 'Quan trọng' }), 2);
    assert.equal(taskPriorityWeight({ priority: 'Rất quan trọng' }), 3);
    assert.equal(taskPriorityWeight({ priority_id: 2 }), 2);

    // Comfortable above 75% standard hours -> 95% maximizes Efficiency cap (105%)
    const optOk = computeBscOptimization(
      { hours: { actual: 165.71, standard: 184 }, bsc: { score: 1.0078 } },
      [{ state: 'run', planned: 24 }]
    );
    assert.equal(optOk.recommendedPct, 95);
    assert.equal(optOk.reason, 'max_efficiency');
    assert.equal(optOk.maxBsc, BSC_THEORETICAL_MAX);
    assert.equal(BSC_THEORETICAL_MAX, 1.0275);
    assert.equal(optOk.headroom, 0.0197);

    // 15m Vercel scan buffer prevents overshooting 95.23% (105% Efficiency cap)
    assert.equal(taskTargetPctForBsc({ bscOptimize: true, targetPct: 95, optimization: optOk }, 24, 15), 94.1);
    assert.equal(taskTargetPctForBsc({ bscOptimize: true, targetPct: 95, optimization: optOk }, 8, 15), 92);
    assert.equal(taskTargetPctForBsc({ bscOptimize: true, targetPct: 95, optimization: optOk }, 4, 15), 91);
    // Local 1m scan keeps 95% for 24h task
    assert.equal(taskTargetPctForBsc({ bscOptimize: true, targetPct: 95, optimization: optOk }, 24, 1), 95);
    // protect_75 (July 2026: actual=0, standard=184, open=144 -> 95.9%) MUST NOT be lowered by buffer
    const optJuly = computeBscOptimization(
      { hours: { actual: 0, standard: 184 }, bsc: { score: 0.9875 } },
      [{ state: 'new', planned: 144 }]
    );
    assert.equal(optJuly.reason, 'protect_75');
    assert.equal(optJuly.recommendedPct, 95.9);
    assert.equal(
      taskTargetPctForBsc({ bscOptimize: true, targetPct: optJuly.recommendedPct, optimization: optJuly }, 24, 15),
      95.9
    );

    // Tight month: 184 * 0.75 = 138h; actual=100, open=40 -> 95% gives 138 (barely ok)
    // actual=99, open=40 -> 95% gives 137 < 138 -> needs (39 / 40) * 100 = 97.5%
    const optProtect = computeBscOptimization(
      { hours: { actual: 99, standard: 184 }, bsc: { score: 0.9 } },
      [{ state: 'new', planned: 40 }]
    );
    assert.equal(optProtect.recommendedPct, 97.5);
    assert.equal(optProtect.reason, 'protect_75');

    // Very short open hours -> capped at 99%
    const optCap = computeBscOptimization(
      { hours: { actual: 90, standard: 184 }, bsc: { score: 0.5 } },
      [{ state: 'new', planned: 24 }]
    );
    assert.equal(optCap.recommendedPct, 99);

    const nowMs = Date.parse('2026-12-30T10:00:00+07:00');
    const sorted = sortTasksForBsc(
      [
        { id: 1, scheduleEnd: '', priorityWeight: 3, pct: 0, planned: 8 },
        { id: 2, scheduleEnd: '2027-01-05', priorityWeight: 1, pct: 0, planned: 8 },
        { id: 3, scheduleEnd: '2026-12-31', priorityWeight: 1, pct: 20, planned: 8 },
        { id: 4, scheduleEnd: '2026-12-31', priorityWeight: 2, pct: 0, planned: 8 },
        { id: 5, scheduleEnd: '2026-12-28', priorityWeight: 1, pct: 0, planned: 8 },
        { id: 6, scheduleEnd: '2026-12-29', priorityWeight: 3, pct: 0, planned: 8 },
      ],
      nowMs
    );
    assert.deepEqual(
      sorted.map((t) => t.id),
      [6, 5, 4, 3, 2, 1]
    );
  });

  it('check with default bscOptimize closes at 95% overriding closeOnEndDate, starts BSC-optimal task, and respects manualPause', async () => {
    const nowMs = Date.parse('2026-12-30T10:00:00+07:00');
    const store = createMemoryStateStore({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: {
          autoDone: true,
          closeOnEndDate: true, // MUST be overridden when bscOptimize is on
          percent: 99,          // MUST be overridden to 95%
          content: 'Done {{code}}',
        },
        credentials: { telegramToken: 'bot', telegramChatId: '555' },
      }),
      manualPause: undefined,
    });
    // Task 802 is earliest deadline but manually paused by user -> MUST be skipped
    await store.put('manualPause:802', String(nowMs));

    const doingCalls = [];
    const doneCalls = [];
    const tgMessages = [];

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith('https://api.telegram.org/')) {
        tgMessages.push(JSON.parse(init.body).text);
        return jsonResp({ ok: true });
      }
      if (u.includes('GetReportTaskByUserCurrentFunc')) {
        return jsonResp({
          success: true,
          data: {
            doing_assignee_task: [
              {
                task_id: 801,
                code: '000.801',
                task_name: 'Hit 95% early',
                assignee_id: 777,
                status_id: 2,
                running_flag: 1,
                actual_execution_time: 22.9, // 95.4% of 24h
                planned_duration_time: 24,
                schedule_end: '31/12/2026',
              },
              {
                task_id: 802,
                code: '000.802',
                task_name: 'Manually paused',
                assignee_id: 777,
                status_id: 2,
                running_flag: 2,
                actual_execution_time: 0,
                planned_duration_time: 24,
                schedule_end: '30/12/2026',
              },
              {
                task_id: 803,
                code: '000.803',
                task_name: 'Later low prio',
                assignee_id: 777,
                status_id: 0,
                running_flag: 0,
                actual_execution_time: 0,
                planned_duration_time: 24,
                schedule_end: '05/01/2027',
                priority: 'Bình thường',
              },
              {
                task_id: 804,
                code: '000.804',
                task_name: 'Sooner high prio',
                assignee_id: 777,
                status_id: 0,
                running_flag: 0,
                actual_execution_time: 0,
                planned_duration_time: 24,
                schedule_end: '02/01/2027',
                priority: 'Quan trọng',
              },
            ],
          },
        });
      }
      if (u.includes('getDetailByMonth')) {
        return jsonResp({ success: true, data: [{ ActualHourNums: 165, ScheduleHourNums: 168, StandardHourNums: 184 }] });
      }
      if (u.includes('getCountWorkingOverDue')) return jsonResp({ success: true, data: 0 });
      if (u.includes('GetBscUserOfOneMonth')) return jsonResp({ success: true, data: [{ bsc: 1.01, details: [] }] });
      if (u.includes('GetStatisticalUserMonth')) return jsonResp({ success: true, data: { tong_cong_viec: 8, cong_viec_hoan_thanh: 7 } });
      if (u.includes('GetTaskLog')) return jsonResp({ success: true, data: [] });
      if (u.includes('GetTaskComment')) return jsonResp({ success: true, data: [] });
      if (u.includes('AddTaskComment')) return jsonResp({ success: true, data: '1' });
      if (u.includes('DoneTask')) {
        doneCalls.push(JSON.parse(init.body).task_id);
        return jsonResp({ success: true, data: '1' });
      }
      if (u.includes('DoingTask')) {
        doingCalls.push(JSON.parse(init.body).task_id);
        return jsonResp({ success: true, data: '1' });
      }
      throw new Error('Unexpected URL: ' + u);
    };

    const res = await check({}, store, { nowMs });
    assert.equal(res.bscOptimize, true);
    assert.equal(res.targetPct, 95);
    assert.deepEqual(doneCalls, [801]);
    assert.deepEqual(doingCalls, [804]); // Skipped 802 (manualPause), beat 803 (later deadline)
    assert.ok(tgMessages.some((m) => m.includes('Tự chạy task tối ưu BSC: 000.804')));

    // Verify Telegram /pause sets manualPause and /start clears it
    const env = { SYNC_KEY: 's' };
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith('https://api.telegram.org/')) return jsonResp({ ok: true });
      if (u.includes('GetReportTaskByUserCurrentFunc')) {
        return jsonResp({
          success: true,
          data: {
            doing_assignee_task: [
              { task_id: 804, code: '000.804', assignee_id: 777, status_id: 2, running_flag: 1, planned_duration_time: 24, actual_execution_time: 1 },
              { task_id: 802, code: '000.802', assignee_id: 777, status_id: 2, running_flag: 2, planned_duration_time: 24, actual_execution_time: 0 },
            ],
          },
        });
      }
      if (u.includes('GetTaskLog')) return jsonResp({ success: true, data: [] });
      if (u.includes('DoingTask')) return jsonResp({ success: true, data: '1' });
      throw new Error('Unexpected URL: ' + u);
    };
    await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: { chat: { id: 555 }, text: '/pause 000.804' } }),
      }),
      env,
      store
    );
    assert.ok(await store.get('manualPause:804'));
    await handleHttpRequest(
      new Request('https://cds-vercel-relay.vercel.app/telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: { chat: { id: 555 }, text: '/start 000.802' } }),
      }),
      env,
      store
    );
    assert.equal(await store.get('manualPause:802'), null);
  });
});
