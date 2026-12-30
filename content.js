(() => {
  const POLL_INTERVAL_MS = 800;
  const MAX_INITIAL_POLLS = 20;
  const STEADY_POLL_MS = 30000;
  let lastKey = '';

  function readCookieSession() {
    const raw = document.cookie
      .split('; ')
      .find((entry) => entry.startsWith('VNPT-Token='));
    if (!raw) return null;

    try {
      const value = JSON.parse(decodeURIComponent(raw.slice('VNPT-Token='.length)));
      if (!value || typeof value !== 'object') return null;
      const token = value.token || value.accessToken || '';
      if (!token) return null;
      const userId =
        value.user?.user_id ||
        value.user?.usid ||
        value.user_id ||
        value.usid ||
        '';
      return { token: String(token), userId: userId ? String(userId) : '' };
    } catch {
      return null;
    }
  }

  function scan() {
    const session = readCookieSession();
    if (!session) return false;
    const key = `${session.token}|${session.userId}`;
    if (key === lastKey) return true;
    lastKey = key;
    try {
      const maybePromise = chrome.runtime.sendMessage({
        type: 'CDS_SESSION',
        token: session.token,
        userId: session.userId,
      });
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
    } catch {
      // Extension context may be reloading; ignore silently.
    }
    return true;
  }

  // login-sso on CDS typically finishes ~500ms after document_idle,
  // so poll briefly right after page load to catch the fresh cookie without F5.
  let attempts = 0;
  scan();
  const initialTimer = setInterval(() => {
    attempts += 1;
    scan();
    if (attempts >= MAX_INITIAL_POLLS) {
      clearInterval(initialTimer);
    }
  }, POLL_INTERVAL_MS);

  window.addEventListener('hashchange', scan);
  window.addEventListener('focus', scan);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scan();
  });
  setInterval(scan, STEADY_POLL_MS);
})();
