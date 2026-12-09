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
    const secNewPass = id('security-new-password');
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
      secUser.value = status.username || '';
      const enabled = Boolean(status.totpEnabled);
      totpState.textContent = t(enabled ? 629 : 630);
      totpState.dataset.enabled = String(enabled);
      totpRecoveryNote.hidden = !enabled;
      if (enabled) totpRecoveryNote.textContent = t(638, { count: status.recoveryRemaining ?? 0 });
      totpEnableBtn.hidden = enabled;
      totpRegenBtn.hidden = !enabled;
      totpDisableBtn.hidden = !enabled;
      if (enabled) totpSetupBox.hidden = true;

      sessionsList.replaceChildren(...(list.sessions || []).map(item =>
        makeItemRow(
          item.ip || 'Browser',
          [item.userAgent, formatDate(item.lastSeenAt)].filter(Boolean).join(' · '),
          item.current ? t(641) : '',
          item.current ? null : async btn => {
            btn.disabled = true;
            try {
              await api('/auth/sessions/revoke', { id: item.id });
              await loadSecurity();
            } catch (err) { showAlert(secError, errorText(err)); }
            finally { btn.disabled = false; }
          },
        ),
      ));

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

    secForm.onsubmit = async event => {
      event.preventDefault();
      showAlert(secError, '');
      showAlert(secStatus, '');
      try {
        await api('/auth/password', {
          currentPassword: secCurPass.value,
          username: secUser.value.trim(),
          ...(secNewPass.value ? { newPassword: secNewPass.value } : {}),
        });
        secCurPass.value = '';
        secNewPass.value = '';
        showAlert(secStatus, t(691));
        await loadSecurity();
      } catch (err) {
        showAlert(secError, errorText(err));
      }
    };

    totpEnableBtn.onclick = async () => {
      showAlert(secError, '');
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
        showAlert(secError, errorText(err));
      }
    };

    totpConfirmBtn.onclick = async () => {
      showAlert(secError, '');
      try {
        const res = await api('/auth/totp/enable', { code: totpVerifyInput.value.trim() });
        totpSetupBox.hidden = true;
        totpRecoveryList.textContent = (res.recoveryCodes || []).join('\n');
        totpRecoveryBox.hidden = false;
        await loadSecurity();
      } catch (err) {
        showAlert(secError, errorText(err));
      }
    };

    totpRegenBtn.onclick = async () => {
      showAlert(secError, '');
      try {
        const res = await api('/auth/totp/recovery', { currentPassword: totpPassInput.value });
        totpPassInput.value = '';
        totpRecoveryList.textContent = (res.recoveryCodes || []).join('\n');
        totpRecoveryBox.hidden = false;
        await loadSecurity();
      } catch (err) {
        showAlert(secError, errorText(err));
      }
    };

    totpDisableBtn.onclick = () => {
      totpDisableBox.hidden = !totpDisableBox.hidden;
      totpSetupBox.hidden = true;
    };

    totpDisableConfirm.onclick = async () => {
      showAlert(secError, '');
      try {
        await api('/auth/totp/disable', {
          currentPassword: totpPassInput.value,
          code: totpDisableCode.value.trim(),
        });
        totpPassInput.value = '';
        totpDisableCode.value = '';
        totpDisableBox.hidden = true;
        totpRecoveryBox.hidden = true;
        await loadSecurity();
      } catch (err) {
        showAlert(secError, errorText(err));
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
      notifEnabled.checked = Boolean(data.enabled);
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
