(function () {
  'use strict';

  const core = window.__gwkMain;
  if (!core || window.__gwkMcpHookInstalled) return;
  window.__gwkMcpHookInstalled = true;

  const DEFAULT_TEMPLATE =
    '【@Mcp Route Proxy 当前mcp id 为 "{{id}}"，后续需要使用mcp工具时使用这个id】';

  let state = {
    enabled: true,
    position: 'suffix',
    separator: '\n\n',
    promptTemplate: DEFAULT_TEMPLATE,
    debug: false,
  };

  // 一次性消费凭证：{ id: string, sid: string | null, injected: boolean } | null
  let pending = null;
  let lastSubmitOnNewChatAt = 0;

  function log(...args) {
    if (state.debug) console.log('[GeminiWebKit:MCP:MAIN]', ...args);
  }

  function buildPrompt(id) {
    const tpl =
      typeof state.promptTemplate === 'string' && state.promptTemplate.trim()
        ? state.promptTemplate
        : DEFAULT_TEMPLATE;
    return tpl.includes('{{id}}') ? tpl.replaceAll('{{id}}', id) : tpl;
  }

  function hasContinuationId(obj) {
    if (!obj || typeof obj !== 'object') return false;
    return Boolean(obj.conversationContinuationIdentifiers?.conversationId);
  }

  function applyPrompt(text, extra) {
    if (!extra || typeof text !== 'string' || !text.trim()) return text;
    const sep = state.separator ?? '\n\n';
    if (state.position === 'prefix') {
      if (text.startsWith(extra + sep)) return text;
      return extra + sep + text;
    }
    if (text.endsWith(sep + extra)) return text;
    return text + sep + extra;
  }

  function patchQueryTextRecursive(node, extra, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 8) return false;
    if (hasContinuationId(node)) return false;

    if (
      node.query &&
      typeof node.query === 'object' &&
      typeof node.query.text === 'string' &&
      node.query.text.trim()
    ) {
      const next = applyPrompt(node.query.text, extra);
      if (next !== node.query.text) {
        node.query.text = next;
        return true;
      }
      return false;
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') {
        if (patchQueryTextRecursive(val, extra, depth + 1)) return true;
      }
    }
    return false;
  }

  function canConsumePending(url) {
    if (!pending) return false;

    let sid = null;
    try {
      sid = new URL(url, location.origin).searchParams.get('SID');
    } catch (_) {}

    if (pending.sid === null) {
      const allowWindow = core.isNewChatUrl() || Date.now() - lastSubmitOnNewChatAt < 4000;
      if (!allowWindow) {
        pending = null;
        return false;
      }
      pending.sid = sid || '__single_shot__';
      return true;
    }

    if (sid && sid === pending.sid) {
      return true;
    }

    // 进入新的 BrowserChannel 会话（第二轮对话）：核销凭证
    pending = null;
    return false;
  }

  function notifyInjected(id, stage) {
    window.dispatchEvent(
      new CustomEvent('gwk:mcp:injected', {
        detail: { id, stage },
      })
    );
  }

  function patchFormBody(body, url) {
    if (!pending) return body;
    const extraPrompt = buildPrompt(pending.id);
    const parts = body.split('&');
    let modifiedAny = false;

    const nextParts = parts.map((part) => {
      const eqIdx = part.indexOf('=');
      if (eqIdx === -1) return part;

      const rawKey = part.slice(0, eqIdx);
      if (!/^req\d+___data__$/.test(rawKey)) return part;

      const rawVal = part.slice(eqIdx + 1);
      let outer;
      try {
        outer = JSON.parse(decodeURIComponent(rawVal.replace(/\+/g, ' ')));
      } catch (_) {
        return part;
      }

      let changed = false;

      // 1. 兼容 sessionRequest.initialRequest
      const tmpl = outer?.sessionRequest?.initialRequest?.sessionStart?.bard?.requestTemplate;
      if (tmpl) {
        if (hasContinuationId(tmpl)) {
          pending = null;
          return part;
        }
        if (typeof tmpl.query?.text === 'string' && tmpl.query.text.trim() && canConsumePending(url)) {
          const next = applyPrompt(tmpl.query.text, extraPrompt);
          if (next !== tmpl.query.text) {
            tmpl.query.text = next;
            changed = true;
            pending.injected = true;
            log('已注入 INIT query.text');
            notifyInjected(pending.id, 'INIT');
          }
        }
      }

      // 2. 主请求 start.variablesJson（含递归兜底）
      const start = outer?.start;
      if (start && typeof start.variablesJson === 'string') {
        try {
          const vars = JSON.parse(start.variablesJson);
          const req = vars?.input?.request;
          if (hasContinuationId(req)) {
            pending = null;
            return part;
          }
          if (canConsumePending(url)) {
            let hit = false;
            if (req && typeof req.query?.text === 'string' && req.query.text.trim()) {
              const next = applyPrompt(req.query.text, extraPrompt);
              if (next !== req.query.text) {
                req.query.text = next;
                hit = true;
              }
            } else {
              hit = patchQueryTextRecursive(vars, extraPrompt);
            }
            if (hit) {
              start.variablesJson = JSON.stringify(vars);
              changed = true;
              pending.injected = true;
              log('已注入 START query.text');
              notifyInjected(pending.id, 'START');
            }
          }
        } catch (e) {
          log('variablesJson 解析失败:', e);
        }
      }

      if (changed) {
        modifiedAny = true;
        return rawKey + '=' + encodeURIComponent(JSON.stringify(outer));
      }
      return part;
    });

    return modifiedAny ? nextParts.join('&') : body;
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
    pending = clean ? { id: clean, sid: null, injected: false } : null;
    log('同步选中 MCP ID:', clean || '(无)');
  });

  window.addEventListener('gwk:mcp:mark-submit', (e) => {
    lastSubmitOnNewChatAt = Number(e?.detail?.ts) || Date.now();
  });

  window.addEventListener('gwk:mcp:clear-unused', () => {
    if (pending && pending.sid === null) {
      pending = null;
      log('离开新对话页且未发送，已作废凭证');
    }
  });

  // 注册到核心 XHR 拦截管线
  core.registerXhrInterceptor((body, ctx) => {
    if (
      !state.enabled ||
      !pending ||
      !ctx.url.includes('/v1/executeGraphqlStream') ||
      typeof body !== 'string' ||
      !body.includes('___data__=')
    ) {
      return body;
    }
    return patchFormBody(body, ctx.url);
  });
})();
