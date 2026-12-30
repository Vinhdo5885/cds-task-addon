const $ = (id) => document.getElementById(id);

let lastTasks = [];
let queueState = [];
let taskNotesState = {};
let openNoteIds = new Set();
let activeFilter = 'all';
let dirtyCloud = false;
let lastWorkerStatus = null;
let lastMonthlyStats = null;
let hasCdsSession = false;
let toastTimer = null;

const BSC_OPTIMAL_CLOSE_PCT = 95;
const BSC_MAX_CLOSE_PCT = 99;
const BSC_THEORETICAL_MAX = 1.0275;

const STATE_ORDER = { run: 0, pause: 1, new: 2, done: 3 };

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
  ));
}

function showToast(message, kind = 'info') {
  const el = $('toast');
  if (!el) return;
  el.textContent = message;
  el.className = `toast ${kind}`;
  el.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, kind === 'err' ? 7000 : 4000);
}

function switchTab(tabName) {
  document.querySelectorAll('nav button, section').forEach((x) => x.classList.remove('on'));
  const navBtn = document.querySelector(`nav button[data-tab="${tabName}"]`);
  const section = $('tab-' + tabName);
  if (navBtn) navBtn.classList.add('on');
  if (section) section.classList.add('on');
}

function openSettingsView(scrollTargetId = null) {
  $('mainView').hidden = true;
  $('settingsView').hidden = false;
  if (scrollTargetId) {
    const el = $(scrollTargetId);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function setPill(el, cls, label, title) {
  if (!el) return;
  el.className = `pill ${cls}`;
  el.innerHTML = `<i></i>${esc(label)}`;
  if (title !== undefined) el.title = title;
}

function updateHealthBar() {
  const s = settings();
  setPill(
    $('pillCds'),
    hasCdsSession ? 'ok' : 'warn',
    hasCdsSession ? 'CDS' : 'CDS (!)',
    hasCdsSession ? 'CDS: Sẵn sàng — bấm để tải lại task' : 'CDS: Chưa đăng nhập — bấm để mở CDS'
  );

  if (!s.workerUrl || !s.syncKey) {
    setPill($('pillWorker'), 'muted', 'Vercel', 'Vercel: Chưa kết nối — bấm để cấu hình');
  } else if (s.workerUrl.includes('.workers.dev')) {
    setPill($('pillWorker'), 'warn', 'URL cũ', 'Phát hiện URL Cloudflare Worker cũ');
  } else if (dirtyCloud) {
    setPill($('pillWorker'), 'warn', 'Chưa đồng bộ', 'Có thay đổi chưa đồng bộ lên Vercel');
  } else {
    setPill(
      $('pillWorker'),
      'ok',
      'Vercel',
      lastWorkerStatus ? 'Vercel Server: Online' : 'Vercel: Đã đồng bộ'
    );
  }

  const tgReady = Boolean((s.tgToken && s.tgChat) || lastWorkerStatus?.hasTelegram);
  setPill(
    $('pillTg'),
    tgReady ? 'ok' : 'warn',
    tgReady ? 'Telegram' : 'TG (!)',
    tgReady ? 'Telegram: Sẵn sàng' : 'Telegram: Chưa cấu hình'
  );

  const credsBadge = $('workerCredsBadge');
  if (credsBadge) credsBadge.hidden = !lastWorkerStatus?.hasCredentials;
  const tgBadge = $('workerTgBadge');
  if (tgBadge) tgBadge.hidden = !lastWorkerStatus?.hasTelegram;
}

function setDirty(flag) {
  dirtyCloud = flag;
  const banner = $('dirtyBanner');
  if (banner) {
    banner.hidden = !(flag && settings().workerUrl);
  }
  updateHealthBar();
}

function updateModeBadge() {
  const s = settings();
  const badge = $('modeBadge');
  if (!badge) return;
  badge.textContent = s.runMode === 'worker' && s.workerUrl ? 'VERCEL 24/7' : 'LOCAL';
}

function barToneClass(task) {
  if (task.state === 'done') return 'done';
  if (task.pct >= 95) return 'hot';
  if (task.pct >= 80) return 'warn';
  return '';
}

function stateBadge(state) {
  if (state === 'run') return { cls: 'run', label: '▶ Đang chạy' };
  if (state === 'done') return { cls: 'done', label: '✓ Hoàn thành' };
  if (state === 'new') return { cls: 'new', label: '🆕 Chưa bắt đầu' };
  return { cls: 'pause', label: '⏸ Tạm dừng' };
}

function settings() {
  return {
    runMode: $('runMode').value === 'worker' ? 'worker' : 'local',
    scanIntervalMinutes: Number($('scanIntervalMinutes').value) || 15,
    adaptiveScan: $('adaptiveScan').checked,
    bscOptimize: $('bscOptimize').checked,
    bscNotifyDaily: $('bscNotifyDaily').checked,
    bscNotifyTime: $('bscNotifyTime').value || '17:30',
    bscNotifyOnDone: $('bscNotifyOnDone').checked,
    autoSyncToken: $('autoSyncToken').checked,
    quietHours: $('quietHours').checked,
    autoDone: $('autoDone').checked,
    autoNext: $('autoNext').checked,
    autoStartNew: $('autoStartNew').checked,
    notifyNewTasks: $('notifyNewTasks').checked,
    casAutoFillEmail: $('casAutoFillEmail').checked,
    casAutoFocusOtp: $('casAutoFocusOtp').checked,
    queue: queueState,
    taskNotes: taskNotesState,
    percent: Math.min(100, Math.max(1, Number($('percent').value) || 99)),
    closeOnEndDate: $('closeOnEndDate').checked,
    closeTime: $('closeTime').value || '17:00',
    content: $('content').value.trim(),
    tgToken: $('tgToken').value.trim(),
    tgChat: $('tgChat').value.trim(),
    cdsUsername: $('cdsUsername').value.trim(),
    cdsPassword: $('cdsPassword').value,
    cdsUserId: $('cdsUserId').value.trim(),
    cdsApiKey: $('cdsApiKey').value.trim(),
    workerUrl: $('workerUrl').value.trim().replace(/\/+$/, ''),
    syncKey: $('syncKey').value.trim(),
  };
}

async function saveLocalSettings(markDirty = false) {
  const v = settings();
  await chrome.storage.local.set({ settings: v });
  updateModeBadge();
  if (markDirty) setDirty(true);
  else updateHealthBar();
  return v;
}

function pickSummaryTask(tasks) {
  if (!tasks.length) return null;
  return (
    tasks.find((y) => y.state === 'run') ||
    tasks.find((y) => y.state === 'pause') ||
    tasks.find((y) => y.state === 'new') ||
    tasks[0]
  );
}

function log(x, toastKind = null) {
  const text = typeof x === 'string' ? x : JSON.stringify(x, null, 2);
  $('log').textContent = text;
  $('status').innerHTML = '<i></i>' + new Date().toLocaleTimeString('vi-VN');

  if (x && typeof x === 'object') {
    if (Array.isArray(x.queue)) {
      queueState = x.queue.map(Number);
    }
    if (Array.isArray(x.tasks)) {
      hasCdsSession = true;
      updateHealthBar();
      const top = pickSummaryTask(x.tasks);
      const summary = $('taskSummary');
      if (top) {
        const badge = stateBadge(top.state);
        $('taskTitle').textContent = 'Task ' + top.code;
        const etaLabel = top.eta ? ` · ETA ${top.eta}` : '';
        $('taskMeta').textContent = `${badge.label} · ${top.used.toFixed(2)}/${top.planned} giờ${etaLabel}`;
        $('taskPct').textContent = top.pct + '%';
        const bar = $('taskBar');
        bar.style.width = Math.min(100, top.pct) + '%';
        bar.className = barToneClass(top);
        if (summary) summary.className = `summary state-${top.state}`;
      } else {
        $('taskTitle').textContent = 'Không có task đang làm';
        $('taskMeta').textContent = 'Chưa có task phù hợp trong danh sách';
        $('taskPct').textContent = '—';
        $('taskBar').style.width = '0%';
        $('taskBar').className = '';
        if (summary) summary.className = 'summary';
      }
      renderTasks(x.tasks);
    }
    if (x.ok === false && x.error) {
      showToast(x.error, 'err');
      return;
    }
    if (Array.isArray(x.warnings) && x.warnings.length) {
      showToast('Cảnh báo: ' + x.warnings.join('; '), 'err');
      return;
    }
  }

  if (toastKind) {
    showToast(text, toastKind);
  }
}

function updateFilterCounts() {
  const allCount = lastTasks.length;
  const runCount = lastTasks.filter((t) => t.state === 'run').length;
  const queueCount = lastTasks.filter((t) => queueState.includes(t.id) && t.state !== 'done').length;
  const doneCount = lastTasks.filter((t) => t.state === 'done').length;
  const labels = {
    all: `Tất cả (${allCount})`,
    run: `Đang chạy (${runCount})`,
    queue: `Hàng đợi (${queueCount})`,
    done: `Đã xong (${doneCount})`,
  };
  document.querySelectorAll('#taskFilters .filterBtn').forEach((btn) => {
    const key = btn.dataset.filter;
    btn.textContent = labels[key] || btn.textContent;
    btn.classList.toggle('on', key === activeFilter);
  });
}

function renderTasks(tasks) {
  lastTasks = (tasks || []).slice().sort((a, b) => {
    const oa = STATE_ORDER[a.state] ?? 9;
    const ob = STATE_ORDER[b.state] ?? 9;
    if (oa !== ob) return oa - ob;
    return Number(b.id) - Number(a.id);
  });
  updateFilterCounts();
  const q = queueState;
  const filtered = lastTasks.filter((t) => {
    if (activeFilter === 'run') return t.state === 'run';
    if (activeFilter === 'queue') return q.includes(t.id) && t.state !== 'done';
    if (activeFilter === 'done') return t.state === 'done';
    return true;
  });

  const html = filtered
    .map((t) => {
      const isDone = t.state === 'done';
      const i = isDone ? -1 : q.indexOf(t.id);
      const badge = stateBadge(t.state);
      const endPart = t.scheduleEnd ? ` · Hạn ${esc(t.scheduleEnd)}` : '';
      const etaPart = !isDone && t.eta ? `<div class="taskMetaLine eta">ETA: ${esc(t.eta)}</div>` : '';
      const hasNote = Boolean((taskNotesState[String(t.id)] || '').trim());
      const noteOpen = openNoteIds.has(t.id);
      const noteValue = esc(taskNotesState[String(t.id)] || '');
      const tone = barToneClass(t);
      const moveRow =
        i >= 0
          ? `<div class="miniRow">
               <button class="iconBtn" data-up="${t.id}" title="Đẩy lên trong hàng đợi" aria-label="Đẩy lên" ${i === 0 ? 'disabled' : ''}>↑</button>
               <button class="iconBtn" data-down="${t.id}" title="Đẩy xuống trong hàng đợi" aria-label="Đẩy xuống" ${i === q.length - 1 ? 'disabled' : ''}>↓</button>
             </div>`
          : '';
      const actionBtns = isDone
        ? `<button class="iconBtn iconDone" disabled title="Đã hoàn thành" aria-label="Đã hoàn thành">✓</button>`
        : `<button class="iconBtn ${t.state === 'run' ? 'iconPause' : 'iconStart'}" data-toggle="${t.id}" title="${t.state === 'run' ? 'Tạm dừng task' : 'Chạy task'}" aria-label="${t.state === 'run' ? 'Tạm dừng task' : 'Chạy task'}">${t.state === 'run' ? '⏸' : '▶'}</button>
           <button class="iconBtn iconClose" data-done="${t.id}" data-code="${esc(t.code)}" data-pct="${t.pct}" title="Ghi nội dung &amp; báo hoàn thành task" aria-label="Đóng task">✓</button>
           <button class="iconBtn" data-note-toggle="${t.id}" title="Ghi chú hoàn thành riêng" aria-label="Ghi chú riêng">${hasNote ? '✎*' : '✎'}</button>`;

      return `<div class="taskCard state-${t.state}">
        <div class="taskRow">
          <input type="checkbox" data-q="${t.id}" ${i >= 0 ? 'checked' : ''} ${isDone ? 'disabled' : ''} aria-label="Đưa vào hàng đợi">
          <div style="min-width:0">
            <div class="taskTitleRow">
              <strong>${esc(t.code)} ${i >= 0 ? `<span class="q">#${i + 1}</span>` : ''}</strong>
              <span class="statusTag ${badge.cls}">${badge.label}</span>
            </div>
            <div class="taskName" title="${esc(t.name || '')}">${esc(t.name || '')}</div>
            <div class="taskMetaLine">${t.pct}% · ${t.used.toFixed(2)}/${t.planned}h${endPart}</div>
            ${etaPart}
            <div class="miniProgress"><i class="${tone}" style="width:${Math.min(100, Math.max(0, t.pct))}%"></i></div>
          </div>
          <div class="taskActions">
            <div class="miniRow">
              ${actionBtns}
            </div>
            ${moveRow}
          </div>
        </div>
        ${
          !isDone && noteOpen
            ? `<div class="noteEditor">
                <textarea data-note-input="${t.id}" placeholder="Ghi chú riêng cho ${esc(t.code)} (để trống sẽ dùng nội dung mặc định)">${noteValue}</textarea>
                <div class="row">
                  <button class="miniBtn primary" data-note-save="${t.id}">Lưu ghi chú</button>
                </div>
              </div>`
            : ''
        }
      </div>`;
    })
    .join('');

  const emptyMsg =
    activeFilter === 'run'
      ? 'Không có task nào đang chạy.'
      : activeFilter === 'queue'
        ? 'Chưa có task nào trong hàng đợi.'
        : activeFilter === 'done'
          ? 'Chưa có task nào đã hoàn thành.'
          : 'Chưa có task đang làm.';
  $('taskList').innerHTML = html || `<p class="note">${emptyMsg}</p>`;
  updateBscOptimizeUI();

  document.querySelectorAll('[data-q]').forEach((checkbox) => {
    checkbox.onchange = async () => {
      const id = Number(checkbox.dataset.q);
      if (checkbox.checked && !queueState.includes(id)) queueState.push(id);
      if (!checkbox.checked) queueState = queueState.filter((x) => x !== id);
      await saveLocalSettings(true);
      renderTasks(lastTasks);
      showToast('Hàng đợi: ' + (queueState.length ? queueState.join(', ') : 'trống'), 'ok');
    };
  });

  document.querySelectorAll('[data-up]').forEach((btn) => {
    btn.onclick = async () => {
      const id = Number(btn.dataset.up);
      const idx = queueState.indexOf(id);
      if (idx > 0) {
        [queueState[idx - 1], queueState[idx]] = [queueState[idx], queueState[idx - 1]];
        await saveLocalSettings(true);
        renderTasks(lastTasks);
      }
    };
  });

  document.querySelectorAll('[data-down]').forEach((btn) => {
    btn.onclick = async () => {
      const id = Number(btn.dataset.down);
      const idx = queueState.indexOf(id);
      if (idx >= 0 && idx < queueState.length - 1) {
        [queueState[idx], queueState[idx + 1]] = [queueState[idx + 1], queueState[idx]];
        await saveLocalSettings(true);
        renderTasks(lastTasks);
      }
    };
  });

  document.querySelectorAll('[data-note-toggle]').forEach((btn) => {
    btn.onclick = () => {
      const id = Number(btn.dataset.noteToggle);
      if (openNoteIds.has(id)) openNoteIds.delete(id);
      else openNoteIds.add(id);
      renderTasks(lastTasks);
    };
  });

  document.querySelectorAll('[data-note-save]').forEach((btn) => {
    btn.onclick = async () => {
      const id = Number(btn.dataset.noteSave);
      const input = document.querySelector(`[data-note-input="${id}"]`);
      const text = input ? input.value.trim() : '';
      if (text) taskNotesState[String(id)] = text;
      else delete taskNotesState[String(id)];
      await saveLocalSettings(true);
      openNoteIds.delete(id);
      renderTasks(lastTasks);
      showToast(text ? 'Đã lưu ghi chú riêng cho task.' : 'Đã xóa ghi chú riêng (dùng mặc định).', 'ok');
    };
  });

  document.querySelectorAll('[data-toggle]').forEach((btn) => {
    btn.onclick = async () => {
      await saveLocalSettings(false);
      btn.disabled = true;
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'TOGGLE_TASK',
          id: Number(btn.dataset.toggle),
        });
        log(res);
        if (res?.ok) {
          showToast(res.action === 'pause' ? 'Đã dừng task.' : 'Đã chạy task.', 'ok');
        }
        const refreshed = await chrome.runtime.sendMessage({ type: 'CHECK_NOW', readOnly: true });
        log(refreshed);
      } catch (e) {
        showToast('Lỗi thao tác task: ' + e.message, 'err');
      } finally {
        btn.disabled = false;
      }
    };
  });

  document.querySelectorAll('[data-done]').forEach((btn) => {
    btn.onclick = async () => {
      const id = Number(btn.dataset.done);
      const code = btn.dataset.code || String(id);
      const pct = btn.dataset.pct || '0';
      if (!confirm(`Ghi nội dung và báo hoàn thành task ${code} (${pct}%)?`)) {
        return;
      }
      await saveLocalSettings(false);
      btn.disabled = true;
      try {
        const res = await chrome.runtime.sendMessage({ type: 'DONE_TASK', id });
        log(res);
        if (res?.ok) {
          showToast(`Đã báo hoàn thành task ${code}.`, 'ok');
          const refreshed = await chrome.runtime.sendMessage({ type: 'CHECK_NOW', readOnly: true });
          log(refreshed);
          loadMonthlyStats(true).catch(() => {});
        }
      } catch (e) {
        showToast('Lỗi đóng task: ' + e.message, 'err');
      } finally {
        btn.disabled = false;
      }
    };
  });
}

function generateWebhookSecret() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function getCurrentSession() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_SESSION' });
    const session = res?.ok ? res.session : null;
    hasCdsSession = Boolean(session?.token);
    updateHealthBar();
    return session;
  } catch {
    return null;
  }
}

async function ensureWebhookSecret() {
  const stored = await chrome.storage.local.get('webhookSecret');
  if (stored.webhookSecret) return stored.webhookSecret;
  const fresh = generateWebhookSecret();
  await chrome.storage.local.set({ webhookSecret: fresh });
  return fresh;
}

async function syncToCloud(options = {}) {
  const { includeWebhookSecret = false } = options;
  const v = await saveLocalSettings(false);
  if (!v.workerUrl) {
    showToast('Chưa nhập Vercel Server URL trong Cấu hình.', 'err');
    return false;
  }
  if (!v.syncKey) {
    showToast('Chưa nhập Sync key trong Cấu hình.', 'err');
    return false;
  }

  const session = await getCurrentSession();
  const payload = {
    settings: {
      runMode: v.runMode,
      scanIntervalMinutes: v.scanIntervalMinutes,
      adaptiveScan: v.adaptiveScan,
      bscOptimize: v.bscOptimize,
      bscNotifyDaily: v.bscNotifyDaily,
      bscNotifyTime: v.bscNotifyTime,
      bscNotifyOnDone: v.bscNotifyOnDone,
      quietHours: v.quietHours,
      autoDone: v.autoDone,
      autoNext: v.autoNext,
      autoStartNew: v.autoStartNew,
      notifyNewTasks: v.notifyNewTasks,
      queue: v.queue,
      taskNotes: v.taskNotes,
      percent: v.percent,
      closeOnEndDate: v.closeOnEndDate,
      closeTime: v.closeTime,
      content: v.content,
      tgChat: v.tgChat,
    },
    credentials: {
      username: v.cdsUsername,
      password: v.cdsPassword,
      userId: v.cdsUserId || session?.userId || '',
      apiKey: v.cdsApiKey,
      telegramToken: v.tgToken,
      telegramChatId: v.tgChat,
    },
  };

  if (includeWebhookSecret) {
    payload.webhookSecret = await ensureWebhookSecret();
  }
  if (session?.token) {
    payload.session = {
      token: session.token,
      userId: session.userId || v.cdsUserId || '',
    };
  }

  try {
    const r = await fetch(`${v.workerUrl}/admin/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + v.syncKey,
      },
      body: JSON.stringify(payload),
    });
    const text = await r.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }

    if (!r.ok || (parsed && parsed.ok === false)) {
      const errMsg = parsed?.error || `HTTP ${r.status}: ${text.slice(0, 120)}`;
      log('Lỗi đồng bộ: ' + errMsg, 'err');
      $('cloudMeta').textContent = 'Đồng bộ lỗi: ' + errMsg;
      return false;
    }

    const nowText = new Date().toLocaleTimeString('vi-VN');
    await chrome.storage.local.set({ lastCloudSyncAt: Date.now() });
    setDirty(false);
    const sessionNote = parsed?.sessionSaved ? ' (kèm phiên CDS)' : '';
    $('cloudMeta').textContent = `Đã đồng bộ lúc ${nowText}${sessionNote}`;
    log(`Đã đồng bộ lên Vercel thành công${sessionNote}.`, 'ok');
    return true;
  } catch (e) {
    log('Lỗi đồng bộ: ' + e.message, 'err');
    $('cloudMeta').textContent = 'Không kết nối được Vercel Server';
    return false;
  }
}

