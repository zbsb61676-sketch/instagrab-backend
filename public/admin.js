(() => {
  const els = {
    webhookPill: document.getElementById('webhookPill'),
    paymentLink: document.getElementById('paymentLink'),
    statLicenses: document.getElementById('statLicenses'),
    statDevices: document.getElementById('statDevices'),
    statErrors: document.getElementById('statErrors'),
    statTotal: document.getElementById('statTotal'),
    cfgPrice: document.getElementById('cfgPrice'),
    cfgVersion: document.getElementById('cfgVersion'),
    cfgPromo: document.getElementById('cfgPromo'),
    cfgSlug: document.getElementById('cfgSlug'),
    cfgUsdt: document.getElementById('cfgUsdt'),
    cfgUpi: document.getElementById('cfgUpi'),
    cfgMaint: document.getElementById('cfgMaint'),
    saveCfgBtn: document.getElementById('saveCfgBtn'),
    cfgMsg: document.getElementById('cfgMsg'),
    issueEmail: document.getElementById('issueEmail'),
    issueSource: document.getElementById('issueSource'),
    issueMaxDevices: document.getElementById('issueMaxDevices'),
    issueBtn: document.getElementById('issueBtn'),
    issueMsg: document.getElementById('issueMsg'),
    webhookList: document.getElementById('webhookList'),
    licensesBody: document.getElementById('licensesBody'),
    reportsBody: document.getElementById('reportsBody'),
    refreshBtn: document.getElementById('refreshBtn'),
    logoutBtn: document.getElementById('logoutBtn'),
    authModal: document.getElementById('authModal'),
    authForm: document.getElementById('authForm'),
    authKeyInput: document.getElementById('authKeyInput'),
    authSubmitBtn: document.getElementById('authSubmitBtn'),
    authError: document.getElementById('authError'),
    toast: document.getElementById('toast'),
  };

  let authLocked = false;
  let configLoaded = false;
  let toastTimer = null;

  function showAuthModal(msg = '') {
    authLocked = true;
    els.authModal.classList.remove('hidden');
    if (msg) {
      els.authError.textContent = msg;
      els.authError.classList.remove('hidden');
    } else {
      els.authError.classList.add('hidden');
    }
    setTimeout(() => els.authKeyInput.focus(), 50);
  }

  function hideAuthModal(showLogout = true) {
    authLocked = false;
    els.authModal.classList.add('hidden');
    els.authKeyInput.value = '';
    els.authError.classList.add('hidden');
    if (showLogout && els.logoutBtn) els.logoutBtn.classList.remove('hidden');
  }

  function toast(text) {
    els.toast.textContent = text;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 1800);
  }

  function showMsg(el, text, type = 'ok') {
    el.className = `msg ${type}`;
    el.textContent = text;
  }

  async function api(path, options = {}) {
    const res = await fetch(`/admin/api${path}`, {
      ...options,
      credentials: 'same-origin',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      showAuthModal();
      throw new Error(data.message || 'Sign in required.');
    }
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    return data;
  }

  function renderLicenses(licenses) {
    els.licensesBody.replaceChildren();
    if (!licenses.length) {
      els.licensesBody.innerHTML = '<tr><td colspan="6" class="empty">No licenses issued yet.</td></tr>';
      return;
    }
    for (const lic of licenses) {
      const tr = document.createElement('tr');
      const tdS = document.createElement('td');
      const b = document.createElement('span');
      b.className = lic.revoked ? 'save-badge badge-pending' : 'save-badge';
      b.textContent = lic.revoked ? 'Revoked' : 'Active';
      tdS.appendChild(b);

      const tdK = document.createElement('td');
      const c = document.createElement('code');
      c.textContent = lic.licenseKey;
      tdK.appendChild(c);

      const tdSrc = document.createElement('td');
      tdSrc.textContent = lic.source;

      const tdDev = document.createElement('td');
      tdDev.textContent = `${lic.activeDevices} / ${lic.maxDevices}`;

      const tdPay = document.createElement('td');
      tdPay.textContent = lic.paymentNetwork ? `${lic.paymentNetwork} · ${lic.paymentFiat || lic.paymentAmount}` : (lic.buyerEmail || '—');

      const tdAct = document.createElement('td');
      const row = document.createElement('div');
      row.className = 'actions';

      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'inline-action';
      copy.textContent = 'Copy';
      copy.addEventListener('click', async () => {
        await navigator.clipboard.writeText(lic.licenseKey);
        toast('Copied key');
      });

      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'inline-action';
      reset.textContent = 'Reset seats';
      reset.addEventListener('click', async () => {
        await api(`/licenses/${encodeURIComponent(lic.licenseKey)}/reset-devices`, { method: 'POST' });
        toast('Seats reset');
        refresh();
      });

      const rev = document.createElement('button');
      rev.type = 'button';
      rev.className = lic.revoked ? 'inline-action' : 'text-danger';
      rev.textContent = lic.revoked ? 'Restore' : 'Revoke';
      rev.addEventListener('click', async () => {
        await api(`/licenses/${encodeURIComponent(lic.licenseKey)}/revoke`, {
          method: 'POST',
          body: JSON.stringify({ revoked: !lic.revoked }),
        });
        toast(lic.revoked ? 'Restored' : 'Revoked');
        refresh();
      });

      row.append(copy, reset, rev);
      tdAct.appendChild(row);
      tr.append(tdS, tdK, tdSrc, tdDev, tdPay, tdAct);
      els.licensesBody.appendChild(tr);
    }
  }

  function renderReports(reports) {
    els.reportsBody.replaceChildren();
    if (!reports.length) {
      els.reportsBody.innerHTML = '<tr><td colspan="6" class="empty">No error reports yet.</td></tr>';
      return;
    }
    for (const r of reports) {
      const tr = document.createElement('tr');
      const tdS = document.createElement('td');
      const b = document.createElement('span');
      b.className = r.resolved ? 'save-badge badge-closed' : 'save-badge badge-pending';
      b.textContent = r.resolved ? 'Resolved' : 'Open';
      tdS.appendChild(b);
      const tdF = document.createElement('td');
      tdF.textContent = r.pagePathType ? `${r.feature} (${r.pagePathType})` : r.feature;
      const tdM = document.createElement('td');
      tdM.textContent = r.message;
      const tdC = document.createElement('td');
      tdC.textContent = String(r.occurrences);
      const tdV = document.createElement('td');
      tdV.textContent = r.extensionVersion || '—';
      const tdA = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'inline-action';
      btn.textContent = r.resolved ? 'Reopen' : 'Resolve';
      btn.addEventListener('click', async () => {
        await api(`/reports/${r.id}`, { method: 'PATCH', body: JSON.stringify({ resolved: !r.resolved }) });
        refresh();
      });
      tdA.appendChild(btn);
      tr.append(tdS, tdF, tdM, tdC, tdV, tdA);
      els.reportsBody.appendChild(tr);
    }
  }

  async function refresh() {
    try {
      const [ov, lic, rep, cfg] = await Promise.all([
        api('/overview'),
        api('/licenses'),
        api('/reports'),
        api('/config'),
      ]);
      els.statLicenses.textContent = String(ov.stats.activeLicenses);
      els.statDevices.textContent = String(ov.stats.activeDevices);
      els.statErrors.textContent = String(ov.stats.openErrors);
      els.statTotal.textContent = String(ov.stats.totalLicenses);
      els.webhookPill.className = ov.webhookConfigured ? 'save-badge' : 'save-badge badge-pending';
      els.webhookPill.textContent = ov.webhookConfigured ? 'Webhook armed' : 'Webhook unset';
      els.paymentLink.href = `${ov.paymentServerUrl}/checkout`;

      els.webhookList.replaceChildren();
      if (!ov.recentWebhooks.length) {
        els.webhookList.innerHTML = '<div class="hint">No webhooks received yet.</div>';
      } else {
        for (const w of ov.recentWebhooks) {
          const d = document.createElement('div');
          d.className = 'wh-item';
          d.textContent = `${w.event}${w.licenseKey ? ` → ${w.licenseKey}` : ''}`;
          els.webhookList.appendChild(d);
        }
      }

      if (!configLoaded && cfg.config) {
        configLoaded = true;
        els.cfgPrice.value = cfg.config.priceLabel || '₹499';
        els.cfgVersion.value = cfg.config.latestVersion || '1.1.0';
        els.cfgPromo.value = cfg.config.promoBanner || '';
        els.cfgSlug.value = cfg.config.productSlug || 'instagrab-pro';
        els.cfgUsdt.checked = cfg.config.usdtEnabled !== false;
        els.cfgUpi.checked = cfg.config.upiEnabled !== false;
        els.cfgMaint.checked = Boolean(cfg.config.maintenanceMode);
      }

      renderLicenses(lic.licenses || []);
      renderReports(rep.reports || []);
    } catch (err) {
      showMsg(els.cfgMsg, err.message, 'error');
    }
  }

  els.saveCfgBtn.addEventListener('click', async () => {
    try {
      await api('/config', {
        method: 'PATCH',
        body: JSON.stringify({
          priceLabel: els.cfgPrice.value.trim() || '₹499',
          latestVersion: els.cfgVersion.value.trim() || '1.1.0',
          promoBanner: els.cfgPromo.value.trim() || null,
          productSlug: els.cfgSlug.value.trim() || 'instagrab-pro',
          usdtEnabled: els.cfgUsdt.checked,
          upiEnabled: els.cfgUpi.checked,
          maintenanceMode: els.cfgMaint.checked,
        }),
      });
      showMsg(els.cfgMsg, 'Saved! Extension picks up changes live.', 'ok');
    } catch (err) {
      showMsg(els.cfgMsg, err.message, 'error');
    }
  });

  els.issueBtn.addEventListener('click', async () => {
    try {
      const data = await api('/licenses/issue', {
        method: 'POST',
        body: JSON.stringify({
          buyerEmail: els.issueEmail.value.trim() || undefined,
          source: els.issueSource.value,
          maxDevices: Number(els.issueMaxDevices.value) || 2,
        }),
      });
      els.issueEmail.value = '';
      showMsg(els.issueMsg, `Issued key: ${data.license.license_key}`, 'ok');
      refresh();
    } catch (err) {
      showMsg(els.issueMsg, err.message, 'error');
    }
  });

  els.authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const apiKey = els.authKeyInput.value.trim();
    if (!apiKey) return;
    els.authSubmitBtn.disabled = true;
    els.authError.classList.add('hidden');
    try {
      const res = await fetch('/admin/auth', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'Invalid admin API key.');
      hideAuthModal(true);
      await refresh();
      toast('Unlocked InstaGrab Admin');
    } catch (err) {
      els.authError.textContent = err.message;
      els.authError.classList.remove('hidden');
    } finally {
      els.authSubmitBtn.disabled = false;
    }
  });

  if (els.logoutBtn) {
    els.logoutBtn.addEventListener('click', async () => {
      await fetch('/admin/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
      els.logoutBtn.classList.add('hidden');
      showAuthModal();
    });
  }

  els.refreshBtn.addEventListener('click', refresh);
  refresh();
  setInterval(() => {
    if (!authLocked) refresh();
  }, 5000);
})();
