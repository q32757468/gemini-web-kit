(function () {
  'use strict';

  const core = window.__gwkMain;
  const defaults = globalThis.__gwkDefaults;
  if (!core || !defaults || window.__gwkAutoContinueHookInstalled) return;
  window.__gwkAutoContinueHookInstalled = true;

  const DEFAULT_AUTO_CONTINUE_CONFIG = defaults.autoContinue;

  let state = {
    enabled: DEFAULT_AUTO_CONTINUE_CONFIG.enabled,
    position: DEFAULT_AUTO_CONTINUE_CONFIG.position,
    separator: DEFAULT_AUTO_CONTINUE_CONFIG.separator,
    promptText: DEFAULT_AUTO_CONTINUE_CONFIG.promptText,
    debug: DEFAULT_AUTO_CONTINUE_CONFIG.debug,
  };

  function log(...args) {
    if (state.debug) console.log('[GeminiWebKit:AutoContinue:MAIN]', ...args);
  }

  window.addEventListener('gwk:auto-continue:sync-config', (e) => {
    const d = e && e.detail;
    if (!d || typeof d !== 'object') return;
    state = { ...state, ...d };
  });

  core.registerFirstMessagePrompt('auto-continue', () => {
    if (!state.enabled) return null;
    const text =
      typeof state.promptText === 'string' && state.promptText.trim()
        ? state.promptText.trim()
        : DEFAULT_AUTO_CONTINUE_CONFIG.promptText;

    return {
      text,
      position: state.position,
      separator: state.separator,
      onInjected(stage) {
        log(`已注入 ${stage} 工具调用补充提示词`);
      },
    };
  });
})();
