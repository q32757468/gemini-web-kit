(function () {
  'use strict';

  const ui = window.__gwkUi;
  if (!ui || window.__gwkAutoApproveInstalled) return;
  window.__gwkAutoApproveInstalled = true;

  const DEFAULT_AUTO_APPROVE_CONFIG = {
    enabled: true,
    showToast: true,
    debug: false,
  };

  const CARD_SELECTOR = '[data-test-id="confirmation-action-card"]';
  const BUTTONS_ROW_SELECTOR = '[data-test-id="confirmation-buttons-row"]';
  const PRIMARY_BUTTON_SELECTOR = 'button[data-test-id="confirmation-primary-button-0"]';

  // 匹配各语言版本的“始终允许”按钮文案，避免误点其他类型确认卡片
  const ALWAYS_ALLOW_LABELS = new Set([
    '始终允许',
    '始終允許',
    '一律允許',
    '永遠允許',
    'always allow',
    '常に許可',
    '항상 허용',
  ]);

  const SCAN_DEBOUNCE_MS = 80;
  const CLICK_SETTLE_MS = 120;
  const RETRY_COOLDOWN_MS = 1500;
  const MAX_ATTEMPTS = 3;

  let config = { ...DEFAULT_AUTO_APPROVE_CONFIG };
  let scanTimer = 0;

  // 记录每个按钮元素的点击状态，避免重复点击或死循环
  const buttonState = new WeakMap();
  const pendingTimers = new Set();

  function log(...args) {
    if (config.debug) console.log('[GeminiWebKit:AutoApprove]', ...args);
  }

  function normalizeText(text) {
    return typeof text === 'string' ? text.trim().replace(/\s+/g, ' ').toLowerCase() : '';
  }

  function isAlwaysAllowButton(el) {
    if (!el) return false;
    return ALWAYS_ALLOW_LABELS.has(normalizeText(el.textContent));
  }

  function isClickable(el) {
    if (!el || !el.isConnected) return false;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    try {
      const style = getComputedStyle(el);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.pointerEvents === 'none'
      ) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch (_) {
      return false;
    }
  }

  function findAlwaysAllowButton(card) {
    if (!card || !card.isConnected) return null;

    const row = card.querySelector(BUTTONS_ROW_SELECTOR) || card;
    const primary = row.querySelector(PRIMARY_BUTTON_SELECTOR);
    if (primary && isAlwaysAllowButton(primary)) {
      return primary;
    }

    const candidates = row.querySelectorAll('button, [role="button"]');
    for (const btn of candidates) {
      if (isAlwaysAllowButton(btn)) {
        return btn;
      }
    }
    return null;
  }

  function extractToolName(card) {
    const strong = card.querySelector('[data-test-id="confirmation-body-disclosure"] strong');
    if (strong && strong.textContent && strong.textContent.trim()) {
      return strong.textContent.trim();
    }
    const heading = card.querySelector('h3');
    if (heading && heading.textContent && heading.textContent.trim()) {
      return heading.textContent.trim();
    }
    return '';
  }

  function cancelAllPending() {
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = 0;
    }
    for (const timer of pendingTimers) {
      clearTimeout(timer);
    }
    pendingTimers.clear();
  }

  function scheduleClick(card, btn) {
    let state = buttonState.get(btn);
    if (!state) {
      state = { attempts: 0, lastClickAt: 0, pending: false };
      buttonState.set(btn, state);
    }

    if (state.pending || state.attempts >= MAX_ATTEMPTS) return;

    const now = Date.now();
    const waitMs =
      state.attempts === 0
        ? CLICK_SETTLE_MS
        : Math.max(0, state.lastClickAt + RETRY_COOLDOWN_MS - now);

    state.pending = true;
    const timer = setTimeout(() => {
      pendingTimers.delete(timer);
      state.pending = false;

      if (!config.enabled) return;
      if (!card.isConnected || !isClickable(btn) || !isAlwaysAllowButton(btn)) return;

      const toolName = extractToolName(card);
      state.attempts += 1;
      state.lastClickAt = Date.now();

      log(`点击“始终允许” (第 ${state.attempts} 次)`, { toolName, btn });
      btn.click();

      if (config.showToast && state.attempts === 1) {
        const msg = toolName ? `✓ 已自动授权工具：${toolName}` : '✓ 已自动点击“始终允许”';
        ui.showToast(msg, 3000);
      }

      // 若首次点击过早未生效，在冷却期后复检一次
      if (state.attempts < MAX_ATTEMPTS) {
        const recheckTimer = setTimeout(() => {
          pendingTimers.delete(recheckTimer);
          if (config.enabled && card.isConnected && isClickable(btn)) {
            scheduleClick(card, btn);
          }
        }, RETRY_COOLDOWN_MS);
        pendingTimers.add(recheckTimer);
      }
    }, waitMs);

    pendingTimers.add(timer);
  }

  function scanAndApprove() {
    if (!config.enabled) return;

    const cards = document.querySelectorAll(CARD_SELECTOR);
    if (!cards.length) return;

    for (const card of cards) {
      const btn = findAlwaysAllowButton(card);
      if (btn && isClickable(btn)) {
        scheduleClick(card, btn);
      }
    }
  }

  function scheduleScan() {
    if (!config.enabled || scanTimer) return;
    // 使用 setTimeout 而非 rAF，确保标签页在后台时也能正常自动授权
    scanTimer = setTimeout(() => {
      scanTimer = 0;
      scanAndApprove();
    }, SCAN_DEBOUNCE_MS);
  }

  function start() {
    chrome.storage.local.get({ autoApprove: DEFAULT_AUTO_APPROVE_CONFIG }, (stored) => {
      config = { ...DEFAULT_AUTO_APPROVE_CONFIG, ...(stored.autoApprove || {}) };
      log('已加载配置:', config);
      if (config.enabled) {
        scheduleScan();
      }
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes.autoApprove) return;
      config = { ...DEFAULT_AUTO_APPROVE_CONFIG, ...(changes.autoApprove.newValue || {}) };
      log('配置已更新:', config);
      if (config.enabled) {
        scheduleScan();
      } else {
        cancelAllPending();
      }
    });

    window.addEventListener('gwk:route-change', scheduleScan);
    window.addEventListener('popstate', scheduleScan);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && config.enabled) {
        scheduleScan();
      }
    });

    const observer = new MutationObserver((mutations) => {
      if (!config.enabled) return;
      const toast = document.getElementById('gwk-toast');
      const mcpRoot = document.getElementById('gwk-mcp-root');

      const relevant = mutations.some((m) => {
        const t = m.target;
        if (!t) return false;
        if (toast && (t === toast || toast.contains(t))) return false;
        if (mcpRoot && (t === mcpRoot || mcpRoot.contains(t))) return false;
        if (m.type === 'attributes') return true;
        return m.addedNodes && m.addedNodes.length > 0;
      });

      if (relevant) scheduleScan();
    });

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['disabled', 'aria-disabled'],
      });
    }
  }

  start();
})();