function renderCloudStatus(status) {
  lastWorkerStatus = status;
  updateHealthBar();
  const details = $('cloudDetails');
  if (!details) return;
  const rows = [
    ['Phiên bản Server', status.version || '—'],
    ['Lưu trữ Blob', status.blobConfigured ? 'Private Blob ✅' : 'Chưa gắn Blob ⚠'],
    ['Chu kỳ quét', status.scanIntervalMinutes ? `${status.scanIntervalMinutes} phút${status.adaptiveScan ? ' (tự tăng tốc ≥85%)' : ''}` : '—'],
    ['Tối ưu BSC tự động', status.bscOptimize !== false ? `Bật (đóng ${status.effectiveTargetPct || 95}%)` : 'Tắt'],
    ['Báo cáo BSC ngày', status.bscNotifyDaily ? `Bật (${status.bscNotifyTime || '17:30'})` : 'Tắt'],
    ['Nhịp lịch Vercel', status.scheduleCadence ? `${status.scheduleCadence}/lần (trigger)` : '—'],
    ['Phiên CDS (Token)', status.hasToken ? 'Đã có ✅' : 'Chưa có ⚠'],
    ['CDS User ID', status.hasUserId ? 'Đã có ✅' : 'Chưa có ⚠'],
    ['Tài khoản CAS', status.hasCredentials ? 'Đã cấu hình ✅' : 'Thiếu ⚠'],
    ['Telegram Bot/Chat', status.hasTelegram ? 'Đã cấu hình ✅' : 'Thiếu ⚠'],
    ['Webhook secret', status.hasWebhookSecret ? 'Đã bảo vệ ✅' : 'Chưa bật'],
    ['Trạng thái đăng nhập', status.loginStage || 'idle'],
    ['Tự đóng task', status.autoDone ? (status.closeOnEndDate ? 'Bật (chờ hạn)' : 'Bật (đóng ngay)') : 'Tắt'],
    ['Hàng đợi', `${status.queueCount ?? 0} task`],
    [
      'Quét gần nhất',
      status.lastCheck?.at
        ? `${new Date(status.lastCheck.at).toLocaleString('vi-VN')} (${status.lastCheck.count} task)`
        : 'Chưa ghi nhận',
    ],
  ];
  details.innerHTML = rows
    .map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`)
    .join('');
  details.hidden = false;
}

async function testWorker(silent = false) {
  const v = await saveLocalSettings(false);
  if (!v.workerUrl) {
    if (!silent) showToast('Chưa nhập Vercel Server URL trong Cấu hình.', 'err');
    return;
  }
  const btn = $('testCloud');
  if (!silent) btn.disabled = true;
  try {
    const r = await fetch(`${v.workerUrl}/health`);
    const text = await r.text();
    if (!r.ok) {
      if (!silent) log(`Vercel Server HTTP ${r.status}: ${text.slice(0, 120)}`, 'err');
      $('cloudMeta').textContent = `Server lỗi HTTP ${r.status}`;
      return;
    }
    const health = JSON.parse(text);
    $('cloudMeta').textContent = `Vercel online (${health.version || '?'})`;

    if (v.syncKey) {
      const sr = await fetch(`${v.workerUrl}/admin/status`, {
        headers: { Authorization: 'Bearer ' + v.syncKey },
      });
      if (sr.ok) {
        const status = await sr.json();
        renderCloudStatus(status);
        if (!silent) {
          log(status, null);
          showToast(`Vercel online (${status.version}), ${status.hasToken ? 'đã có phiên CDS' : 'chưa có phiên CDS'}.`, 'ok');
        }
        return;
      }
      if (!silent) {
        const errText = await sr.text();
        showToast(`Health OK, nhưng /admin/status lỗi HTTP ${sr.status}: ${errText.slice(0, 80)}`, 'err');
      }
      return;
    }

    if (!silent) log(health, 'ok');
  } catch (e) {
    $('cloudMeta').textContent = 'Không kết nối được Vercel Server';
    if (!silent) log('Lỗi Vercel Server: ' + e.message, 'err');
  } finally {
    if (!silent) btn.disabled = false;
  }
}

async function runServerCheckNow() {
  const v = await saveLocalSettings(false);
  if (!v.workerUrl || !v.syncKey) {
    showToast('Chưa cấu hình Vercel Server URL hoặc Sync key.', 'err');
    return;
  }
  const btn = $('runServerCheck');
  btn.disabled = true;
  try {
    const r = await fetch(`${v.workerUrl}/admin/check`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + v.syncKey },
    });
    const text = await r.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    if (!r.ok || (data && data.ok === false)) {
      const msg = data?.error || `HTTP ${r.status}: ${text.slice(0, 120)}`;
      log('Quét thử trên Vercel lỗi: ' + msg, 'err');
      return;
    }
    const warnNote = data?.errors?.length ? ` · cảnh báo: ${data.errors.join('; ')}` : '';
    log(data, null);
    showToast(
      `Vercel đã quét ${data?.count ?? 0} task thành công${warnNote}.`,
      data?.errors?.length ? 'err' : 'ok'
    );
    await testWorker(true);
  } catch (e) {
    log('Lỗi gọi /admin/check: ' + e.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

function defaultMonthValue() {
  const vn = new Date(Date.now() + 7 * 3600 * 1000);
  const y = vn.getUTCFullYear();
  const m = String(vn.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function shiftMonthValue(ym, delta) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
  const base = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)) : new Date(Date.now() + 7 * 3600 * 1000);
  base.setUTCMonth(base.getUTCMonth() + delta);
  return `${base.getUTCFullYear()}-${String(base.getUTCMonth() + 1).padStart(2, '0')}`;
}

function updateBscOptimizeUI() {
  const enabled = $('bscOptimize')?.checked !== false;
  const badge = $('bscOptBadge');
  const hint = $('bscOptHint');
  if (!badge || !hint) return;

  if (!enabled) {
    const manualPct = Number($('percent')?.value) || 99;
    badge.textContent = `Thủ công (${manualPct}%)`;
    badge.className = 'inlineBadge warn';
    hint.hidden = true;
    return;
  }

  const h = lastMonthlyStats?.hours || {};
  const doneActual = Number(h.actual) || 0;
  const standard = Number(h.standard) || 0;
  const openPlannedSum = (lastTasks || [])
    .filter((t) => t && t.state !== 'done' && Number(t.planned) > 0)
    .reduce((sum, t) => sum + Number(t.planned), 0);
  const target75 = standard * 0.75;

  let pct = BSC_OPTIMAL_CLOSE_PCT;
  let reason = 'max_efficiency';
  if (
    standard > 0 &&
    openPlannedSum > 0 &&
    doneActual + (BSC_OPTIMAL_CLOSE_PCT / 100) * openPlannedSum < target75
  ) {
    const needed = Math.ceil(((target75 - doneActual) / openPlannedSum) * 1000) / 10;
    pct = Math.min(BSC_MAX_CLOSE_PCT, Math.max(BSC_OPTIMAL_CLOSE_PCT, needed));
    reason = 'protect_75';
  }

  const isWorkerMode = settings().runMode === 'worker';
  if (reason === 'protect_75') {
    badge.textContent = `Đóng ${pct}%`;
    badge.className = 'inlineBadge warn';
    hint.textContent = `Tự nâng ngưỡng lên ${pct}% để giữ ≥75% quỹ chuẩn (${target75.toFixed(1)}h).`;
  } else if (isWorkerMode) {
    badge.textContent = 'Đóng ~94.1%';
    badge.className = 'inlineBadge ok';
    hint.textContent = `Trần BSC ${BSC_THEORETICAL_MAX} · Bù nhịp 15p để ăn trọn 105% Hiệu suất · Đóng sớm ăn ×1.1 Tiến độ.`;
  } else {
    badge.textContent = `Đóng ${pct}%`;
    badge.className = 'inlineBadge ok';
    hint.textContent = `Trần BSC ${BSC_THEORETICAL_MAX} · Đóng sớm trước hạn ăn ×1.1 · Tự chạy task ưu tiên.`;
  }
  hint.hidden = false;
}

function renderMonthlyStats(data) {
  lastMonthlyStats = data;
  const h = data.hours || {};
  const b = data.bsc || {};
  const s = data.summary || {};

  $('statsTitle').textContent = `THÁNG ${data.month || '—'}`;
  $('statsMeta').textContent = `Chi tiết tháng ${data.month || '—'} · ${s.done || 0}/${s.total || 0} việc xong`;
  $('statsBscScore').textContent =
    b.score !== null && b.score !== undefined ? Number(b.score).toFixed(3) : '—';

  $('statsActualH').textContent = `${Number(h.actual || 0).toFixed(2)}/${Number(h.standard || 0).toFixed(0)}h`;
  $('statsActualH2').textContent = `${Number(h.actual || 0).toFixed(2)}h`;
  $('statsSchedH').textContent = `${Number(h.schedule || 0).toFixed(2)}h`;
  $('statsStdH').textContent = `${Number(h.standard || 0).toFixed(0)}h`;

  const stdPct = Number(h.pctStandard || 0);
  const stdBadge = $('statsStdPct');
  stdBadge.textContent = `${stdPct.toFixed(1)}%`;
  stdBadge.className = `inlineBadge ${stdPct >= 75 ? 'ok' : 'warn'}`;

  const bar = $('statsStdBar');
  bar.style.width = Math.min(100, Math.max(0, stdPct)) + '%';
  bar.className = stdPct >= 100 ? 'hot' : stdPct >= 75 ? 'done' : 'warn';

  const note75 = $('stats75Note');
  if (h.standard > 0 && h.missingFor75 > 0) {
    note75.textContent = `⚠ Dưới mốc 75% quỹ chuẩn (${(h.standard * 0.75).toFixed(1)}h). Cần thêm ${Number(h.missingFor75).toFixed(2)}h để tính đầy đủ điểm Hiệu suất BSC.`;
    note75.hidden = false;
  } else {
    note75.hidden = true;
  }

  $('statsDone').textContent = `${s.done || 0}/${s.total || 0}`;
  $('statsEarly').textContent = String(s.early || 0);
  $('statsOntime').textContent = String(s.ontime || 0);
  $('statsLate').textContent = `${s.late || 0} / ${data.overdueCount || 0}`;

  const bscBadge = $('statsBscPct');
  if (b.score !== null && b.score !== undefined) {
    bscBadge.textContent = `${Number(b.pct ?? b.score * 100).toFixed(2)}%`;
    bscBadge.className = `inlineBadge ${Number(b.score) >= 1 ? 'ok' : 'warn'}`;
  } else {
    bscBadge.textContent = 'Chưa có';
    bscBadge.className = 'inlineBadge warn';
  }

  const list = $('statsBscList');
  const details = Array.isArray(b.details) ? b.details : [];
  if (!details.length) {
    list.innerHTML = '<p class="note">Chưa có chi tiết điểm BSC cho tháng này.</p>';
    return;
  }
  list.innerHTML = details
    .map((d) => {
      const tlht = Number(d.tlht || 0);
      const tone = tlht >= 100 ? 'done' : tlht >= 75 ? '' : 'warn';
      const formulaHtml = d.formula
        ? `<details class="bscFormula"><summary>Công thức tính</summary><p>${esc(d.formula)}</p></details>`
        : '';
      return `<div class="bscItem">
        <div class="bscTop">
          <strong>${esc(d.stt ? d.stt + '. ' : '')}${esc(d.fieldName)}</strong>
          <span>${tlht.toFixed(2)}% · ${Number(d.result || 0).toFixed(4)}</span>
        </div>
        <div class="miniProgress"><i class="${tone}" style="width:${Math.min(100, Math.max(0, tlht))}%"></i></div>
        ${formulaHtml}
      </div>`;
    })
    .join('');
  updateBscOptimizeUI();
}

async function loadMonthlyStats(silent = false) {
  const monthInput = $('statsMonth');
  if (!monthInput.value) monthInput.value = defaultMonthValue();
  const monthVal = monthInput.value;
  const btn = $('refreshStats');
  if (!silent) btn.disabled = true;
  try {
    const v = settings();
    let data = null;

    if (hasCdsSession) {
      const res = await chrome.runtime.sendMessage({ type: 'GET_MONTHLY_STATS', month: monthVal });
      if (res?.ok) data = res;
    }

    if (!data && v.workerUrl && v.syncKey && !v.workerUrl.includes('.workers.dev')) {
      const r = await fetch(`${v.workerUrl}/admin/bsc?month=${encodeURIComponent(monthVal)}`, {
        headers: { Authorization: 'Bearer ' + v.syncKey },
      });
      const json = await r.json().catch(() => ({}));
      if (r.ok && json.ok) data = json;
      else if (!silent) throw new Error(json.error || `HTTP ${r.status}`);
    }

    if (!data) {
      throw new Error('Chưa có phiên CDS hoặc chưa kết nối Vercel Server.');
    }

    renderMonthlyStats(data);
    if (!silent) showToast(`Đã tải thống kê tháng ${data.month}.`, 'ok');
  } catch (e) {
    if (!silent) showToast('Lỗi tải thống kê: ' + e.message, 'err');
  } finally {
    if (!silent) btn.disabled = false;
  }
}

async function sendBscTelegramNow() {
  const monthVal = $('statsMonth').value || defaultMonthValue();
  const btn = $('sendBscTelegram');
  btn.disabled = true;
  try {
    const v = await saveLocalSettings(false);
    if (v.workerUrl && v.syncKey && !v.workerUrl.includes('.workers.dev')) {
      const r = await fetch(`${v.workerUrl}/admin/bsc-notify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + v.syncKey,
        },
        body: JSON.stringify({ month: monthVal }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        throw new Error(j.error || `HTTP ${r.status}`);
      }
      if (j.stats) renderMonthlyStats(j.stats);
      showToast(`Đã gửi báo cáo Giờ & BSC tháng ${j.stats?.month || monthVal} lên Telegram.`, 'ok');
      return;
    }
    const res = await chrome.runtime.sendMessage({ type: 'SEND_BSC_TELEGRAM', month: monthVal });
    if (!res?.ok) throw new Error(res?.error || 'Không gửi được Telegram.');
    if (res.stats) renderMonthlyStats(res.stats);
    showToast(`Đã gửi báo cáo Giờ & BSC tháng ${res.stats?.month || monthVal} lên Telegram.`, 'ok');
  } catch (e) {
    showToast('Gửi Telegram lỗi: ' + e.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

async function load() {
  const s = await chrome.storage.local.get(['settings', 'lastCloudSyncAt']);
  const v = s.settings || {};
  $('runMode').value = v.runMode === 'worker' ? 'worker' : 'local';
  $('scanIntervalMinutes').value = String([15, 60, 180, 300].includes(Number(v.scanIntervalMinutes)) ? Number(v.scanIntervalMinutes) : 15);
  $('adaptiveScan').checked = v.adaptiveScan !== false;
  $('bscOptimize').checked = v.bscOptimize !== false;
  $('bscNotifyDaily').checked = v.bscNotifyDaily !== false;
  $('bscNotifyTime').value = v.bscNotifyTime || '17:30';
  $('bscNotifyOnDone').checked = v.bscNotifyOnDone !== false;
  $('statsMonth').value = defaultMonthValue();
  $('autoSyncToken').checked = v.autoSyncToken !== false;
  $('quietHours').checked = v.quietHours !== false;
  $('autoDone').checked = Boolean(v.autoDone);
  $('autoNext').checked = Boolean(v.autoNext);
  $('autoStartNew').checked = Boolean(v.autoStartNew);
  $('notifyNewTasks').checked = v.notifyNewTasks !== false;
  $('casAutoFillEmail').checked = v.casAutoFillEmail !== false;
  $('casAutoFocusOtp').checked = v.casAutoFocusOtp !== false;
  queueState = Array.isArray(v.queue) ? v.queue.map(Number) : [];
  taskNotesState = v.taskNotes && typeof v.taskNotes === 'object' ? { ...v.taskNotes } : {};
  $('percent').value = v.percent || 99;
  $('closeOnEndDate').checked = Boolean(v.closeOnEndDate);
  $('closeTime').value = v.closeTime || '17:00';
  $('content').value = v.content || '';
  $('tgToken').value = v.tgToken || '';
  $('tgChat').value = v.tgChat || '';
  $('cdsUsername').value = v.cdsUsername || '';
  $('cdsPassword').value = v.cdsPassword || '';
  $('cdsUserId').value = v.cdsUserId || '';
  $('cdsApiKey').value = v.cdsApiKey || '';
  $('workerUrl').value = v.workerUrl || '';
  $('syncKey').value = v.syncKey || '';
  if (s.lastCloudSyncAt) {
    $('cloudMeta').textContent = 'Đồng bộ gần nhất: ' + new Date(s.lastCloudSyncAt).toLocaleString('vi-VN');
  }
  updateModeBadge();
  updateBscOptimizeUI();
  await getCurrentSession();
  updateHealthBar();
  if (v.workerUrl && v.workerUrl.includes('.workers.dev')) {
    showToast('Phát hiện URL Cloudflare Worker cũ. Vui lòng đổi sang URL Vercel mới trong Cấu hình ⚙.', 'err');
  } else if (v.workerUrl && v.syncKey) {
    testWorker(true).catch(() => {});
  }
  if (hasCdsSession) {
    checkTasksNow(true).catch(() => {});
  }
  if (hasCdsSession || (v.workerUrl && v.syncKey && !v.workerUrl.includes('.workers.dev'))) {
    loadMonthlyStats(true).catch(() => {});
  }
}

document.querySelectorAll('nav button').forEach((b) => {
  b.onclick = () => switchTab(b.dataset.tab);
});

$('refreshStats').onclick = () => loadMonthlyStats(false);
$('statsMonth').onchange = () => loadMonthlyStats(false);
$('prevMonth').onclick = () => {
  $('statsMonth').value = shiftMonthValue($('statsMonth').value || defaultMonthValue(), -1);
  loadMonthlyStats(false);
};
$('nextMonth').onclick = () => {
  $('statsMonth').value = shiftMonthValue($('statsMonth').value || defaultMonthValue(), 1);
  loadMonthlyStats(false);
};
$('bscOptimize').onchange = async () => {
  await saveLocalSettings(true);
  updateBscOptimizeUI();
  showToast(
    $('bscOptimize').checked
      ? 'Đã bật Tối ưu BSC tự động (nhớ đồng bộ Vercel nếu chạy 24/7).'
      : 'Đã tắt Tối ưu BSC tự động (dùng cấu hình thủ công).',
    'ok'
  );
};
$('sendBscTelegram').onclick = () => sendBscTelegramNow();

document.querySelectorAll('#taskFilters .filterBtn').forEach((btn) => {
  btn.onclick = () => {
    activeFilter = btn.dataset.filter;
    renderTasks(lastTasks);
  };
});

document.querySelectorAll('.eyeBtn').forEach((btn) => {
  btn.onclick = () => {
    const input = $(btn.dataset.eye);
    if (!input) return;
    const isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';
    btn.textContent = isPassword ? '🙈' : '👁';
  };
});

$('pillCds').onclick = async () => {
  const session = await getCurrentSession();
  if (session?.token) {
    switchTab('task');
    $('checkNow').click();
  } else {
    chrome.tabs?.create({ url: 'https://cds.hcmict.io/' });
  }
};

$('pillWorker').onclick = () => {
  const v = settings();
  if (!v.workerUrl || !v.syncKey) openSettingsView('cardWorker');
  else switchTab('cloud');
};

$('pillTg').onclick = () => {
  openSettingsView('cardTelegram');
};

$('openSettings').onclick = () => openSettingsView();

$('closeSettings').onclick = () => {
  $('settingsView').hidden = true;
  $('mainView').hidden = false;
};

$('saveSettings').onclick = async () => {
  await saveLocalSettings(true);
  $('closeSettings').click();
  showToast('Đã lưu cấu hình.', 'ok');
};

$('saveSync').onclick = async () => {
  const btn = $('saveSync');
  btn.disabled = true;
  try {
    const ok = await syncToCloud();
    if (ok) {
      $('closeSettings').click();
    }
  } finally {
    btn.disabled = false;
  }
};

$('testTelegram').onclick = async () => {
  const v = settings();
  if (!v.tgToken || !v.tgChat) {
    showToast('Vui lòng nhập đủ Bot token và Chat ID trước khi test.', 'err');
    return;
  }
  const btn = $('testTelegram');
  btn.disabled = true;
  try {
    const r = await fetch(`https://api.telegram.org/bot${v.tgToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: v.tgChat,
        text: `✅ CDS Task 0.12-test: kết nối Telegram thành công (${new Date().toLocaleTimeString('vi-VN')}).`,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) {
      showToast('Đã gửi tin nhắn test Telegram thành công.', 'ok');
    } else {
      showToast('Gửi test Telegram lỗi: ' + (j.description || 'HTTP ' + r.status), 'err');
    }
  } catch (e) {
    showToast('Gửi test Telegram lỗi: ' + e.message, 'err');
  } finally {
    btn.disabled = false;
  }
};

$('autoNext').onchange = async () => {
  await saveLocalSettings(true);
  showToast(
    $('autoNext').checked
      ? 'Đã bật tự chạy task tiếp theo trong hàng đợi.'
      : 'Đã tắt tự chạy task tiếp theo.',
    'ok'
  );
};

$('autoStartNew').onchange = async () => {
  await saveLocalSettings(true);
  showToast(
    $('autoStartNew').checked
      ? 'Đã bật tự chạy task mới khi không có task nào đang chạy.'
      : 'Đã tắt tự chạy task mới khi rảnh.',
    'ok'
  );
};

async function checkTasksNow(silent = false) {
  const btn = $('checkNow');
  if (!silent && btn) btn.disabled = true;
  try {
    const v = silent ? settings() : await saveLocalSettings(false);
    const readOnly = silent ? true : v.runMode === 'worker' && Boolean(v.workerUrl);
    const res = await chrome.runtime.sendMessage({ type: 'CHECK_NOW', readOnly });
    log(res);
    if (!silent && res?.ok && !res?.warnings?.length) {
      showToast(`Đã kiểm tra ${res.tasks?.length || 0} task.`, 'ok');
    }
  } catch (e) {
    if (!silent) showToast('Lỗi kiểm tra task: ' + e.message, 'err');
  } finally {
    if (!silent && btn) btn.disabled = false;
  }
}

$('checkNow').onclick = () => checkTasksNow(false);

$('clearLocks').onclick = async () => {
  try {
    await chrome.runtime.sendMessage({ type: 'CLEAR_LOCKS' });
    showToast('Đã gỡ toàn bộ khóa đóng/tạm dừng cục bộ.', 'ok');
  } catch (e) {
    showToast('Lỗi gỡ khóa: ' + e.message, 'err');
  }
};

$('syncCloud').onclick = async () => {
  const btn = $('syncCloud');
  btn.disabled = true;
  try {
    await syncToCloud();
  } finally {
    btn.disabled = false;
  }
};

$('quickSync').onclick = async () => {
  const btn = $('quickSync');
  btn.disabled = true;
  try {
    await syncToCloud();
  } finally {
    btn.disabled = false;
  }
};

$('testCloud').onclick = () => testWorker(false);

$('runServerCheck').onclick = () => runServerCheckNow();

$('pushSession').onclick = async () => {
  const btn = $('pushSession');
  btn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'PUSH_SESSION_NOW' });
    if (res?.ok) {
      showToast('Đã đẩy phiên CDS hiện tại lên Vercel.', 'ok');
    } else {
      showToast(res?.error || 'Không đẩy được phiên CDS.', 'err');
    }
  } catch (e) {
    showToast('Lỗi đẩy phiên: ' + e.message, 'err');
  } finally {
    btn.disabled = false;
  }
};

const TELEGRAM_COMMANDS = [
  { command: 'status', description: 'Xem task đang chạy, % và ETA' },
  { command: 'bsc', description: 'Xem giờ làm & điểm BSC tháng (vd: /bsc 11/2026)' },
  { command: 'start', description: 'Chạy task (vd: /start 000.137160)' },
  { command: 'pause', description: 'Tạm dừng task (vd: /pause 000.137160)' },
  { command: 'done', description: 'Đóng task & ghi nội dung (vd: /done 000.137160)' },
  { command: 'login', description: 'Xin OTP đăng nhập lại CDS' },
  { command: 'help', description: 'Xem hướng dẫn lệnh' },
];

$('setWebhook').onclick = async () => {
  const v = await saveLocalSettings(false);
  if (!v.tgToken) {
    showToast('Chưa nhập Telegram Bot token trong Cấu hình.', 'err');
    return;
  }
  if (!v.workerUrl) {
    showToast('Chưa nhập Vercel Server URL trong Cấu hình.', 'err');
    return;
  }
  const btn = $('setWebhook');
  btn.disabled = true;
  try {
    const synced = await syncToCloud({ includeWebhookSecret: true });
    if (!synced) return;
    const webhookSecret = await ensureWebhookSecret();
    const r = await fetch(`https://api.telegram.org/bot${v.tgToken}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: `${v.workerUrl}/telegram`,
        secret_token: webhookSecret,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) {
      let menuMsg = '';
      try {
        const cr = await fetch(`https://api.telegram.org/bot${v.tgToken}/setMyCommands`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ commands: TELEGRAM_COMMANDS }),
        });
        const cj = await cr.json().catch(() => ({}));
        if (cr.ok && cj.ok) {
          menuMsg = ' và đăng ký menu lệnh / thành công.';
        } else {
          menuMsg = ` (nhưng đăng ký menu lệnh / lỗi: ${cj.description || 'HTTP ' + cr.status}).`;
        }
      } catch (ce) {
        menuMsg = ` (nhưng đăng ký menu lệnh / lỗi: ${ce.message}).`;
      }
      log(`Đã đặt webhook Telegram (kèm secret_token)${menuMsg}`, 'ok');
    } else {
      log('Đặt webhook Telegram lỗi: ' + (j.description || 'HTTP ' + r.status), 'err');
    }
  } catch (e) {
    log('Đặt webhook Telegram lỗi: ' + e.message, 'err');
  } finally {
    btn.disabled = false;
  }
};

load();
