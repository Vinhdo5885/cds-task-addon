import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import worker, {
  normalizeDateYMD,
  parseVN,
  stateOf,
  endDateReached,
  extractForm,
  verifySecret,
  getLatestRunningStartMs,
  normalizeApiBase,
  resolveApiBase,
  check,
  startLogin,
  completeLogin,
} from '../worker/worker.js';
import { GET as relayHealthGet } from '../vercel-relay/api/health.js';
import { GET as relayGet, POST as relayPost } from '../vercel-relay/api/cds.js';

function createMemoryKV(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    async get(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async put(key, value) {
      map.set(key, String(value));
    },
    async delete(key) {
      map.delete(key);
    },
    _dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function makeCtx() {
  const pending = [];
  return {
    waitUntil(p) {
      pending.push(p);
    },
    async flush() {
      await Promise.all(pending);
    },
  };
}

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

    // Due 30/12/2026 17:00 VN
    const taskLate = { schedule_end: '30/12/2026' };
    const cfg = { closeOnEndDate: true, closeTime: '17:00' };
    assert.equal(endDateReached(taskLate, cfg, Date.parse('2026-12-29T18:00:00+07:00')), false);
    assert.equal(endDateReached(taskLate, cfg, Date.parse('2026-12-30T16:59:00+07:00')), false);
    assert.equal(endDateReached(taskLate, cfg, Date.parse('2026-12-30T17:00:00+07:00')), true);
    assert.equal(endDateReached(taskLate, cfg, Date.parse('2026-12-31T09:00:00+07:00')), true);

    // Regression: day 08 used to evaluate "2026-12-01" >= "08/12/2026" as true!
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
  });

  it('verifySecret rejects empty, undefined, and mismatched keys', async () => {
    assert.equal(await verifySecret('undefined', undefined), false);
    assert.equal(await verifySecret('', ''), false);
    assert.equal(await verifySecret('abc', ''), false);
    assert.equal(await verifySecret('wrong-key', 'real-secret'), false);
    assert.equal(await verifySecret('real-secret', 'real-secret'), true);
  });
});

