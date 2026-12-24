(function () {
  'use strict';

  const core = window.__gwkMain;
  const defaults = globalThis.__gwkDefaults;
  if (!core || !defaults || window.__gwkMcpHookInstalled) return;
  window.__gwkMcpHookInstalled = true;

  const DEFAULT_MCP_CONFIG = defaults.mcp;

  let state = {
    enabled: DEFAULT_MCP_CONFIG.enabled,
    position: DEFAULT_MCP_CONFIG.position,
    separator: DEFAULT_MCP_CONFIG.separator,
    promptTemplate: DEFAULT_MCP_CONFIG.promptTemplate,
    debug: DEFAULT_MCP_CONFIG.debug,
  };

  // 一次性消费凭证：{ id: string, sessionKey: string | null } | null
  let pending = null;

  function log(...args) {
    if (state.debug) console.log('[GeminiWebKit:MCP:MAIN]', ...args);
  }

  function buildPrompt(id) {
    const tpl =
      typeof state.promptTemplate === 'string' && state.promptTemplate.trim()
        ? state.promptTemplate
        : DEFAULT_MCP_CONFIG.promptTemplate;
    return tpl.includes('{{id}}') ? tpl.replaceAll('{{id}}', id) : tpl;
  }

  // ==================== 接收 ISOLATED 世界事件 ====================
  window.addEventListener('gwk:mcp:sync-config', (e) => {
    const d = e && e.detail;
    if (!d || typeof d !== 'object') return;
    state = { ...state, ...d };
  });

  window.addEventListener('gwk:mcp:set-selection', (e) => {
    const id = e?.detail?.id;
    const clean = typeof id === 'string' ? id.trim() : '';
    pending = clean ? { id: clean, sessionKey: null } : null;
    log('同步选中 MCP ID:', clean || '(无)');
  });

  window.addEventListener('gwk:mcp:clear-unused', () => {
    if (pending && pending.sessionKey === null) {
      pending = null;
      log('离开新对话页且未发送，已作废凭证');
    }
  });

  // 注册到核心首条消息提示词管线
  core.registerFirstMessagePrompt('mcp', ({ sessionKey }) => {
    if (!state.enabled || !pending) return null;

    if (pending.sessionKey !== null && pending.sessionKey !== sessionKey) {
      const canUpgrade =
        pending.sessionKey.startsWith('ts:') &&
        typeof sessionKey === 'string' &&
        sessionKey.startsWith('sid:');
      if (!canUpgrade) {
        pending = null;
        return null;
      }
    }

    const currentPending = pending;
    const targetId = currentPending.id;

    return {
      text: buildPrompt(targetId),
      position: state.position,
      separator: state.separator,
      onInjected(stage, activeSessionKey) {
        if (pending === currentPending) {
          pending.sessionKey = activeSessionKey || sessionKey;
        }
        log(`已注入 ${stage} query.text`);
        window.dispatchEvent(
          new CustomEvent('gwk:mcp:injected', {
            detail: { id: targetId, stage },
          })
        );
      },
    };
  });
})();
