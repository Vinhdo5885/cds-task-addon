const $ = (id) => document.getElementById(id);

const DEFAULT_SCRIPT = `// CDS Task user script
// Chạy trên cds.hcmict.io và id.vnpt.com.vn
(() => {
  console.log('[CDS Task] user script đang chạy:', location.href);
  window.__CDS_TASK_USER_SCRIPT__ = true;
})();
`;

let lastTasks = [];
let queueState = [];
let taskNotesState = {};
let openNoteIds = new Set();
let activeFilter = 'all';
let dirtyCloud = false;
let lastWorkerStatus = null;
let hasCdsSession = false;
let toastTimer = null;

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

function setPill(el, cls, label) {
  if (!el) return;
  el.className = `pill ${cls}`;
  el.innerHTML = `<i></i>${esc(label)}`;
}

function updateHealthBar() {
  const s = settings();
  setPill($('pillCds'), hasCdsSession ? 'ok' : 'warn', hasCdsSession ? 'CDS: Sẵn sàng' : 'CDS: Chưa đăng nhập');

  if (!s.workerUrl || !s.syncKey) {
    setPill($('pillWorker'), 'muted', 'Worker: Chưa nối');
  } else if (dirtyCloud) {
    setPill($('pillWorker'), 'warn', 'Worker: Chưa đồng bộ');
  } else {
    setPill($('pillWorker'), 'ok', lastWorkerStatus ? 'Worker: Online' : 'Worker: Đã đồng bộ');
  }

  const tgReady = Boolean((s.tgToken && s.tgChat) || lastWorkerStatus?.hasTelegram);
  setPill($('pillTg'), tgReady ? 'ok' : 'warn', tgReady ? 'TG: Sẵn sàng' : 'TG: Chưa cấu hình');

  const credsBadge = $('workerCredsBadge');
  if (credsBadge) credsBadge.hidden = !lastWorkerStatus?.hasCredentials;
  const tgBadge = $('workerTgBadge');
  if (tgBadge) tgBadge.hidden = !lastWorkerStatus?.hasTelegram;
}

function updateScriptBadge(enabled) {
  const badge = $('scriptBadge');
  if (!badge) return;
  badge.textContent = enabled ? 'Đang bật' : 'Đang tắt';
  badge.className = `scriptBadge ${enabled ? 'ok' : 'off'}`;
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
  badge.textContent =
    s.runMode === 'worker' && s.workerUrl
      ? 'CHẾ ĐỘ WORKER 24/7 (LOCAL CHỈ ĐỌC)'
      : 'CHẾ ĐỘ LOCAL TRÌNH DUYỆT';
}

function pctToneClass(pct) {
  if (pct >= 95) return 'hot';
  if (pct >= 80) return 'warn';
  return '';
}

function lines() {
  $('scriptLines').textContent = $('script')
    .value.split('\n')
    .map((_, i) => i + 1)
    .join('\n');
}

