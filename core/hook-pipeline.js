(function () {
  'use strict';

  if (window.__gwkMain) return;

  const xhrInterceptors = [];

  const api = {
    registerXhrInterceptor(fn) {
      if (typeof fn === 'function') {
        xhrInterceptors.push(fn);
      }
    },
    isNewChatUrl() {
      return /^(?:\/u\/\d+)?\/app\/?$/.test(location.pathname);
    },
  };

  window.__gwkMain = api;

  // 统一监听 SPA 路由跳转并向 ISOLATED 世界派发事件
  const origPushState = history.pushState;
  const origReplaceState = history.replaceState;
  history.pushState = function () {
    const ret = origPushState.apply(this, arguments);
    window.dispatchEvent(new CustomEvent('gwk:route-change'));
    return ret;
  };
  history.replaceState = function () {
    const ret = origReplaceState.apply(this, arguments);
    window.dispatchEvent(new CustomEvent('gwk:route-change'));
    return ret;
  };

  // 统一 Hook XMLHttpRequest，按注册顺序运行各功能拦截器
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
