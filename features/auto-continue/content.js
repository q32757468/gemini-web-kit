(function () {
  'use strict';

  const ui = window.__gwkUi;
  const defaults = globalThis.__gwkDefaults;
  if (!ui || !defaults || window.__gwkAutoContinueInstalled) return;
  window.__gwkAutoContinueInstalled = true;

  const DEFAULT_AUTO_CONTINUE_CONFIG = defaults.autoContinue;

  const TARGET_TYPE = 'gwk-json';
  const TARGET_REASON = 'tool limit';

  const SCAN_DELAY_MS = 150;
  const TRIGGER_SETTLE_MS = 300;
  const SELECTION_SETTLE_MS = 50;
  const SEND_SETTLE_MS = 150;

  let config = { ...DEFAULT_AUTO_CONTINUE_CONFIG };
  let configLoaded = false;
  let pageWatcher = null;
  let scheduledTimer = 0;
  let scheduledKey = '';

  const handledNodes = new WeakSet();
  const handledTurnIds = new Set();
  const activeTimers = new Set();

  function log(...args) {
    if (config.debug) console.log('[GeminiWebKit:AutoContinue]', ...args);
  }

  function syncConfigToMain() {
    window.dispatchEvent(
      new CustomEvent('gwk:auto-continue:sync-config', {
        detail: {
          enabled: config.enabled,
          position: config.position,
          separator: config.separator,
          promptText: config.promptText,
          debug: config.debug,
        },
      })
    );
  }

  function addTimer(fn, ms) {
    const id = setTimeout(() => {
      activeTimers.delete(id);
      fn();
    }, ms);
    activeTimers.add(id);
    return id;
  }

  function cancelPending() {
    if (pageWatcher) pageWatcher.cancel();
    if (scheduledTimer) {
      clearTimeout(scheduledTimer);
      scheduledTimer = 0;
    }
    scheduledKey = '';
    for (const id of activeTimers) {
      clearTimeout(id);
    }
    activeTimers.clear();
  }

  function isTargetToolLimitJson(raw) {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
    try {
      const obj = JSON.parse(trimmed);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
      const keys = Object.keys(obj);
      return (
        keys.length === 2 &&
        obj.type === TARGET_TYPE &&
        obj.reason === TARGET_REASON
      );
    } catch (_) {
      return false;
    }
  }

  function isIgnorableTrailingElement(el) {
    if (!el) return true;
    return Boolean(
      el.closest(
        '[role="toolbar"], button, [aria-hidden="true"], script, style, template, noscript'
      )
    );
  }

  function hasNonCodeContentOutside(parent, cur) {
    if (parent.querySelectorAll('pre').length > 1) return true;
    const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      if (cur.contains(node)) continue;
      const el = node.parentElement;
      if (!el || isIgnorableTrailingElement(el)) continue;
      // 代码块自身头部标签（如 JSON / Tree / 代码）通常带 data-testid="code-block-header-label"
      if (el.closest('[data-testid="code-block-header-shell"], [data-testid="code-block-header-label"]')) {
        continue;
      }
      return true;
    }
    return false;
  }

  function findCodeBlockContainer(turnContainer, codeEl) {
    const streamBlock = codeEl.closest('[data-stream-block]');
    if (streamBlock && turnContainer.contains(streamBlock)) {
      return streamBlock;
    }

    const pre = codeEl.closest('pre') || codeEl;
    let cur = pre;
    while (cur.parentElement && cur.parentElement !== turnContainer) {
      const parent = cur.parentElement;
      const hasOtherBodyBlock = Boolean(
        parent.querySelector('p, h1, h2, h3, h4, h5, h6, ul, ol, table, blockquote')
      );
      if (hasOtherBodyBlock || hasNonCodeContentOutside(parent, cur)) break;
      cur = parent;
    }
    return cur;
  }

  function isCodeBlockAtResponseEnd(turnContainer, codeEl) {
    const blockContainer = findCodeBlockContainer(turnContainer, codeEl);
    const walker = document.createTreeWalker(turnContainer, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      const pos = blockContainer.compareDocumentPosition(node);
      // 仅检查位于代码块容器之后的文本节点
      if (!(pos & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      if (pos & Node.DOCUMENT_POSITION_CONTAINED_BY) continue;

      const parent = node.parentElement;
      if (!parent || isIgnorableTrailingElement(parent)) continue;

      return false;
    }
    return true;
  }

  function getLastTurnInfo() {
    const nodes = document.querySelectorAll(
      '[data-test-id="user-query"], [data-test-id="model-response"]'
    );
    if (!nodes.length) return null;

    const last = nodes[nodes.length - 1];
    if (last.getAttribute('data-test-id') !== 'model-response') return null;

    const turnEl =
      last.querySelector('[data-model-response-turn-id]') ||
      last.closest('[data-model-response-turn-id]');
    const turnId = turnEl ? turnEl.getAttribute('data-model-response-turn-id') || '' : '';

    return {
      responseEl: last,
      turnContainer: turnEl || last,
      turnId,
    };
  }

  function isResponseMatched(info) {
    if (!info || !info.responseEl || !info.responseEl.isConnected) return false;
    if (handledNodes.has(info.responseEl)) return false;
    if (info.turnId && handledTurnIds.has(info.turnId)) return false;

    // 确认本轮回答已渲染完成（底部操作栏出现且无停止按钮）
    if (ui.isGenerating()) return false;
    if (!info.responseEl.querySelector('[role="toolbar"]')) return false;

    let codeNodes = info.turnContainer.querySelectorAll('pre code[data-testid="code-content"]');
    if (!codeNodes.length) {
      codeNodes = info.turnContainer.querySelectorAll('pre code, pre:not(:has(code))');
    }
    if (!codeNodes.length) return false;

    const lastCode = codeNodes[codeNodes.length - 1];
    if (!isTargetToolLimitJson(lastCode.textContent)) return false;
    if (!isCodeBlockAtResponseEnd(info.turnContainer, lastCode)) return false;

    return true;
  }

  function getNormalizedTextboxText(tb) {
    if (!tb) return '';
    return (tb.innerText || tb.textContent || '').replace(/[\u200B\uFEFF]/g, '').trim();
  }

  function isOtherEditableFocused(tb) {
    const active = document.activeElement;
    if (!active || active === tb || tb.contains(active)) return false;
    const tag = active.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return true;
    return Boolean(active.isContentEditable);
  }

  function moveCaretToStart(tb) {
    const walker = document.createTreeWalker(tb, NodeFilter.SHOW_TEXT);
    const firstText = walker.nextNode();
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    if (firstText) {
      range.setStart(firstText, 0);
      range.collapse(true);
    } else {
      range.selectNodeContents(tb);
      range.collapse(true);
    }
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  }

  function insertTextAtCaret(tb, text) {
    const before = tb.innerText || tb.textContent || '';
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const ev = new ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      tb.dispatchEvent(ev);
    } catch (e) {
      log('paste 事件派发失败，降级使用 execCommand:', e);
    }

    const afterPaste = tb.innerText || tb.textContent || '';
    if (afterPaste !== before) return true;

    if (document.activeElement !== tb && !tb.contains(document.activeElement)) {
      return false;
    }

    try {
      return document.execCommand('insertText', false, text);
    } catch (_) {
      return false;
    }
  }

  function isContextStillValid(context) {
    if (!config.enabled) return false;
    if (!context || location.pathname !== context.pathname) return false;
    if (!context.responseEl || !context.responseEl.isConnected) return false;
    return true;
  }

  function fillAndTrySend(continueText, context) {
    if (!isContextStillValid(context)) return;

    const form = ui.findComposerForm();
    const tb = ui.findComposerTextbox(form);
    if (!form || !tb || !tb.isConnected) {
      log('未找到输入框，跳过自动继续');
      return;
    }

    const existing = getNormalizedTextboxText(tb);
    const hasExisting = existing.length > 0;
    const alreadyPrefixed =
      existing === continueText ||
      existing.startsWith(`${continueText}\n`) ||
      existing.startsWith(`${continueText}\r\n`);

    const finalizeSend = () => {
      addTimer(() => {
        if (!isContextStillValid(context)) {
          log('页面路由或对话上下文已变化，取消自动发送');
          return;
        }
        if (ui.isGenerating()) {
          log('当前正在生成中，不强行发送');
          return;
        }
        const curForm = ui.findComposerForm() || form;
        const sendBtn = ui.findSendButton(curForm);
        if (!sendBtn || !ui.isClickable(sendBtn)) {
          log('发送按钮当前不可发送，已保留输入内容，不强行发送');
          return;
        }
        log('点击发送按钮自动继续');
        sendBtn.click();
        if (config.showToast) {
          ui.showToast(`✓ 检测到工具上限，已自动发送“${continueText}”`, 3000);
        }
      }, SEND_SETTLE_MS);
    };

    if (alreadyPrefixed) {
      log('输入框开头已包含继续文案，直接尝试检查发送按钮');
      finalizeSend();
      return;
    }

    tb.focus();

    if (hasExisting) {
      // 输入框已有内容时，先把光标同步到最开头，再插入“继续\n”
      moveCaretToStart(tb);
      addTimer(() => {
        if (!isContextStillValid(context) || !tb.isConnected) return;
        if (isOtherEditableFocused(tb)) {
          log('焦点已切换到其他输入控件，跳过插入');
          return;
        }
        if (document.activeElement !== tb && !tb.contains(document.activeElement)) {
          tb.focus();
          moveCaretToStart(tb);
        }
        const ok = insertTextAtCaret(tb, `${continueText}\n`);
        log('已在已有文本开头插入继续并换行:', ok);
        finalizeSend();
      }, SELECTION_SETTLE_MS);
    } else {
      const ok = insertTextAtCaret(tb, continueText);
      log('已向空输入框写入继续:', ok);
      finalizeSend();
    }
  }

  function scheduleContinue(info) {
    const key = info.turnId || '__last_node__';
    if (scheduledTimer && scheduledKey === key) return;

    if (scheduledTimer) {
      clearTimeout(scheduledTimer);
      scheduledTimer = 0;
    }

    const triggerPathname = location.pathname;
    scheduledKey = key;
    scheduledTimer = setTimeout(() => {
      scheduledTimer = 0;
      scheduledKey = '';

      if (!config.enabled || location.pathname !== triggerPathname) return;
      const latest = getLastTurnInfo();
      if (!latest || latest.responseEl !== info.responseEl) return;
      if (!isResponseMatched(latest)) return;

      // 标记本轮已处理，防止发送按钮暂不可用时反复抢焦点或重复插入
      handledNodes.add(latest.responseEl);
      if (latest.turnId) handledTurnIds.add(latest.turnId);

      const text =
        typeof config.continueText === 'string' && config.continueText.trim()
          ? config.continueText.trim()
          : DEFAULT_AUTO_CONTINUE_CONFIG.continueText;

      log('命中工具调用上限 JSON，准备自动继续', { turnId: latest.turnId, text });
      fillAndTrySend(text, {
        pathname: triggerPathname,
        responseEl: latest.responseEl,
      });
    }, TRIGGER_SETTLE_MS);
  }

  function scanAndContinue(reason) {
    if (!configLoaded || !config.enabled) return;
    if (reason === 'route' || reason === 'popstate') {
      cancelPending();
    }

    const info = getLastTurnInfo();
    if (!isResponseMatched(info)) return;

    scheduleContinue(info);
  }

  function start() {
    pageWatcher = ui.watchPage(scanAndContinue, {
      mode: 'timeout',
      delay: SCAN_DELAY_MS,
      requireAddedNodes: false,
      attributeFilter: ['disabled', 'aria-disabled'],
      onRoute: true,
      onVisibility: true,
      isEnabled: () => configLoaded && config.enabled,
    });

    chrome.storage.local.get(['autoContinue'], (stored) => {
      config = { ...DEFAULT_AUTO_CONTINUE_CONFIG, ...(stored.autoContinue || {}) };
      configLoaded = true;
      syncConfigToMain();
      log('已加载配置:', config);
      if (config.enabled) {
        pageWatcher.trigger('init');
      }
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes.autoContinue) return;
      config = { ...DEFAULT_AUTO_CONTINUE_CONFIG, ...(changes.autoContinue.newValue || {}) };
      configLoaded = true;
      syncConfigToMain();
      log('配置已更新:', config);
      if (config.enabled) {
        pageWatcher.trigger('config');
      } else {
        cancelPending();
      }
    });
  }

  start();
})();
