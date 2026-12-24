(function () {
  'use strict';

  const ui = window.__gwkUi;
  const defaults = globalThis.__gwkDefaults;
  if (!ui || !defaults || window.__gwkAutoApproveInstalled) return;
  window.__gwkAutoApproveInstalled = true;

  const DEFAULT_AUTO_APPROVE_CONFIG = defaults.autoApprove;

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
  const PENDING_POLL_MS = 250;
  const PENDING_POLL_MAX_MS = 60000;
  const RETRY_COOLDOWN_MS = 1500;
  const MAX_ATTEMPTS = 3;

  let config = { ...DEFAULT_AUTO_APPROVE_CONFIG };
  let configLoaded = false;
  let pageWatcher = null;
  let pendingPollTimer = 0;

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

  function getButtonState(btn) {
    let state = buttonState.get(btn);
    if (!state) {
      state = { attempts: 0, lastClickAt: 0, pending: false, waitStartedAt: 0 };
      buttonState.set(btn, state);
    }
    return state;
  }

  function clearPendingPoll() {
    if (pendingPollTimer) {
      clearTimeout(pendingPollTimer);
      pendingPollTimer = 0;
    }
  }

  function ensurePendingPoll() {
    if (pendingPollTimer || !config.enabled) return;
    pendingPollTimer = setTimeout(() => {
      pendingPollTimer = 0;
      if (!config.enabled) return;
      scanAndApprove();
    }, PENDING_POLL_MS);
  }

  function cancelAllPending() {
    clearPendingPoll();
    if (pageWatcher) {
      pageWatcher.cancel();
    }
    for (const timer of pendingTimers) {
      clearTimeout(timer);
    }
    pendingTimers.clear();
  }

  function scheduleClick(card, btn) {
    const state = getButtonState(btn);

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
      if (!card.isConnected || !isAlwaysAllowButton(btn)) return;
      if (!ui.isClickable(btn)) {
        if (state.attempts === 0) {
          if (!state.waitStartedAt) {
            state.waitStartedAt = Date.now();
          }
          if (Date.now() - state.waitStartedAt < PENDING_POLL_MAX_MS) {
            log('“始终允许”在点击前暂不可用，继续等待', { btn });
            ensurePendingPoll();
          }
        }
        return;
      }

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
          if (config.enabled && card.isConnected && ui.isClickable(btn)) {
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
    if (!cards.length) {
      clearPendingPoll();
      return;
    }

    const now = Date.now();
    let shouldPoll = false;

    for (const card of cards) {
      const btn = findAlwaysAllowButton(card);
      if (!btn) continue;

      if (ui.isClickable(btn)) {
        scheduleClick(card, btn);
        continue;
      }

      const state = getButtonState(btn);
      if (state.pending || state.attempts > 0) continue;

      if (!state.waitStartedAt) {
        state.waitStartedAt = now;
        log('检测到“始终允许”暂不可点击，开始等待可用', { btn });
      }
      if (now - state.waitStartedAt < PENDING_POLL_MAX_MS) {
        shouldPoll = true;
      }
    }

    if (shouldPoll) {
      ensurePendingPoll();
    } else {
      clearPendingPoll();
    }
  }

  function start() {
    pageWatcher = ui.watchPage(scanAndApprove, {
      mode: 'timeout',
      delay: SCAN_DEBOUNCE_MS,
      requireAddedNodes: false,
      attributeFilter: ['disabled', 'aria-disabled', 'class', 'style', 'inert'],
      onRoute: true,
      onVisibility: true,
      isEnabled: () => configLoaded && config.enabled,
    });

    chrome.storage.local.get(['autoApprove'], (stored) => {
      config = { ...DEFAULT_AUTO_APPROVE_CONFIG, ...(stored.autoApprove || {}) };
      configLoaded = true;
      log('已加载配置:', config);
      if (config.enabled) {
        pageWatcher.trigger('init');
      }
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes.autoApprove) return;
      config = { ...DEFAULT_AUTO_APPROVE_CONFIG, ...(changes.autoApprove.newValue || {}) };
      configLoaded = true;
      log('配置已更新:', config);
      if (config.enabled) {
        pageWatcher.trigger('config');
      } else {
        cancelAllPending();
      }
    });
  }

  start();
})();
