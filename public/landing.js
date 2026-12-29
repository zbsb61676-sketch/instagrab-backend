(function () {
  'use strict';

  function setHref(id, url) {
    const el = document.getElementById(id);
    if (!el || !url) return;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        el.href = parsed.href;
      }
    } catch {}
  }

  fetch('/ext/config')
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      const cfg = data && data.config;
      if (!cfg) return;

      if (cfg.priceLabel) {
        document.querySelectorAll('[data-price]').forEach((el) => {
          el.textContent = cfg.priceLabel;
        });
      }

      if (cfg.latestVersion) {
        const pill = document.getElementById('version-pill');
        if (pill) pill.textContent = `Edge, Chrome, Brave & Opera • v${cfg.latestVersion}`;
      }

      if (cfg.buyUrl) {
        ['nav-buy-btn', 'hero-usdt-btn', 'card-usdt-btn', 'footer-buy-link'].forEach((id) => {
          setHref(id, cfg.buyUrl);
        });
      }

      if (cfg.upiUrl) {
        setHref('hero-upi-btn', cfg.upiUrl);
      }

      if (cfg.usdtEnabled === false) {
        const btn = document.getElementById('hero-usdt-btn');
        if (btn) btn.style.display = 'none';
      }

      if (cfg.upiEnabled === false) {
        const btn = document.getElementById('hero-upi-btn');
        if (btn) btn.style.display = 'none';
      }

      const promo = document.getElementById('promo-bar');
      if (promo && cfg.promoBanner) {
        promo.textContent = cfg.promoBanner;
        promo.hidden = false;
      } else if (promo && cfg.maintenanceMode && cfg.maintenanceMessage) {
        promo.textContent = cfg.maintenanceMessage;
        promo.hidden = false;
      }
    })
    .catch(() => {});
})();
