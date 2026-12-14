'use strict';

(function () {
  window.UtaruAuthUi = function ({ t, api, errorText, onAuthenticated, onSignedOut, onLanguage }) {
    const id = name => document.getElementById(name);
    const gate = id('web-auth-gate');
    const app = id('app');
    const form = id('web-auth-form');
    const heading = id('web-auth-heading');
    const userInput = id('web-auth-user');
    const passInput = id('web-auth-pass');
    const confirmRow = id('web-auth-confirm-row');
    const confirmInput = id('web-auth-confirm');
    const setupCodeRow = id('web-auth-setup-code-row');
    const setupCodeInput = id('web-auth-setup-code');
    const codeRow = id('web-auth-code-row');
    const codeInput = id('web-auth-code');
    const toggleCode = id('web-auth-toggle-code');
    const submitBtn = id('web-auth-submit');
    const errorEl = id('web-auth-error');
    const langSelect = id('web-auth-lang');

    // Security tab elements
    const secTabActive = () => !id('settings-panel-security')?.hidden;
    const notifTabActive = () => !id('settings-panel-notifications')?.hidden;
    const secForm = id('security-credentials-form');
    const secCurPass = id('security-current-password');
    const secUser = id('security-username');
    const first = id('security-first'), repeat = id('security-repeat');
    const edit = id('security-edit'), totpDialog = id('security-totp-dialog');
    const editError = edit.querySelector('[role=alert]'), totpError = totpDialog.querySelector('[role=alert]');
    const save = secForm.querySelector('button[type=submit]');
    const totpOpen = id('security-totp-open');
    const secStatus = id('security-status-msg');
    const secError = id('security-error-msg');
    const totpState = id('security-totp-state');
    const totpRecoveryNote = id('security-totp-recovery-note');
    const totpEnableBtn = id('security-totp-enable-btn');
    const totpRegenBtn = id('security-totp-regen-btn');
    const totpDisableBtn = id('security-totp-disable-btn');
    const totpPassInput = id('security-totp-password');
    const totpSetupBox = id('security-totp-setup');
    const totpQrImg = id('security-totp-qr');
    const totpSecretEl = id('security-totp-secret');
    const totpVerifyInput = id('security-totp-verify-code');
    const totpConfirmBtn = id('security-totp-confirm-btn');
    const totpDisableBox = id('security-totp-disable-box');
    const totpDisableCode = id('security-totp-disable-code');
    const totpDisableConfirm = id('security-totp-disable-confirm');
    const totpRecoveryBox = id('security-recovery-box');
    const totpRecoveryList = id('security-recovery-list');
    const sessionsList = id('security-sessions-list');
    const devicesList = id('security-devices-list');
    const logoutBtn = id('security-logout-btn');
    const logoutAllBtn = id('security-logout-all-btn');

    // Notifications tab elements
    const notifForm = id('notifications-settings-form');
    const notifEnabled = id('notif-enabled');
    const notifAway = id('notif-only-away');
    const notifChannel = id('notif-channel');
    const notifDetail = id('notif-detail');
    const notifLang = id('notif-language');
    const notifFirebaseBox = id('notif-firebase-box');
    const notifNtfyBox = id('notif-ntfy-box');
    const notifSaState = id('notif-sa-state');
    const notifSaClear = id('notif-sa-clear');
    const notifSaFile = id('notif-sa-file');
    const notifSaJson = id('notif-sa-json');
    const notifGsFile = id('notif-gs-file');
    const notifFbProject = id('notif-fb-project');
    const notifFbApp = id('notif-fb-app');
    const notifFbKey = id('notif-fb-key');
    const notifFbSender = id('notif-fb-sender');
    const notifNtfyUrl = id('notif-ntfy-url');
    const notifNtfyTopic = id('notif-ntfy-topic');
    const notifNtfyAuth = id('notif-ntfy-auth');
    const notifNtfyBearerBox = id('notif-ntfy-bearer-box');
    const notifNtfyBasicBox = id('notif-ntfy-basic-box');
    const notifNtfyToken = id('notif-ntfy-token');
    const notifNtfyUser = id('notif-ntfy-user');
    const notifNtfyPass = id('notif-ntfy-pass');
    const notifTestBtn = id('notif-test-btn');
    const notifStatus = id('notif-status-msg');
    const notifError = id('notif-error-msg');

    let authStatus = { setupRequired: false, authenticated: false };
    let showTotpField = false;
    let clearSavedSa = false;

    function showAlert(el, message) {
      if (!el) return;
      el.textContent = message || '';
      el.hidden = !message;
    }

    function renderGate() {
      const setup = Boolean(authStatus.setupRequired);
      const authed = Boolean(authStatus.authenticated);
      gate.hidden = authed;
      app.hidden = !authed;
      if (authed) return;
      heading.textContent = t(setup ? 619 : 620);
      submitBtn.textContent = t(setup ? 299 : 37);
      confirmRow.hidden = !setup;
      confirmInput.required = setup;
      const needSetupCode = setup && Boolean(authStatus.setupCodeRequired);
      setupCodeRow.hidden = !needSetupCode;
      setupCodeInput.required = needSetupCode;
      codeRow.hidden = setup || !showTotpField;
      toggleCode.hidden = setup || showTotpField;
      passInput.autocomplete = setup ? 'new-password' : 'current-password';
    }

    async function checkStatus() {
      const response = await fetch('/api/auth/status', { cache: 'no-store' });
      authStatus = await response.json();
      renderGate();
      return authStatus;
    }

    function requireLogin() {
      authStatus = { setupRequired: false, authenticated: false };
      showTotpField = false;
      codeInput.value = '';
      renderGate();
      onSignedOut?.();
    }

    langSelect.value = localStorage.getItem('utaru.language') || 'auto';
    langSelect.onchange = () => onLanguage?.(langSelect.value);

    toggleCode.onclick = () => {
      showTotpField = true;
      renderGate();
      codeInput.focus();
    };

    form.onsubmit = async event => {
      event.preventDefault();
      if (submitBtn.disabled) return;
      showAlert(errorEl, '');
      const username = userInput.value.trim();
      const password = passInput.value;
      if (authStatus.setupRequired && password !== confirmInput.value) {
        showAlert(errorEl, t(622));
        return;
      }
      submitBtn.disabled = true;
      try {
        const endpoint = authStatus.setupRequired ? '/auth/setup' : '/auth/login';
        const body = authStatus.setupRequired
          ? { username, password, ...(authStatus.setupCodeRequired ? { setupCode: setupCodeInput.value.trim() } : {}) }
          : { username, password, ...(showTotpField && codeInput.value.trim() ? { code: codeInput.value.trim() } : {}) };
        await api(endpoint, body);
        passInput.value = '';
        confirmInput.value = '';
        setupCodeInput.value = '';
        codeInput.value = '';
        showTotpField = false;
        await checkStatus();
        if (authStatus.authenticated) await onAuthenticated?.();
      } catch (error) {
        if (error.code === 'UTR-552') {
          showTotpField = true;
          renderGate();
          codeInput.focus();
        }
        showAlert(errorEl, errorText(error));
      } finally {
        submitBtn.disabled = false;
      }
    };

    function formatDate(ms) {
      if (!ms) return '';
      try { return new Date(ms).toLocaleString(); } catch { return ''; }
    }

    function makeItemRow(titleText, subText, badgeText, onRevoke) {
      const row = document.createElement('div');
      row.className = 'integration-row security-item-row';
      const meta = document.createElement('div');
      meta.className = 'vault-item-meta';
      const title = document.createElement('strong');
      title.textContent = titleText;
      const sub = document.createElement('span');
      sub.className = 'vault-item-sub';
      sub.textContent = subText;
      meta.append(title, sub);
      row.append(meta);
      if (badgeText) {
        const badge = document.createElement('span');
        badge.className = 'security-badge';
        badge.textContent = badgeText;
        row.append(badge);
      }
      if (onRevoke) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'action danger';
        btn.textContent = t(642);
        btn.onclick = () => void onRevoke(btn);
        row.append(btn);
      }
      return row;
    }

    async function loadSecurity() {
      showAlert(secError, '');
      const [status, list] = await Promise.all([
        fetch('/api/auth/status', { cache: 'no-store' }).then(r => r.json()),
        api('/auth/sessions'),
      ]);
      authStatus = status;
      secUser.textContent = status.username || '';
      const enabled = Boolean(status.totpEnabled);
      totpState.textContent = t(enabled ? 629 : 630);
      totpState.dataset.enabled = String(enabled);
      totpRecoveryNote.hidden = !enabled;
      if (enabled) totpRecoveryNote.textContent = t(638, { count: status.recoveryRemaining ?? 0 });
      totpOpen.textContent = t(enabled ? 740 : 739);
      totpEnableBtn.hidden = enabled;
      totpRegenBtn.hidden = !enabled;
      totpDisableBtn.hidden = !enabled;
      if (enabled) totpSetupBox.hidden = true;

      const groups = new Map();
      for (const item of (list.sessions || []).sort((a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current)) || b.lastSeenAt - a.lastSeenAt)) {
        if (!groups.has(item.ip)) groups.set(item.ip, []);
        groups.get(item.ip).push(item);
      }
      sessionsList.replaceChildren();
      for (const [ip, items] of groups) {
        const heading = document.createElement('strong');
        heading.textContent = ip || t(742);
        sessionsList.append(heading, ...items.map(item => makeItemRow(
          item.userAgent || t(742),
          formatDate(item.lastSeenAt),
          item.current ? t(641) : '',
          item.current ? null : async btn => {
            btn.disabled = true;
            try {
              await api('/auth/sessions/revoke', { id: item.id });
              await loadSecurity();
            } catch (err) { showAlert(secError, errorText(err)); }
            finally { btn.disabled = false; }
          },
        )));
      }

      const devices = list.devices || [];
      if (!devices.length) {
        const empty = document.createElement('p');
        empty.className = 'vault-empty';
        empty.textContent = t(643);
        devicesList.replaceChildren(empty);
      } else {
        devicesList.replaceChildren(...devices.map(dev =>
          makeItemRow(
            dev.name,
            [dev.platform, formatDate(dev.lastSeenAt)].filter(Boolean).join(' · '),
            dev.hasPush ? 'FCM' : '',
            async btn => {
              btn.disabled = true;
              try {
                await api('/auth/devices/revoke', { id: dev.id });
                await loadSecurity();
              } catch (err) { showAlert(secError, errorText(err)); }
              finally { btn.disabled = false; }
            },
          ),
        ));
      }
    }

    let changingPassword = false;
    for (const input of [secCurPass, first, repeat, totpPassInput]) {
      const row = document.createElement('div');
      row.className = 'security-input';
      input.before(row);
      const eye = document.createElement('button');
      eye.type = 'button';
      eye.className = 'icon-btn';
      eye.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M3 3L21 21"/></svg>';
      row.append(input, eye);
      eye.onclick = () => {
        input.type = input.type === 'password' ? 'text' : 'password';
        eye.setAttribute('aria-label', t(input.type === 'password' ? 737 : 738));
      };
    }
    function mask(input, password = true) {
      input.type = password ? 'password' : 'text';
      input.nextSibling.hidden = !password;
      input.nextSibling.setAttribute('aria-label', t(737));
    }
    function validateCredentials() {
      const mismatch = repeat.value && first.value !== repeat.value;
      showAlert(editError, mismatch ? t(changingPassword ? 622 : 734) : '');
      save.disabled = Boolean(mismatch || !secCurPass.value || !repeat.value ||
        (changingPassword ? first.value.length < 8 : !first.value.trim()));
    }
    function changeCredentials(password) {
      changingPassword = password;
      secForm.reset();
      mask(secCurPass);
      for (const input of [first, repeat]) {
        mask(input, password);
        input.autocomplete = password ? 'new-password' : 'username';
        input.maxLength = password ? 256 : 64;
        input.minLength = password ? 8 : 1;
      }
      id('security-edit-title').textContent = t(password ? 731 : 730);
      id('security-first-label').textContent = t(password ? 735 : 732);
      id('security-repeat-label').textContent = t(password ? 736 : 733);
      validateCredentials();
      edit.showModal();
    }
    id('security-login-edit').onclick = () => changeCredentials(false);
    id('security-password-edit').onclick = () => changeCredentials(true);
    for (const dialog of [edit, totpDialog]) {
      dialog.querySelector('.security-close').onclick = () => dialog.close();
    }
    edit.onclose = () => secForm.reset();
    secForm.oninput = validateCredentials;
    secForm.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled || first.value !== repeat.value) return;
      save.disabled = true;
      showAlert(secStatus, '');
      try {
        await api('/auth/password', {
          currentPassword: secCurPass.value,
          ...(changingPassword ? { newPassword: first.value } : { username: first.value.trim() }),
        });
        edit.close();
        showAlert(secStatus, t(691));
        await loadSecurity();
      } catch (err) {
        showAlert(edit.open ? editError : secError, errorText(err));
        save.disabled = false;
      }
    };
    totpOpen.onclick = () => {
      mask(totpPassInput);
      showAlert(totpError, '');
      totpDialog.showModal();
    };
    totpDialog.onclose = () => {
      totpPassInput.value = totpVerifyInput.value = totpDisableCode.value = '';
      totpRecoveryList.textContent = totpSecretEl.textContent = '';
      totpQrImg.removeAttribute('src');
      totpRecoveryBox.hidden = totpSetupBox.hidden = totpDisableBox.hidden = true;
    };

    totpEnableBtn.onclick = async () => {
      showAlert(totpError, '');
      showAlert(secStatus, '');
      totpRecoveryBox.hidden = true;
      try {
        const data = await api('/auth/totp/begin', { currentPassword: totpPassInput.value });
        totpPassInput.value = '';
        totpQrImg.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(data.qrSvg)));
        totpSecretEl.textContent = data.secret;
        totpVerifyInput.value = '';
        totpSetupBox.hidden = false;
        totpDisableBox.hidden = true;
        totpVerifyInput.focus();
      } catch (err) {
        showAlert(totpError, errorText(err));
      }
    };

    totpConfirmBtn.onclick = async () => {
      showAlert(totpError, '');
      try {
        const res = await api('/auth/totp/enable', { code: totpVerifyInput.value.trim() });
        totpSetupBox.hidden = true;
        totpRecoveryList.textContent = (res.recoveryCodes || []).join('\n');
        totpRecoveryBox.hidden = false;
        await loadSecurity();
      } catch (err) {
        showAlert(totpError, errorText(err));
      }
    };

    totpRegenBtn.onclick = async () => {
      showAlert(totpError, '');
      try {
        const res = await api('/auth/totp/recovery', { currentPassword: totpPassInput.value });
        totpPassInput.value = '';
        totpRecoveryList.textContent = (res.recoveryCodes || []).join('\n');
        totpRecoveryBox.hidden = false;
        await loadSecurity();
      } catch (err) {
        showAlert(totpError, errorText(err));
      }
    };

    totpDisableBtn.onclick = () => {
      totpDisableBox.hidden = !totpDisableBox.hidden;
      totpSetupBox.hidden = true;
    };

    totpDisableConfirm.onclick = async () => {
      showAlert(totpError, '');
      try {
        await api('/auth/totp/disable', {
          currentPassword: totpPassInput.value,
          code: totpDisableCode.value.trim(),
        });
        totpPassInput.value = '';
        totpDisableCode.value = '';
        totpDisableBox.hidden = true;
        totpRecoveryBox.hidden = true;
        totpDialog.close();
        await loadSecurity();
      } catch (err) {
        showAlert(totpError, errorText(err));
      }
    };

    logoutBtn.onclick = async () => {
      await api('/auth/logout', {});
      requireLogin();
    };

    logoutAllBtn.onclick = async () => {
      await api('/auth/logout-all', { includeDevices: true });
      requireLogin();
    };

    function syncNotifVisibility() {
      notifFirebaseBox.hidden = notifChannel.value !== 'firebase';
      notifNtfyBox.hidden = notifChannel.value !== 'ntfy';
      notifNtfyBearerBox.hidden = notifNtfyAuth.value !== 'bearer';
      notifNtfyBasicBox.hidden = notifNtfyAuth.value !== 'basic';
    }

    notifChannel.onchange = syncNotifVisibility;
    notifNtfyAuth.onchange = syncNotifVisibility;

    notifSaFile.onchange = async () => {
      const file = notifSaFile.files?.[0];
      if (!file) return;
      notifSaJson.value = await file.text();
      clearSavedSa = false;
      notifSaFile.value = '';
    };

    notifGsFile.onchange = async () => {
      const file = notifGsFile.files?.[0];
      if (!file) return;
      showAlert(notifError, '');
      try {
        const parsed = JSON.parse(await file.text());
        const info = parsed?.project_info;
        const client = Array.isArray(parsed?.client) ? parsed.client[0] : null;
        const appId = client?.client_info?.mobilesdk_app_id;
        const apiKey = client?.api_key?.[0]?.current_key;
        if (!info?.project_id || !appId || !apiKey || !info?.project_number) throw new Error('Invalid');
        notifFbProject.value = info.project_id;
        notifFbApp.value = appId;
        notifFbKey.value = apiKey;
        notifFbSender.value = info.project_number;
      } catch {
        showAlert(notifError, t(661));
      } finally {
        notifGsFile.value = '';
      }
    };

    notifSaClear.onclick = () => {
      clearSavedSa = true;
      notifSaJson.value = '';
      notifSaState.textContent = '';
      notifSaClear.hidden = true;
    };

    async function loadNotifications() {
      showAlert(notifError, '');
      showAlert(notifStatus, '');
      clearSavedSa = false;
      const data = await api('/notifications');
      for (const input of notifForm.querySelectorAll('[data-proxy-alert]')) {
        input.checked = data.proxy?.[input.dataset.proxyAlert] !== false;
      }
      notifEnabled.checked = Boolean(data.enabled);
      id('notif-weekly').checked = data.weeklyReset !== false;
      id('notif-five-hour').checked = data.fiveHourReset !== false;
      id('notif-minimum').value = data.weeklyMinimum ?? 5;
      notifAway.checked = Boolean(data.onlyWhenAway);
      notifChannel.value = data.channel || 'direct';
      notifDetail.value = data.detailLevel || 'short';
      notifLang.value = data.language || 'ru';

      const fb = data.firebase || {};
      notifSaState.textContent = fb.hasServiceAccount ? t(681, { email: fb.serviceAccountEmail || '' }) : '';
      notifSaClear.hidden = !fb.hasServiceAccount;
      notifSaJson.value = '';
      notifFbProject.value = fb.client?.projectId || '';
      notifFbApp.value = fb.client?.appId || '';
      notifFbKey.value = fb.client?.apiKey || '';
      notifFbSender.value = fb.client?.messagingSenderId || '';

      const ntfy = data.ntfy || {};
      notifNtfyUrl.value = ntfy.url || 'https://ntfy.sh';
      notifNtfyTopic.value = ntfy.topic || '';
      notifNtfyAuth.value = ntfy.authKind || 'none';
      notifNtfyToken.value = '';
      notifNtfyToken.placeholder = ntfy.hasToken ? t(601) : '';
      notifNtfyUser.value = ntfy.username || '';
      notifNtfyPass.value = '';
      notifNtfyPass.placeholder = ntfy.hasPassword ? t(601) : '';
      syncNotifVisibility();
    }

    notifForm.onsubmit = async event => {
      event.preventDefault();
      showAlert(notifError, '');
      showAlert(notifStatus, '');
      const payload = {
        enabled: notifEnabled.checked,
        proxy: Object.fromEntries([...notifForm.querySelectorAll('[data-proxy-alert]')].map(e => [e.dataset.proxyAlert, e.checked])),
        weeklyReset: id('notif-weekly').checked,
        fiveHourReset: id('notif-five-hour').checked,
        weeklyMinimum: id('notif-minimum').valueAsNumber,
        onlyWhenAway: notifAway.checked,
        channel: notifChannel.value,
        detailLevel: notifDetail.value,
        language: notifLang.value,
        firebase: {
          ...(clearSavedSa ? { clearServiceAccount: true } : {}),
          ...(notifSaJson.value.trim() ? { serviceAccountJson: notifSaJson.value.trim() } : {}),
          client: {
            projectId: notifFbProject.value.trim(),
            appId: notifFbApp.value.trim(),
            apiKey: notifFbKey.value.trim(),
            messagingSenderId: notifFbSender.value.trim(),
          },
        },
        ntfy: {
          url: notifNtfyUrl.value.trim(),
          topic: notifNtfyTopic.value.trim(),
          authKind: notifNtfyAuth.value,
          ...(notifNtfyToken.value.trim() ? { token: notifNtfyToken.value.trim() } : {}),
          username: notifNtfyUser.value.trim(),
          ...(notifNtfyPass.value ? { password: notifNtfyPass.value } : {}),
        },
      };
      try {
        await api('/notifications', payload);
        await loadNotifications();
        showAlert(notifStatus, t(689));
      } catch (err) {
        showAlert(notifError, errorText(err));
      }
    };

    notifTestBtn.onclick = async () => {
      showAlert(notifError, '');
      showAlert(notifStatus, '');
      notifTestBtn.disabled = true;
      try {
        await api('/notifications/test', { language: notifLang.value });
        showAlert(notifStatus, t(690));
      } catch (err) {
        showAlert(notifError, errorText(err));
      } finally {
        notifTestBtn.disabled = false;
      }
    };

    return {
      checkStatus,
      requireLogin,
      isAuthenticated: () => Boolean(authStatus.authenticated),
      refreshLanguage() {
        renderGate();
        if (secTabActive()) void loadSecurity().catch(() => {});
        if (notifTabActive()) void loadNotifications().catch(() => {});
      },
      onTabChanged(tab) {
        if (tab === 'security') void loadSecurity().catch(err => showAlert(secError, errorText(err)));
        if (tab === 'notifications') void loadNotifications().catch(err => showAlert(notifError, errorText(err)));
      },
    };
  };
})();
