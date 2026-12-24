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
  const TURN_SELECTOR = '[data-test-id="user-query"], [data-test-id="model-response"]';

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
  const PENDING_POLL_MS = 500;
  const PENDING_POLL_MAX_MS = 30000;
  const RETRY_COOLDOWN_MS = 1500;
  const MAX_ATTEMPTS = 3;

  let config = { ...DEFAULT_AUTO_APPROVE_CONFIG };
  let configLoaded = false;
  let pageWatcher = null;
  let pendingPollTimer = 0;

  // 记录每个按钮元素的点击状态，避免重复点击或死循环
  const buttonState = new WeakMap();
  // Map<timerId, cancelCallback | null>，取消时同步复位对应状态（如 state.pending）
  const pendingTimers = new Map();

  function log(...args) {
    if (config.debug) console.log('[GeminiWebKit:AutoApprove]', ...args);
  }

  function nowMs() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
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

  function getLatestTurn() {
    const turns = document.querySelectorAll(TURN_SELECTOR);
    return turns.length > 0 ? turns[turns.length - 1] : null;
  }

  function isInLatestTurn(card, latestTurn = getLatestTurn()) {
    if (!card || !card.closest) return true;
    const turn = card.closest(TURN_SELECTOR);
    if (!turn || !latestTurn) return true;
    return turn === latestTurn;
  }

  function describeButtonState(btn, card, latestTurn) {
    let pointerEvents = '';
    try {
      pointerEvents = getComputedStyle(btn).pointerEvents;
    } catch (_) {}
    return {
      disabled: Boolean(btn.disabled),
      ariaDisabled: btn.getAttribute('aria-disabled'),
      hasInertAncestor: Boolean(btn.closest && btn.closest('[inert]')),
      pointerEvents,
      inLatestTurn: isInLatestTurn(card, latestTurn),
      className: String(btn.className || '').slice(0, 80),
      styleAttr: String(btn.getAttribute('style') || '').slice(0, 80),
    };
  }

  function getButtonState(btn) {
    let state = buttonState.get(btn);
    if (!state) {
      state = {
        attempts: 0,
        lastClickAt: 0,
        pending: false,
        waitStartedAt: null,
        enabledNoticed: false,
        skippedHistoryLog: false,
        waitExpiredLog: false,
      };
      buttonState.set(btn, state);
    }
    return state;
  }

  function shouldWaitForButton(card, btn, state, now, reason, resolveLatestTurn) {
    // 已同意的历史卡片在 DOM 上无状态标记；非最后一轮直接跳过主动轮询，
    // 最后一轮仍会在 PENDING_POLL_MAX_MS 内兜底轮询。
    if (!isInLatestTurn(card, resolveLatestTurn())) {
      if (!state.skippedHistoryLog) {
        state.skippedHistoryLog = true;
        log('跳过非最后一轮禁用卡片的主动轮询（仍由 DOM 监听托底）', { reason, btn });
      }
      return false;
    }

    if (state.waitStartedAt === null) {
      state.waitStartedAt = now;
      if (config.debug) {
        log(
          reason === 'settle'
            ? '“始终允许”在点击前暂不可用，开始等待'
            : '检测到“始终允许”暂不可点击，开始等待可用',
          { reason, ...describeButtonState(btn, card, resolveLatestTurn()), btn }
        );
      }
    } else if (reason === 'settle' && config.debug) {
      log('“始终允许”在点击前再次不可用，继续等待', {
        reason,
        elapsedMs: Math.round(now - state.waitStartedAt),
        ...describeButtonState(btn, card, resolveLatestTurn()),
        btn,
      });
    }

    const elapsed = now - state.waitStartedAt;
    if (elapsed >= PENDING_POLL_MAX_MS) {
      if (!state.waitExpiredLog) {
        state.waitExpiredLog = true;
        log(`等待“始终允许”可用已超过 ${PENDING_POLL_MAX_MS}ms，停止主动轮询（仍由 DOM 监听托底）`, {
          reason,
          elapsedMs: Math.round(elapsed),
          btn,
        });
      }
      return false;
    }

    return true;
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
      scanAndApprove('poll');
    }, PENDING_POLL_MS);
  }

  function addPendingTimer(fn, delay, onCancel = null) {
    const timer = setTimeout(() => {
      pendingTimers.delete(timer);
      fn();
    }, delay);
    pendingTimers.set(timer, onCancel);
    return timer;
  }

  function cancelAllPending() {
    clearPendingPoll();
    if (pageWatcher) {
      pageWatcher.cancel();
    }
    for (const [timer, onCancel] of pendingTimers) {
      clearTimeout(timer);
      if (typeof onCancel === 'function') {
        onCancel();
      }
    }
    pendingTimers.clear();
  }

  function scheduleClick(card, btn, reason = 'unknown') {
    const state = getButtonState(btn);

    if (state.pending || state.attempts >= MAX_ATTEMPTS) return;

    const now = nowMs();
    const waitMs =
      state.attempts === 0
        ? CLICK_SETTLE_MS
        : Math.max(0, state.lastClickAt + RETRY_COOLDOWN_MS - now);

    state.pending = true;
    addPendingTimer(
      () => {
        state.pending = false;

        if (!config.enabled) return;
        if (!card.isConnected || !isAlwaysAllowButton(btn)) return;
        if (!ui.isClickable(btn)) {
          if (state.attempts === 0) {
            state.enabledNoticed = false;
            if (shouldWaitForButton(card, btn, state, nowMs(), 'settle', getLatestTurn)) {
              ensurePendingPoll();
            }
          }
          return;
        }

        const toolName = extractToolName(card);
        const clickNow = nowMs();
        state.attempts += 1;
        state.lastClickAt = clickNow;

        log(`点击“始终允许” (第 ${state.attempts} 次)`, {
          toolName,
          triggerReason: reason,
          elapsedMs:
            state.waitStartedAt !== null ? Math.round(clickNow - state.waitStartedAt) : null,
          btn,
        });
        btn.click();

        if (config.showToast && state.attempts === 1) {
          const msg = toolName ? `✓ 已自动授权工具：${toolName}` : '✓ 已自动点击“始终允许”';
          ui.showToast(msg, 3000);
        }

        // 若首次点击过早未生效，在冷却期后复检一次
        if (state.attempts < MAX_ATTEMPTS) {
          addPendingTimer(() => {
            if (config.enabled && card.isConnected && ui.isClickable(btn)) {
              scheduleClick(card, btn, 'recheck');
            }
          }, RETRY_COOLDOWN_MS);
        }
      },
      waitMs,
      () => {
        state.pending = false;
      }
    );
  }

  function scanAndApprove(reason = 'unknown') {
    if (!config.enabled) return;

    const cards = document.querySelectorAll(CARD_SELECTOR);
    if (!cards.length) {
      clearPendingPoll();
      return;
    }

    const now = nowMs();
    let latestTurnResolved = false;
    let latestTurn = null;
    const resolveLatestTurn = () => {
      if (!latestTurnResolved) {
        latestTurnResolved = true;
        latestTurn = getLatestTurn();
      }
      return latestTurn;
    };

    let shouldPoll = false;

    for (const card of cards) {
      const btn = findAlwaysAllowButton(card);
      if (!btn) continue;

      const state = getButtonState(btn);
      if (state.pending || state.attempts >= MAX_ATTEMPTS) continue;

      if (ui.isClickable(btn)) {
        if (state.waitStartedAt !== null && !state.enabledNoticed) {
          state.enabledNoticed = true;
          if (config.debug) {
            log('检测到“始终允许”变为可点击', {
              reason,
              elapsedMs: Math.round(now - state.waitStartedAt),
              ...describeButtonState(btn, card, resolveLatestTurn()),
              btn,
            });
          }
        }
        scheduleClick(card, btn, reason);
        continue;
      }

      if (state.attempts > 0) continue;

      if (shouldWaitForButton(card, btn, state, now, reason, resolveLatestTurn)) {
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