describe('Worker HTTP endpoints & scheduled logic', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = realFetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('/health, /admin/config, /admin/status, and /admin/session work securely', async () => {
    const STATE = createMemoryKV();
    const envNoKey = { STATE };
    const rHealth = await worker.fetch(new Request('https://w.example.workers.dev/health'), envNoKey);
    assert.equal(rHealth.status, 200);
    const health = await rHealth.json();
    assert.equal(health.ok, true);
    assert.equal(health.version, '0.12-test');

    const rNoSecret = await worker.fetch(
      new Request('https://w.example.workers.dev/admin/config', {
        method: 'POST',
        headers: { Authorization: 'Bearer undefined', 'Content-Type': 'application/json' },
        body: '{}',
      }),
      envNoKey
    );
    assert.equal(rNoSecret.status, 500);

    const env = { STATE, SYNC_KEY: 'super-sync-key' };
    const rBad = await worker.fetch(
      new Request('https://w.example.workers.dev/admin/config', {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong', 'Content-Type': 'application/json' },
        body: '{}',
      }),
      env
    );
    assert.equal(rBad.status, 401);

    const rSave1 = await worker.fetch(
      new Request('https://w.example.workers.dev/admin/config', {
        method: 'POST',
        headers: { Authorization: 'Bearer super-sync-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: { autoDone: true, closeOnEndDate: false, queue: [101], content: 'Done {{code}}' },
          credentials: { username: 'user@vnpt.vn', password: 'pw1', userId: '999', telegramToken: 'botX', telegramChatId: '12345' },
          webhookSecret: 'wh-secret',
          session: { token: 'tok-1', userId: '999' },
        }),
      }),
      env
    );
    assert.equal(rSave1.status, 200);
    const jSave1 = await rSave1.json();
    assert.equal(jSave1.sessionSaved, true);

    // Second save with empty password must keep previously stored password
    const rSave2 = await worker.fetch(
      new Request('https://w.example.workers.dev/admin/config', {
        method: 'POST',
        headers: { Authorization: 'Bearer super-sync-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: { percent: 98 },
          credentials: { username: '', password: '' },
        }),
      }),
      env
    );
    assert.equal(rSave2.status, 200);
    const savedCfg = JSON.parse(await STATE.get('config'));
    assert.equal(savedCfg.credentials.password, 'pw1');
    assert.equal(savedCfg.settings.percent, 98);
    assert.equal(savedCfg.webhookSecret, 'wh-secret');

    const rSess = await worker.fetch(
      new Request('https://w.example.workers.dev/admin/session', {
        method: 'POST',
        headers: { Authorization: 'Bearer super-sync-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'tok-2', userId: '999' }),
      }),
      env
    );
    assert.equal(rSess.status, 200);
    assert.equal(await STATE.get('cdsToken'), 'tok-2');

    const rStatus = await worker.fetch(
      new Request('https://w.example.workers.dev/admin/status', {
        headers: { Authorization: 'Bearer super-sync-key' },
      }),
      env
    );
    assert.equal(rStatus.status, 200);
    const status = await rStatus.json();
    assert.equal(status.hasToken, true);
    assert.equal(status.hasCredentials, true);
    assert.equal(status.hasWebhookSecret, true);
    assert.equal(status.queueCount, 1);
  });

  it('/telegram enforces secret_token, refreshes execution on wrong OTP, and completes login with user_id', async () => {
    const STATE = createMemoryKV({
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
    const env = { STATE, SYNC_KEY: 'sync-1' };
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
          data: { token: 'cds-new-token', user: { user_id: 4242, username: 'demo' } },
        });
      }
      throw new Error('Unexpected URL: ' + u);
    };

    // Wrong webhook secret must be rejected
    const rReject = await worker.fetch(
      new Request('https://w.example.workers.dev/telegram', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'wrong',
        },
        body: JSON.stringify({ message: { chat: { id: 555 }, text: '/login' } }),
      }),
      env
    );
    assert.equal(rReject.status, 401);

    // /login starts CAS flow and asks for OTP
    const rLogin = await worker.fetch(
      new Request('https://w.example.workers.dev/telegram', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'tg-sec-123',
        },
        body: JSON.stringify({ message: { chat: { id: 555 }, text: '/login' } }),
      }),
      env
    );
    assert.equal(rLogin.status, 200);
    const st1 = JSON.parse(await STATE.get('loginState'));
    assert.equal(st1.hidden.execution, 'exec-otp-1');

    // Wrong OTP updates execution in KV
    await worker.fetch(
      new Request('https://w.example.workers.dev/telegram', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'tg-sec-123',
        },
        body: JSON.stringify({ message: { chat: { id: 555 }, text: 'OTP 000000' } }),
      }),
      env
    );
    const st2 = JSON.parse(await STATE.get('loginState'));
    assert.equal(st2.hidden.execution, 'exec-otp-2');

    // Right OTP completes login and saves user_id 4242
    await worker.fetch(
      new Request('https://w.example.workers.dev/telegram', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'tg-sec-123',
        },
        body: JSON.stringify({ message: { chat: { id: 555 }, text: 'OTP 123456' } }),
      }),
      env
    );
    assert.equal(await STATE.get('cdsToken'), 'cds-new-token');
    assert.equal(await STATE.get('cdsUserId'), '4242');
    assert.equal(await STATE.get('loginState'), null);
    assert.ok(tgMessages.some((m) => m.includes('Đăng nhập CDS lại thành công')));
  });

  it('startLogin respects quietHours and cooldown when not forced', async () => {
    const STATE = createMemoryKV({
      config: JSON.stringify({
        settings: { quietHours: true },
        credentials: { username: 'demo@vnpt.vn', password: 'pw', telegramToken: 'b', telegramChatId: '1' },
      }),
    });
    const env = { STATE };
    const nightMs = Date.parse('2026-12-29T23:30:00+07:00');
    const rNight = await startLogin(env, JSON.parse(await STATE.get('config')), {
      force: false,
      nowMs: nightMs,
    });
    assert.equal(rNight.skipped, true);
    assert.equal(rNight.reason, 'quiet_hours');

    await STATE.put('loginCooldown', JSON.stringify({ at: Date.parse('2026-12-29T09:00:00+07:00') }));
    const rCool = await startLogin(env, JSON.parse(await STATE.get('config')), {
      force: false,
      nowMs: Date.parse('2026-12-29T09:15:00+07:00'),
    });
    assert.equal(rCool.skipped, true);
    assert.equal(rCool.reason, 'cooldown');
  });

  it('check retries 429, alerts 80%, dedups comment, completes task, runs autoNext, and rolls back on error', async () => {
    const STATE = createMemoryKV({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: {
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
    const env = { STATE };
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
      if (u.includes('GetTaskLog')) {
        return jsonResp({ success: true, data: [] });
      }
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

    const res = await check(env, { nowMs: Date.parse('2026-12-29T10:00:00+07:00') });
    assert.equal(res.count, 2);
    assert.equal(reportCalls, 2); // retried after 429
    assert.equal(addedComments, 0); // skipped duplicate comment
    assert.deepEqual(doneCalls, [101]);
    assert.deepEqual(doingCalls, [102]); // autoNext started task 102
    assert.ok(tgMessages.some((m) => m.includes('mốc 80%')));
    assert.ok(tgMessages.some((m) => m.includes('Tự chạy task tiếp theo: 000.102')));
    assert.ok(await STATE.get('done:101'));

    const updatedCfg = JSON.parse(await STATE.get('config'));
    assert.deepEqual(updatedCfg.settings.queue, [102]);
  });

  it('check auto-pauses at 98.5% when closeOnEndDate is enabled before due date', async () => {
    const STATE = createMemoryKV({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: {
          autoDone: true,
          closeOnEndDate: true,
          closeTime: '17:00',
          percent: 99,
          content: 'Done',
        },
        credentials: { telegramToken: 'bot', telegramChatId: '999' },
      }),
    });
    const env = { STATE };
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

    await check(env, { nowMs: Date.parse('2026-12-29T10:00:00+07:00') });
    assert.deepEqual(doingCalls, [201]);
    assert.deepEqual(doneCalls, []);
    assert.ok(tgMessages.some((m) => m.includes('tạm dừng bảo vệ')));
  });

  it('check does not permanently lock task when AddTaskComment fails', async () => {
    const STATE = createMemoryKV({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: { autoDone: true, closeOnEndDate: false, percent: 99, content: 'Done' },
        credentials: { telegramToken: 'bot', telegramChatId: '999' },
      }),
    });
    const env = { STATE };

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

    const res = await check(env, { nowMs: Date.parse('2026-12-29T10:00:00+07:00') });
    assert.equal(res.errors.length, 1);
    assert.equal(await STATE.get('done:301'), null);
  });

  it('/telegram commands /status, /start, /pause respond safely without accidental toggle', async () => {
    const STATE = createMemoryKV({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: { queue: [402] },
        credentials: { telegramToken: 'bot', telegramChatId: '555' },
      }),
    });
    const env = { STATE, SYNC_KEY: 's' };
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
      worker.fetch(
        new Request('https://w.example.workers.dev/telegram', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: { chat: { id: 555 }, text } }),
        }),
        env
      );

    await sendCmd('/status');
    await sendCmd('/start 000.401'); // already running -> MUST NOT toggle!
    await sendCmd('/start 000.402'); // paused -> MUST call DoingTask
    await sendCmd('/pause 000.401'); // running -> MUST call DoingTask

    assert.ok(tgMessages.some((m) => m.includes('000.401') && m.includes('[#1]')));
    assert.deepEqual(doingCalls, [402, 401]);
  });

  it('scheduled invokes check via ctx.waitUntil without crashing', async () => {
    const STATE = createMemoryKV({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({ settings: {}, credentials: {} }),
    });
    const ctx = makeCtx();
    globalThis.fetch = async (url) => {
      if (String(url).includes('GetReportTaskByUserCurrentFunc')) {
        return jsonResp({ success: true, data: { doing_assignee_task: [] } });
      }
      return jsonResp({ ok: true });
    };
    await worker.scheduled({}, { STATE }, ctx);
    await ctx.flush();
    const last = JSON.parse(await STATE.get('lastCheck'));
    assert.equal(last.count, 0);
  });

  it('uses Vercel relay cdsApiBase and X-Relay-Key across check, startLogin, completeLogin, and /admin/status', async () => {
    const STATE = createMemoryKV({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: {
          cdsApiBase: 'https://relay.example.vercel.app/api/cds',
          quietHours: false,
        },
        credentials: {
          username: 'demo@vnpt.vn',
          password: 'pw',
          telegramToken: 'bot',
          telegramChatId: '555',
        },
      }),
    });
    const env = { STATE, SYNC_KEY: 'relay-secret-1' };
    const seen = [];

    assert.equal(normalizeApiBase('https://relay.example.vercel.app/api/cds'), 'https://relay.example.vercel.app/api/cds/');
    assert.equal(resolveApiBase(env, JSON.parse(await STATE.get('config'))), 'https://relay.example.vercel.app/api/cds/');

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      const headers = new Headers(init.headers || {});
      seen.push({ url: u, relayKey: headers.get('x-relay-key') });

      if (u.startsWith('https://api.telegram.org/')) return jsonResp({ ok: true });
      if (u.includes('GetReportTaskByUserCurrentFunc')) {
        return jsonResp({ success: true, data: { doing_assignee_task: [] } });
      }
      if (u.includes('redirect-sso')) {
        return jsonResp({
          success: true,
          data: 'https://id.vnpt.com.vn/cas/login?service=https%3A%2F%2Fcds.hcmict.io',
        });
      }
      if (u.startsWith('https://id.vnpt.com.vn/cas/login')) {
        const body = String(init.body || '');
        if ((init.method || 'GET') === 'GET') {
          return htmlResp('<form action="/cas/login"><input name="username"><input name="password"><input name="execution" value="e1"><input name="_eventId" value="submit"></form>');
        }
        if (body.includes('username=')) {
          return htmlResp('<form action="/cas/login"><input name="validate_pass_otp"><input name="execution" value="e2"><input name="_eventId" value="submit"></form>');
        }
        return new Response('', {
          status: 302,
          headers: { Location: 'https://cds.hcmict.io?ticket=ST-RELAY' },
        });
      }
      if (u.includes('login-sso')) {
        return jsonResp({ success: true, data: { token: 'tok-relayed', user: { user_id: 777 } } });
      }
      throw new Error('Unexpected URL: ' + u);
    };

    await check(env);
    await startLogin(env, JSON.parse(await STATE.get('config')), { force: true });
    await completeLogin(env, JSON.parse(await STATE.get('config')), '123456');

    const relayHits = seen.filter((s) => s.url.startsWith('https://relay.example.vercel.app/api/cds/'));
    assert.equal(relayHits.length, 3);
    assert.ok(relayHits.every((h) => h.relayKey === 'relay-secret-1'));

    const statusResp = await worker.fetch(
      new Request('https://w.example.workers.dev/admin/status', {
        headers: { Authorization: 'Bearer relay-secret-1' },
      }),
      env
    );
    const statusJson = await statusResp.json();
    assert.equal(statusJson.usingRelay, true);
  });

  it('notifyNewTasks seeds silently then alerts on new tasks; autoStartNew runs state=new only when idle', async () => {
    const STATE = createMemoryKV({
      cdsToken: 'tok',
      cdsUserId: '777',
      config: JSON.stringify({
        settings: {
          notifyNewTasks: true,
          autoStartNew: true,
          autoNext: false,
        },
        credentials: { telegramToken: 'bot', telegramChatId: '555' },
      }),
    });
    const env = { STATE };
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

    // First check seeds knownTasks silently and MUST NOT auto-start paused task 501
    await check(env);
    assert.equal(tgMessages.length, 0);
    assert.deepEqual(doingCalls, []);

    // Second check sees new tasks 502 (due 05/01) and 503 (due 02/01) -> alerts both, starts 503 (earliest)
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
    await check(env);
    assert.ok(tgMessages.some((m) => m.includes('Có task mới được giao') && m.includes('000.502')));
    assert.ok(tgMessages.some((m) => m.includes('Có task mới được giao') && m.includes('000.503')));
    assert.deepEqual(doingCalls, [503]);

    // Third check with task 503 already running -> MUST NOT start task 502
    currentTasks = currentTasks.map((t) =>
      t.task_id === 503 ? { ...t, status_id: 2, running_flag: 1 } : t
    );
    await check(env);
    assert.deepEqual(doingCalls, [503]);
  });
});

