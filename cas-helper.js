(() => {
  const MAX_RETRIES = 5;
  const RETRY_DELAY_MS = 300;
  let emailHandled = false;
  let otpHandled = false;

  async function runHelper() {
    let settings = {};
    try {
      const stored = await chrome.storage.local.get('settings');
      settings = stored?.settings || {};
    } catch {
      return false;
    }

    const autoFillEmail = settings.casAutoFillEmail !== false;
    const autoFocusOtp = settings.casAutoFocusOtp !== false;
    const email = String(settings.cdsUsername || '').trim();

    if (autoFillEmail && email && !emailHandled) {
      const usernameInput = document.querySelector('input[name="username"]');
      if (usernameInput) {
        if (!usernameInput.value) {
          usernameInput.value = email;
          usernameInput.dispatchEvent(new Event('input', { bubbles: true }));
          usernameInput.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const passwordInput = document.querySelector('input[name="password"]');
        if (passwordInput && !passwordInput.value) {
          passwordInput.focus();
        }
        emailHandled = true;
      }
    }

    if (autoFocusOtp && !otpHandled) {
      const otpInput = document.querySelector('input[name="validate_pass_otp"]');
      if (otpInput) {
        otpInput.setAttribute('inputmode', 'numeric');
        otpInput.setAttribute('autocomplete', 'one-time-code');
        otpInput.focus();
        if (typeof otpInput.select === 'function') {
          otpInput.select();
        }
        otpHandled = true;
      }
    }

    const doneEmail = !autoFillEmail || !email || emailHandled;
    const doneOtp = !autoFocusOtp || otpHandled;
    return doneEmail && doneOtp;
  }

  let attempts = 0;
  runHelper();
  const timer = setInterval(async () => {
    attempts += 1;
    const done = await runHelper();
    if (done || attempts >= MAX_RETRIES) {
      clearInterval(timer);
    }
  }, RETRY_DELAY_MS);
})();