function settings() {
  return {
    runMode: $('runMode').value === 'worker' ? 'worker' : 'local',
    autoSyncToken: $('autoSyncToken').checked,
    quietHours: $('quietHours').checked,
    autoDone: $('autoDone').checked,
    autoNext: $('autoNext').checked,
    autoStartNew: $('autoStartNew').checked,
    notifyNewTasks: $('notifyNewTasks').checked,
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
    cdsApiBase: $('cdsApiBase').value.trim().replace(/\/+$/, ''),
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
      const top = x.tasks.find((y) => y.running) || x.tasks[0];
      if (top) {
        $('taskTitle').textContent = 'Task ' + top.code;
        const stLabel = top.running ? 'Đang chạy' : top.state === 'done' ? 'Hoàn thành' : 'Tạm dừng';
        const etaLabel = top.eta ? ` · ETA ${top.eta}` : '';
        $('taskMeta').textContent = `${stLabel} · ${top.used.toFixed(2)}/${top.planned} giờ${etaLabel}`;
        $('taskPct').textContent = top.pct + '%';
        const bar = $('taskBar');
        bar.style.width = Math.min(100, top.pct) + '%';
        bar.className = pctToneClass(top.pct);
      } else {
        $('taskTitle').textContent = 'Không có task đang làm';
        $('taskMeta').textContent = 'Chưa có task phù hợp trong danh sách';
        $('taskPct').textContent = '—';
        $('taskBar').style.width = '0%';
        $('taskBar').className = '';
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
  const queueCount = lastTasks.filter((t) => queueState.includes(t.id)).length;
  const labels = {
    all: `Tất cả (${allCount})`,
    run: `Đang chạy (${runCount})`,
    queue: `Hàng đợi (${queueCount})`,
  };
  document.querySelectorAll('#taskFilters .filterBtn').forEach((btn) => {
    const key = btn.dataset.filter;
    btn.textContent = labels[key] || btn.textContent;
    btn.classList.toggle('on', key === activeFilter);
  });
}

function renderTasks(tasks) {
  lastTasks = tasks || [];
  updateFilterCounts();
  const q = queueState;
  const filtered = lastTasks.filter((t) => {
    if (activeFilter === 'run') return t.state === 'run';
    if (activeFilter === 'queue') return q.includes(t.id);
    return true;
  });

  const html = filtered
    .map((t) => {
      const i = q.indexOf(t.id);
      const st =
        t.state === 'run'
          ? 'Đang chạy'
          : t.state === 'done'
            ? 'Hoàn thành'
            : t.state === 'new'
              ? 'Chưa bắt đầu'
              : 'Tạm dừng';
      const endPart = t.scheduleEnd ? ` · Hạn ${esc(t.scheduleEnd)}` : '';
      const etaPart = t.eta ? `<br><span class="eta">Dự kiến chạm ngưỡng: ${esc(t.eta)}</span>` : '';
      const hasNote = Boolean((taskNotesState[String(t.id)] || '').trim());
      const noteOpen = openNoteIds.has(t.id);
      const noteValue = esc(taskNotesState[String(t.id)] || '');
      const tone = pctToneClass(t.pct);
      const moveButtons =
        i >= 0
          ? `<button class="miniBtn" data-up="${t.id}" title="Đẩy lên" ${i === 0 ? 'disabled' : ''}>↑</button>
             <button class="miniBtn" data-down="${t.id}" title="Đẩy xuống" ${i === q.length - 1 ? 'disabled' : ''}>↓</button>`
          : '';
      const toggleClass = t.state === 'run' ? 'btnPause' : 'btnStart';

      return `<div class="taskCard">
        <div class="taskRow">
          <input type="checkbox" data-q="${t.id}" ${i >= 0 ? 'checked' : ''} aria-label="Đưa vào hàng đợi">
          <div>
            <strong>${esc(t.code)} ${i >= 0 ? `<span class="q">#${i + 1}</span>` : ''}</strong>
            <span>${esc(t.name || '')}</span><br>
            <span>${st} · ${t.pct}% · ${t.used.toFixed(2)}/${t.planned} giờ${endPart}</span>
            ${etaPart}
            <div class="miniProgress"><i class="${tone}" style="width:${Math.min(100, Math.max(0, t.pct))}%"></i></div>
          </div>
          <div class="taskActions">
            <button class="${toggleClass}" data-toggle="${t.id}">${t.state === 'run' ? 'Dừng' : 'Chạy'}</button>
            <div class="miniRow">
              ${moveButtons}
              <button class="miniBtn" data-note-toggle="${t.id}" title="Ghi chú hoàn thành riêng">${hasNote ? '✎*' : '✎'}</button>
            </div>
          </div>
        </div>
        ${
          noteOpen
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
        : 'Chưa có task đang làm.';
  $('taskList').innerHTML = html || `<p class="note">${emptyMsg}</p>`;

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
    showToast('Chưa nhập Worker URL trong Cấu hình.', 'err');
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
      quietHours: v.quietHours,
      autoDone: v.autoDone,
      autoNext: v.autoNext,
      autoStartNew: v.autoStartNew,
      notifyNewTasks: v.notifyNewTasks,
      cdsApiBase: v.cdsApiBase,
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
    script: $('script').value,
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

  await chrome.storage.local.set({ script: $('script').value });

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
    log(`Đã đồng bộ lên Cloudflare thành công${sessionNote}.`, 'ok');
    return true;
  } catch (e) {
    log('Lỗi đồng bộ: ' + e.message, 'err');
    $('cloudMeta').textContent = 'Không kết nối được Worker';
    return false;
  }
}

function renderCloudStatus(status) {
  lastWorkerStatus = status;
  updateHealthBar();
  const details = $('cloudDetails');
  if (!details) return;
  const rows = [
    ['Phiên bản Worker', status.version || '—'],
    ['Phiên CDS (Token)', status.hasToken ? 'Đã có ✅' : 'Chưa có ⚠'],
    ['CDS User ID', status.hasUserId ? 'Đã có ✅' : 'Chưa có ⚠'],
    ['Tài khoản CAS', status.hasCredentials ? 'Đã cấu hình ✅' : 'Thiếu ⚠'],
    ['Telegram Bot/Chat', status.hasTelegram ? 'Đã cấu hình ✅' : 'Thiếu ⚠'],
    ['Webhook secret', status.hasWebhookSecret ? 'Đã bảo vệ ✅' : 'Chưa bật'],
    ['Relay API CDS', status.usingRelay ? 'Đang dùng Vercel Relay ✅' : 'Trực tiếp api_cds'],
    ['Trạng thái đăng nhập', status.loginStage || 'idle'],
    ['Tự đóng task', status.autoDone ? (status.closeOnEndDate ? 'Bật (chờ hạn)' : 'Bật (đóng ngay)') : 'Tắt'],
    ['Hàng đợi', `${status.queueCount ?? 0} task`],
    [
      'Cron gần nhất',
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
    if (!silent) showToast('Chưa nhập Worker URL trong Cấu hình.', 'err');
    return;
  }
  const btn = $('testCloud');
  if (!silent) btn.disabled = true;
  try {
    const r = await fetch(`${v.workerUrl}/health`);
    const text = await r.text();
    if (!r.ok) {
      if (!silent) log(`Worker HTTP ${r.status}: ${text.slice(0, 120)}`, 'err');
      $('cloudMeta').textContent = `Worker lỗi HTTP ${r.status}`;
      return;
    }
    const health = JSON.parse(text);
    $('cloudMeta').textContent = `Worker online (${health.version || '?'})`;

    if (v.syncKey) {
      const sr = await fetch(`${v.workerUrl}/admin/status`, {
        headers: { Authorization: 'Bearer ' + v.syncKey },
      });
      if (sr.ok) {
        const status = await sr.json();
        renderCloudStatus(status);
        if (!silent) {
          log(status, null);
          showToast(`Worker online (${status.version}), ${status.hasToken ? 'đã có phiên CDS' : 'chưa có phiên CDS'}.`, 'ok');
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
    $('cloudMeta').textContent = 'Không kết nối được Worker';
    if (!silent) log('Lỗi Worker: ' + e.message, 'err');
  } finally {
    if (!silent) btn.disabled = false;
  }
}

async function load() {
  const s = await chrome.storage.local.get(['settings', 'script', 'scriptEnabled', 'lastCloudSyncAt']);
  const v = s.settings || {};
  $('runMode').value = v.runMode === 'worker' ? 'worker' : 'local';
  $('autoSyncToken').checked = v.autoSyncToken !== false;
  $('quietHours').checked = v.quietHours !== false;
  $('autoDone').checked = Boolean(v.autoDone);
  $('autoNext').checked = Boolean(v.autoNext);
  $('autoStartNew').checked = Boolean(v.autoStartNew);
  $('notifyNewTasks').checked = v.notifyNewTasks !== false;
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
  $('cdsApiBase').value = v.cdsApiBase || '';
  $('script').value = s.script || DEFAULT_SCRIPT;
  if (s.lastCloudSyncAt) {
    $('cloudMeta').textContent = 'Đồng bộ gần nhất: ' + new Date(s.lastCloudSyncAt).toLocaleString('vi-VN');
  }
  updateScriptBadge(Boolean(s.scriptEnabled));
  updateModeBadge();
  lines();
  await getCurrentSession();
  updateHealthBar();
  if (v.workerUrl && v.syncKey) {
    testWorker(true).catch(() => {});
  }
}

document.querySelectorAll('nav button').forEach((b) => {
  b.onclick = () => switchTab(b.dataset.tab);
});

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

$('checkNow').onclick = async () => {
  const btn = $('checkNow');
  btn.disabled = true;
  try {
    const v = await saveLocalSettings(false);
    const readOnly = v.runMode === 'worker' && Boolean(v.workerUrl);
    const res = await chrome.runtime.sendMessage({ type: 'CHECK_NOW', readOnly });
    log(res);
    if (res?.ok && !res?.warnings?.length) {
      showToast(`Đã kiểm tra ${res.tasks?.length || 0} task.`, 'ok');
    }
  } catch (e) {
    showToast('Lỗi kiểm tra task: ' + e.message, 'err');
  } finally {
    btn.disabled = false;
  }
};

$('clearLocks').onclick = async () => {
  try {
    await chrome.runtime.sendMessage({ type: 'CLEAR_LOCKS' });
    showToast('Đã gỡ toàn bộ khóa đóng/tạm dừng cục bộ.', 'ok');
  } catch (e) {
    showToast('Lỗi gỡ khóa: ' + e.message, 'err');
  }
};

$('saveScript').onclick = async () => {
  await chrome.storage.local.set({ script: $('script').value, scriptEnabled: true });
  const res = await chrome.runtime.sendMessage({ type: 'REGISTER_SCRIPT' });
  updateScriptBadge(Boolean(res?.ok && res?.enabled));
  log(res, res?.ok ? 'ok' : 'err');
};

$('disableScript').onclick = async () => {
  await chrome.storage.local.set({ scriptEnabled: false });
  const res = await chrome.runtime.sendMessage({ type: 'UNREGISTER_SCRIPT' });
  updateScriptBadge(false);
  log(res, res?.ok ? 'ok' : 'err');
};

$('resetScript').onclick = () => {
  $('script').value = DEFAULT_SCRIPT;
  lines();
  showToast('Đã khôi phục script gốc (chưa lưu).', 'info');
};

$('copyScript').onclick = async () => {
  await navigator.clipboard.writeText($('script').value);
  const btn = $('copyScript');
  btn.textContent = 'Đã copy';
  setTimeout(() => {
    btn.textContent = 'Copy';
  }, 1500);
};

$('script').addEventListener('input', lines);
$('script').addEventListener('scroll', () => {
  $('scriptLines').scrollTop = $('script').scrollTop;
});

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

$('pushSession').onclick = async () => {
  const btn = $('pushSession');
  btn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'PUSH_SESSION_NOW' });
    if (res?.ok) {
      showToast('Đã đẩy phiên CDS hiện tại lên Worker.', 'ok');
    } else {
      showToast(res?.error || 'Không đẩy được phiên CDS.', 'err');
    }
  } catch (e) {
    showToast('Lỗi đẩy phiên: ' + e.message, 'err');
  } finally {
    btn.disabled = false;
  }
};

$('setWebhook').onclick = async () => {
  const v = await saveLocalSettings(false);
  if (!v.tgToken) {
    showToast('Chưa nhập Telegram Bot token trong Cấu hình.', 'err');
    return;
  }
  if (!v.workerUrl) {
    showToast('Chưa nhập Worker URL trong Cấu hình.', 'err');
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
      log('Đã đặt webhook Telegram (kèm secret_token) về Worker thành công.', 'ok');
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