describe('Vercel API Relay handlers', () => {
  const realFetch = globalThis.fetch;
  const realRelayKey = process.env.RELAY_KEY;
  const realSyncKey = process.env.SYNC_KEY;

  beforeEach(() => {
    delete process.env.RELAY_KEY;
    delete process.env.SYNC_KEY;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    if (realRelayKey !== undefined) process.env.RELAY_KEY = realRelayKey;
    else delete process.env.RELAY_KEY;
    if (realSyncKey !== undefined) process.env.SYNC_KEY = realSyncKey;
    else delete process.env.SYNC_KEY;
  });

  it('health endpoint returns ok and 0.12-test', async () => {
    const res = await relayHealthGet();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.service, 'cds-vercel-relay');
    assert.equal(data.version, '0.12-test');
  });

  it('cds relay enforces RELAY_KEY, blocks invalid paths, and forwards GET/POST properly', async () => {
    const r500 = await relayGet(new Request('https://relay.vercel.app/api/cds?__path=work/Task/GetTaskInfo'));
    assert.equal(r500.status, 500);

    process.env.RELAY_KEY = 'secret-relay';
    const r401 = await relayGet(
      new Request('https://relay.vercel.app/api/cds?__path=work/Task/GetTaskInfo', {
        headers: { 'x-relay-key': 'wrong' },
      })
    );
    assert.equal(r401.status, 401);

    const r400Traversal = await relayGet(
      new Request('https://relay.vercel.app/api/cds?__path=../evil', {
        headers: { 'x-relay-key': 'secret-relay' },
      })
    );
    assert.equal(r400Traversal.status, 400);

    const r400Url = await relayGet(
      new Request('https://relay.vercel.app/api/cds?__path=https://evil.test/x', {
        headers: { 'x-relay-key': 'secret-relay' },
      })
    );
    assert.equal(r400Url.status, 400);

    const captured = [];
    globalThis.fetch = async (url, init = {}) => {
      captured.push({
        url: String(url),
        method: init.method,
        body: init.body,
        auth: new Headers(init.headers).get('authorization'),
        apiKey: new Headers(init.headers).get('x-api-key'),
      });
      return jsonResp({ success: true, data: '1' });
    };

    const rGet = await relayGet(
      new Request('https://relay.vercel.app/api/cds?__path=work/TaskLog/GetTaskLog&taskId=123&t=456', {
        headers: {
          'x-relay-key': 'secret-relay',
          Authorization: 'Bearer mock-tok',
          'x-api-key': 'mock-api-key',
        },
      })
    );
    assert.equal(rGet.status, 200);
    assert.equal(captured[0].url, 'https://api_cds.hcmict.io/api/work/TaskLog/GetTaskLog?taskId=123&t=456');
    assert.equal(captured[0].method, 'GET');
    assert.equal(captured[0].auth, 'Bearer mock-tok');
    assert.equal(captured[0].apiKey, 'mock-api-key');

    const rPost = await relayPost(
      new Request('https://relay.vercel.app/api/cds/work/Task/DoingTask?t=789', {
        method: 'POST',
        headers: {
          'x-relay-key': 'secret-relay',
          Authorization: 'Bearer mock-tok',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ task_id: 123 }),
      })
    );
    assert.equal(rPost.status, 200);
    assert.equal(captured[1].url, 'https://api_cds.hcmict.io/api/work/Task/DoingTask?t=789');
    assert.equal(captured[1].method, 'POST');
    assert.equal(captured[1].body, '{"task_id":123}');
  });
});
