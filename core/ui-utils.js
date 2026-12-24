(function () {
  'use strict';

  if (window.__gwkUi) return;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const WATCHED_ATTRIBUTES = [
    'style',
    'class',
    'aria-expanded',
    'disabled',
    'aria-disabled',
    'inert',
  ];
  const REASON_PRIORITY = {
    route: 5,
    popstate: 5,
    visibility: 4,
    resize: 3,
    init: 2,
    config: 2,
    manual: 1,
    mutation: 0,
  };

  let lastSubmitOnNewChatAt = 0;

  // ==================== 统一页面监听调度器 ====================
  const watchers = new Set();
  let sharedObserver = null;
  let sharedEventsBound = false;

  function isNewChatUrl() {
    return /^(?:\/u\/\d+)?\/app\/?$/.test(location.pathname);
  }

  function isClickable(el) {
    if (!el || !el.isConnected) return false;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    try {
      if (el.matches && el.matches(':disabled')) return false;
      if (el.closest && el.closest('[inert]')) return false;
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

  function findComposerForm() {
    return document.querySelector('form:has([role="textbox"])') || document.querySelector('form');
  }

  function findComposerTextbox(form) {
    const root = form || findComposerForm() || document;
    return (
      root.querySelector('[data-test-id="prompt-input"]') ||
      root.querySelector('[role="textbox"]')
    );
  }

  function findSendButton(form) {
    const root = form || findComposerForm();
    if (!root) return null;

    const byTestId = root.querySelector('button[data-test-id="send-button"]');
    if (byTestId) return byTestId;

    const buttons = root.querySelectorAll('button');
    for (const btn of buttons) {
      if (btn.getAttribute('data-test-id') === 'stop-button') continue;
      const label = (btn.getAttribute('aria-label') || '').trim().toLowerCase();
      if (
        label === '发送消息' ||
        label === '发送' ||
        label === 'send message' ||
        label === 'send' ||
        label.includes('发送消息') ||
        label.includes('send message')
      ) {
        return btn;
      }
    }
    return null;
  }

  function isExtensionOwnedNode(node, toast, mcpRoot) {
    if (!node) return false;
    if (toast && (node === toast || toast.contains(node))) return true;
    if (mcpRoot && (node === mcpRoot || mcpRoot.contains(node))) return true;
    return false;
  }

  function pickHigherPriorityReason(current, incoming) {
    if (!current) return incoming;
    const curP = REASON_PRIORITY[current] ?? 0;
    const nextP = REASON_PRIORITY[incoming] ?? 0;
    return nextP >= curP ? incoming : current;
  }

  function scheduleWatcher(sub, reason) {
    if (sub.disposed) return;
    if (typeof sub.isEnabled === 'function' && !sub.isEnabled()) return;

    sub.pendingReason = pickHigherPriorityReason(sub.pendingReason, reason);

    if (sub.mode === 'raf') {
      if (sub.rafId) return;
      sub.rafId = requestAnimationFrame(() => {
        sub.rafId = 0;
        const fireReason = sub.pendingReason || reason;
        sub.pendingReason = '';
        if (sub.disposed) return;
        if (typeof sub.isEnabled === 'function' && !sub.isEnabled()) return;
        try {
          sub.callback(fireReason);
        } catch (e) {
          console.warn('[GeminiWebKit:UI] watcher error:', e);
        }
      });
      return;
    }

    if (sub.timerId) return;
    sub.timerId = setTimeout(() => {
      sub.timerId = 0;
      const fireReason = sub.pendingReason || reason;
      sub.pendingReason = '';
      if (sub.disposed) return;
      if (typeof sub.isEnabled === 'function' && !sub.isEnabled()) return;
      try {
        sub.callback(fireReason);
      } catch (e) {
        console.warn('[GeminiWebKit:UI] watcher error:', e);
      }
    }, sub.delay);
  }

  function cancelWatcher(sub) {
    sub.pendingReason = '';
    if (sub.rafId) {
      cancelAnimationFrame(sub.rafId);
      sub.rafId = 0;
    }
    if (sub.timerId) {
      clearTimeout(sub.timerId);
      sub.timerId = 0;
    }
  }

  function notifyWatchers(reason, filterFn) {
    for (const sub of watchers) {
      if (sub.disposed) continue;
      if (typeof sub.isEnabled === 'function' && !sub.isEnabled()) continue;
      if (filterFn && !filterFn(sub)) continue;
      scheduleWatcher(sub, reason);
    }
  }

  function ensureSharedWatchInfrastructure() {
    if (!sharedEventsBound) {
      sharedEventsBound = true;

      window.addEventListener('gwk:route-change', () => {
        notifyWatchers('route', (sub) => sub.onRoute);
      });
      window.addEventListener('popstate', () => {
        notifyWatchers('popstate', (sub) => sub.onRoute);
      });
      window.addEventListener('resize', () => {
        notifyWatchers('resize', (sub) => sub.onResize);
      });
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
          notifyWatchers('visibility', (sub) => sub.onVisibility);
        }
      });
    }

    if (!sharedObserver && document.body) {
      sharedObserver = new MutationObserver((mutations) => {
        // 批量缓存扩展自有节点引用，避免在每条 MutationRecord 中重复查 DOM
        const toast = document.getElementById('gwk-toast');
        const mcpRoot = document.getElementById('gwk-mcp-root');

        let hasChildList = false;
        let hasAddedNodes = false;
        let changedAttrs = null;

        for (const m of mutations) {
          if (isExtensionOwnedNode(m.target, toast, mcpRoot)) continue;
          if (m.type === 'childList') {
            hasChildList = true;
            if (m.addedNodes && m.addedNodes.length > 0) {
              hasAddedNodes = true;
            }
          } else if (m.type === 'attributes' && m.attributeName) {
            if (!changedAttrs) changedAttrs = new Set();
            changedAttrs.add(m.attributeName);
          }
        }

        if (!hasChildList && !changedAttrs) return;

        for (const sub of watchers) {
          if (sub.disposed) continue;
          if (sub.mode === 'raf' ? sub.rafId : sub.timerId) continue;
          if (typeof sub.isEnabled === 'function' && !sub.isEnabled()) continue;

          let matched = false;
          if (sub.watchChildList) {
            matched = sub.requireAddedNodes ? hasAddedNodes : hasChildList;
          }
          if (!matched && changedAttrs && sub.attrSet) {
            for (const attr of changedAttrs) {
              if (sub.attrSet.has(attr)) {
                matched = true;
                break;
              }
            }
          }

          if (matched) {
            scheduleWatcher(sub, 'mutation');
          }
        }
      });

      sharedObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: WATCHED_ATTRIBUTES,
      });
    }
  }

  // ==================== 统一捕获新对话提交时间戳 ====================
  function markNewChatSubmit() {
    lastSubmitOnNewChatAt = Date.now();
    window.dispatchEvent(
      new CustomEvent('gwk:submit-new-chat', {
        detail: { ts: lastSubmitOnNewChatAt },
      })
    );
  }

  document.addEventListener(
    'keydown',
    (e) => {
      if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        !e.isComposing &&
        isNewChatUrl() &&
        e.target &&
        e.target.closest &&
        e.target.closest('[role="textbox"]')
      ) {
        markNewChatSubmit();
      }
    },
    true
  );

  document.addEventListener(
    'click',
    (e) => {
      if (!isNewChatUrl() || !e.target || !e.target.closest) return;
      const btn = e.target.closest('form button');
      if (!btn) return;
      const form = btn.closest('form');
      const sendBtn = findSendButton(form);
      if (sendBtn && (btn === sendBtn || sendBtn.contains(btn)) && isClickable(sendBtn)) {
        markNewChatSubmit();
      }
    },
    true
  );

  document.addEventListener(
    'submit',
    (e) => {
      if (isNewChatUrl() && e.target && e.target.matches && e.target.matches('form')) {
        markNewChatSubmit();
      }
    },
    true
  );

  // ==================== 导出公共 UI 工具 ====================
  window.__gwkUi = {
    createSvg(elements, size = 15, strokeWidth = 1.8) {
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', String(strokeWidth));
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.style.flexShrink = '0';
      for (const def of elements) {
        const node = document.createElementNS(SVG_NS, def.tag || 'path');
        for (const [k, v] of Object.entries(def)) {
          if (k !== 'tag') node.setAttribute(k, String(v));
        }
        svg.appendChild(node);
      }
      return svg;
    },

    isDarkTheme() {
      try {
        const bg = getComputedStyle(document.body).backgroundColor || '';
        const m = bg.match(/\d+/g);
        if (m && m.length >= 3) {
          const lum = 0.299 * Number(m[0]) + 0.587 * Number(m[1]) + 0.114 * Number(m[2]);
          return lum < 128;
        }
      } catch (_) {}
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    },

    isNewChatUrl,

    isNewChatPage() {
      if (!this.isNewChatUrl()) return false;
      const hasConversation = Boolean(document.querySelector('article'));
      const hasInputForm = Boolean(document.querySelector('form [role="textbox"]'));
      return !hasConversation && hasInputForm;
    },

    getLastNewChatSubmitAt() {
      return lastSubmitOnNewChatAt;
    },

    isClickable,
    findComposerForm,
    findComposerTextbox,
    findSendButton,

    isGenerating() {
      const stopBtn = document.querySelector('[data-test-id="stop-button"]');
      if (!stopBtn || !stopBtn.isConnected) return false;
      try {
        const rect = stopBtn.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      } catch (_) {
        return true;
      }
    },

    watchPage(callback, options = {}) {
      if (typeof callback !== 'function') {
        return { trigger() {}, cancel() {}, dispose() {} };
      }

      ensureSharedWatchInfrastructure();

      const sub = {
        callback,
        mode: options.mode === 'raf' ? 'raf' : 'timeout',
        delay: typeof options.delay === 'number' && options.delay >= 0 ? options.delay : 80,
        watchChildList: options.watchChildList !== false,
        requireAddedNodes: Boolean(options.requireAddedNodes),
        attrSet:
          Array.isArray(options.attributeFilter) && options.attributeFilter.length > 0
            ? new Set(options.attributeFilter)
            : null,
        onRoute: options.onRoute !== false,
        onVisibility: options.onVisibility !== false,
        onResize: Boolean(options.onResize),
        isEnabled: typeof options.isEnabled === 'function' ? options.isEnabled : null,
        pendingReason: '',
        rafId: 0,
        timerId: 0,
        disposed: false,
      };

      watchers.add(sub);

      return {
        trigger(reason = 'manual') {
          scheduleWatcher(sub, reason);
        },
        cancel() {
          cancelWatcher(sub);
        },
        dispose() {
          sub.disposed = true;
          cancelWatcher(sub);
          watchers.delete(sub);
        },
      };
    },

    showToast(msg, duration = 4000) {
      if (!document.body) return;
      let toast = document.getElementById('gwk-toast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'gwk-toast';
        document.body.appendChild(toast);
      }
      toast.textContent = msg;
      toast.setAttribute('data-show', 'true');
      clearTimeout(toast.__timer);
      toast.__timer = setTimeout(() => {
        toast.setAttribute('data-show', 'false');
      }, duration);
    },
  };
})();
