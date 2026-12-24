(function () {
  'use strict';

  if (window.__gwkMain) return;

  const xhrInterceptors = [];
  const firstMessageProviders = [];

  let lastSubmitOnNewChatAt = 0;
  // 按首轮会话（SID 或提交时间戳）缓存本次要注入的提示词快照，保证同会话内 INIT/START 一致
  let activeFirstMessageSession = null;

  function isNewChatUrl() {
    return /^(?:\/u\/\d+)?\/app\/?$/.test(location.pathname);
  }

  function hasContinuationId(obj) {
    if (!obj || typeof obj !== 'object') return false;
    return Boolean(obj.conversationContinuationIdentifiers?.conversationId);
  }

  function isWithinFirstMessageWindow() {
    return isNewChatUrl() || Date.now() - lastSubmitOnNewChatAt < 4000;
  }

  function applyPrompt(text, spec) {
    if (!spec || typeof spec.text !== 'string') return text;
    const extra = spec.text.trim();
    if (!extra || typeof text !== 'string' || !text.trim()) return text;
    if (text.includes(extra)) return text;

    const sep = spec.separator ?? '\n\n';
    if (spec.position === 'prefix') {
      return extra + sep + text;
    }
    return text + sep + extra;
  }

  function applyAllPrompts(text, snapshots) {
    let out = text;
    const applied = [];
    for (const item of snapshots) {
      const next = applyPrompt(out, item.spec);
      if (next !== out) {
        out = next;
        applied.push(item);
      }
    }
    return { text: out, applied };
  }

  function findQueryTargetRecursive(node, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 8) return null;
    if (hasContinuationId(node)) return null;

    if (
      node.query &&
      typeof node.query === 'object' &&
      typeof node.query.text === 'string' &&
      node.query.text.trim()
    ) {
      return node.query;
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') {
        const hit = findQueryTargetRecursive(val, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  }

  function getSessionKey(url) {
    let sid = null;
    try {
      sid = new URL(url, location.origin).searchParams.get('SID');
    } catch (_) {}
    if (sid) return `sid:${sid}`;
    return `ts:${lastSubmitOnNewChatAt || 'single'}`;
  }

  function resolveFirstMessageSession(url) {
    if (firstMessageProviders.length === 0) return null;

    const key = getSessionKey(url);
    if (activeFirstMessageSession) {
      if (activeFirstMessageSession.key === key) {
        return activeFirstMessageSession.snapshots.length > 0 ? activeFirstMessageSession : null;
      }
      // INIT 阶段无 SID（ts:...）而 START 阶段带 SID（sid:...）时，在同一提交窗口内平滑升级会话键
      if (
        activeFirstMessageSession.key.startsWith('ts:') &&
        key.startsWith('sid:') &&
        isWithinFirstMessageWindow()
      ) {
        activeFirstMessageSession.key = key;
        return activeFirstMessageSession.snapshots.length > 0 ? activeFirstMessageSession : null;
      }
    }

    if (!isWithinFirstMessageWindow()) {
      activeFirstMessageSession = null;
      return null;
    }

    const snapshots = [];
    for (const provider of firstMessageProviders) {
      try {
        const spec = provider.fn({ url, sessionKey: key });
        if (spec && typeof spec.text === 'string' && spec.text.trim()) {
          snapshots.push({ id: provider.id, spec });
        }
      } catch (e) {
        console.warn(`[GeminiWebKit:MAIN] prompt provider "${provider.id}" error:`, e);
      }
    }

    activeFirstMessageSession = { key, snapshots };
    return snapshots.length > 0 ? activeFirstMessageSession : null;
  }

  function notifyApplied(applied, stage, sessionKey) {
    for (const item of applied) {
      if (typeof item.spec.onInjected === 'function') {
        try {
          item.spec.onInjected(stage, sessionKey);
        } catch (e) {
          console.warn(`[GeminiWebKit:MAIN] onInjected "${item.id}" error:`, e);
        }
      }
    }
  }

  function patchFirstMessageBody(body, url) {
    if (
      firstMessageProviders.length === 0 ||
      !url.includes('/v1/executeGraphqlStream') ||
      typeof body !== 'string' ||
      !body.includes('___data__=')
    ) {
      return body;
    }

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
      const pendingNotifications = [];

      // 1. 兼容 sessionRequest.initialRequest
      const tmpl = outer?.sessionRequest?.initialRequest?.sessionStart?.bard?.requestTemplate;
      if (tmpl) {
        if (hasContinuationId(tmpl)) {
          activeFirstMessageSession = null;
          return part;
        }
        if (typeof tmpl.query?.text === 'string' && tmpl.query.text.trim()) {
          const session = resolveFirstMessageSession(url);
          if (session) {
            const result = applyAllPrompts(tmpl.query.text, session.snapshots);
            if (result.applied.length > 0) {
              tmpl.query.text = result.text;
              changed = true;
              pendingNotifications.push({
                applied: result.applied,
                stage: 'INIT',
                sessionKey: session.key,
              });
            }
          }
        }
      }

      // 2. 主请求 start.variablesJson（仅在确认存在非空 query.text 后才解析快照）
      const start = outer?.start;
      if (start && typeof start.variablesJson === 'string') {
        try {
          const vars = JSON.parse(start.variablesJson);
          const req = vars?.input?.request;
          if (hasContinuationId(req)) {
            activeFirstMessageSession = null;
            return part;
          }

          let queryTarget = null;
          if (req && typeof req.query?.text === 'string' && req.query.text.trim()) {
            queryTarget = req.query;
          } else {
            queryTarget = findQueryTargetRecursive(vars);
          }

          if (queryTarget) {
            const session = resolveFirstMessageSession(url);
            if (session) {
              const result = applyAllPrompts(queryTarget.text, session.snapshots);
              if (result.applied.length > 0) {
                queryTarget.text = result.text;
                start.variablesJson = JSON.stringify(vars);
                changed = true;
                pendingNotifications.push({
                  applied: result.applied,
                  stage: 'START',
                  sessionKey: session.key,
                });
              }
            }
          }
        } catch (e) {
          console.warn('[GeminiWebKit:MAIN] variablesJson parse error:', e);
        }
      }

      if (changed) {
        modifiedAny = true;
        for (const item of pendingNotifications) {
          notifyApplied(item.applied, item.stage, item.sessionKey);
        }
        return rawKey + '=' + encodeURIComponent(JSON.stringify(outer));
      }
      return part;
    });

    return modifiedAny ? nextParts.join('&') : body;
  }

  const api = {
    registerXhrInterceptor(fn) {
      if (typeof fn === 'function') {
        xhrInterceptors.push(fn);
      }
    },
    registerFirstMessagePrompt(id, providerFn) {
      if (typeof id !== 'string' || !id.trim() || typeof providerFn !== 'function') return;
      const idx = firstMessageProviders.findIndex((p) => p.id === id);
      if (idx >= 0) {
        firstMessageProviders[idx].fn = providerFn;
      } else {
        firstMessageProviders.push({ id, fn: providerFn });
      }
    },
    isNewChatUrl,
  };

  window.__gwkMain = api;

  // 接收 ISOLATED 世界的新对话提交时间戳（兼容旧事件名）
  const onMarkSubmit = (e) => {
    lastSubmitOnNewChatAt = Number(e?.detail?.ts) || Date.now();
    activeFirstMessageSession = null;
  };
  window.addEventListener('gwk:submit-new-chat', onMarkSubmit);
  window.addEventListener('gwk:mcp:mark-submit', onMarkSubmit);

  // 浏览器前进/后退回到新对话页时清空会话快照
  window.addEventListener('popstate', () => {
    if (isNewChatUrl()) activeFirstMessageSession = null;
  });

  // 统一监听 SPA 路由跳转并向 ISOLATED 世界派发事件
  const origPushState = history.pushState;
  const origReplaceState = history.replaceState;
  history.pushState = function () {
    const ret = origPushState.apply(this, arguments);
    if (isNewChatUrl()) activeFirstMessageSession = null;
    window.dispatchEvent(new CustomEvent('gwk:route-change'));
    return ret;
  };
  history.replaceState = function () {
    const ret = origReplaceState.apply(this, arguments);
    if (isNewChatUrl()) activeFirstMessageSession = null;
    window.dispatchEvent(new CustomEvent('gwk:route-change'));
    return ret;
  };

  // 统一 Hook XMLHttpRequest，先运行首条消息提示词管线，再按注册顺序运行自定义拦截器
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__gwkMethod = method;
    this.__gwkUrl = typeof url === 'string' ? url : String(url || '');
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (body) {
    let outBody = body;
    const ctx = {
      method: this.__gwkMethod || 'GET',
      url: this.__gwkUrl || '',
    };

    try {
      outBody = patchFirstMessageBody(outBody, ctx.url);
    } catch (e) {
      console.warn('[GeminiWebKit:MAIN] first-message injector error:', e);
    }

    for (const interceptor of xhrInterceptors) {
      try {
        const next = interceptor(outBody, ctx);
        if (next !== undefined) {
          outBody = next;
        }
      } catch (e) {
        console.warn('[GeminiWebKit:MAIN] interceptor error:', e);
      }
    }

    return origSend.call(this, outBody);
  };
})();
