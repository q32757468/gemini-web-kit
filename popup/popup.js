'use strict';

const {
  mcp: DEFAULT_MCP_CONFIG,
  autoApprove: DEFAULT_AUTO_APPROVE_CONFIG,
  autoContinue: DEFAULT_AUTO_CONTINUE_CONFIG,
} = globalThis.__gwkDefaults;

const elEnabled = document.getElementById('mcpEnabled');
const elApiUrl = document.getElementById('apiUrl');
const elPosition = document.getElementById('position');
const elTemplate = document.getElementById('promptTemplate');
const elDebug = document.getElementById('debug');
const elAutoApproveEnabled = document.getElementById('autoApproveEnabled');
const elAutoApproveShowToast = document.getElementById('autoApproveShowToast');
const elAutoContinueEnabled = document.getElementById('autoContinueEnabled');
const elAutoContinuePosition = document.getElementById('autoContinuePosition');
const elAutoContinueText = document.getElementById('autoContinueText');
const elAutoContinuePrompt = document.getElementById('autoContinuePrompt');
const elAutoContinueShowToast = document.getElementById('autoContinueShowToast');
const elTargetsList = document.getElementById('targetsList');
const elRefreshBtn = document.getElementById('refreshBtn');
const elSaveBtn = document.getElementById('saveBtn');
const elResetBtn = document.getElementById('resetBtn');
const elSaveStatus = document.getElementById('saveStatus');

function setStatus(text, duration = 2000) {
  elSaveStatus.textContent = text;
  clearTimeout(setStatus.__timer);
  setStatus.__timer = setTimeout(() => {
    elSaveStatus.textContent = '';
  }, duration);
}

function renderTargets(resp) {
  while (elTargetsList.firstChild) {
    elTargetsList.removeChild(elTargetsList.firstChild);
  }

  if (!resp || !resp.ok) {
    const span = document.createElement('span');
    span.className = 'target-chip';
    const dot = document.createElement('span');
    dot.className = 'dot err';
    const txt = document.createElement('span');
    txt.textContent = `接口离线（${resp?.error || '无法连接'}）`;
    span.append(dot, txt);
    elTargetsList.appendChild(span);
    return;
  }

  const list = Array.isArray(resp.targets) ? resp.targets : [];
  if (list.length === 0) {
    elTargetsList.textContent = '暂无可用实例';
    return;
  }

  for (const item of list) {
    const chip = document.createElement('span');
    chip.className = 'target-chip';
    chip.title = item.connected ? '已连接' : '待连接（可用）';

    const dot = document.createElement('span');
    dot.className = `dot ${item.connected ? 'ok' : 'standby'}`;

    const txt = document.createElement('span');
    txt.textContent = item.id;

    chip.append(dot, txt);
    elTargetsList.appendChild(chip);
  }
}

function refreshTargets(apiUrl) {
  elTargetsList.textContent = '正在检测…';
  chrome.runtime.sendMessage(
    {
      type: 'gwk:mcp:fetch-targets',
      apiUrl: apiUrl || elApiUrl.value.trim() || DEFAULT_MCP_CONFIG.apiUrl,
    },
    (resp) => {
      if (chrome.runtime.lastError) {
        renderTargets({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        renderTargets(resp);
      }
    }
  );
}

const STORAGE_KEYS = ['mcp', 'autoApprove', 'autoContinue'];
let settingsLoaded = false;
let lastLoadedApiUrl = DEFAULT_MCP_CONFIG.apiUrl;

function getNonEmptyString(val, fallback) {
  return typeof val === 'string' && val.trim() ? val.trim() : fallback;
}

function pickOverrides(next, defaults) {
  const overrides = {};
  for (const [key, value] of Object.entries(next)) {
    if (value !== defaults[key]) {
      overrides[key] = value;
    }
  }
  return overrides;
}

function loadSettings() {
  chrome.storage.local.get(STORAGE_KEYS, (stored) => {
    if (chrome.runtime.lastError) {
      setStatus('读取设置失败', 3000);
      return;
    }

    const cfg = { ...DEFAULT_MCP_CONFIG, ...(stored.mcp || {}) };
    const autoCfg = { ...DEFAULT_AUTO_APPROVE_CONFIG, ...(stored.autoApprove || {}) };
    const continueCfg = { ...DEFAULT_AUTO_CONTINUE_CONFIG, ...(stored.autoContinue || {}) };

    elEnabled.checked = Boolean(cfg.enabled);
    elApiUrl.value = getNonEmptyString(cfg.apiUrl, DEFAULT_MCP_CONFIG.apiUrl);
    elPosition.value = cfg.position === 'prefix' ? 'prefix' : 'suffix';
    elTemplate.value = getNonEmptyString(cfg.promptTemplate, DEFAULT_MCP_CONFIG.promptTemplate);
    elDebug.checked = Boolean(cfg.debug);

    elAutoApproveEnabled.checked = Boolean(autoCfg.enabled);
    elAutoApproveShowToast.checked = Boolean(autoCfg.showToast);

    elAutoContinueEnabled.checked = Boolean(continueCfg.enabled);
    elAutoContinuePosition.value = continueCfg.position === 'prefix' ? 'prefix' : 'suffix';
    elAutoContinueText.value = getNonEmptyString(
      continueCfg.continueText,
      DEFAULT_AUTO_CONTINUE_CONFIG.continueText
    );
    elAutoContinuePrompt.value = getNonEmptyString(
      continueCfg.promptText,
      DEFAULT_AUTO_CONTINUE_CONFIG.promptText
    );
    elAutoContinueShowToast.checked = Boolean(continueCfg.showToast);

    settingsLoaded = true;
    lastLoadedApiUrl = elApiUrl.value;
    refreshTargets(elApiUrl.value);
  });
}

function saveSettings({ refreshTargetsIfNeeded = false } = {}) {
  if (!settingsLoaded) return;

  const nextMcp = {
    enabled: elEnabled.checked,
    apiUrl: getNonEmptyString(elApiUrl.value, DEFAULT_MCP_CONFIG.apiUrl),
    position: elPosition.value === 'prefix' ? 'prefix' : 'suffix',
    separator: DEFAULT_MCP_CONFIG.separator,
    promptTemplate: getNonEmptyString(elTemplate.value, DEFAULT_MCP_CONFIG.promptTemplate),
    debug: elDebug.checked,
  };
  const nextAutoApprove = {
    enabled: elAutoApproveEnabled.checked,
    showToast: elAutoApproveShowToast.checked,
    debug: elDebug.checked,
  };
  const nextAutoContinue = {
    enabled: elAutoContinueEnabled.checked,
    position: elAutoContinuePosition.value === 'prefix' ? 'prefix' : 'suffix',
    separator: DEFAULT_AUTO_CONTINUE_CONFIG.separator,
    promptText: getNonEmptyString(
      elAutoContinuePrompt.value,
      DEFAULT_AUTO_CONTINUE_CONFIG.promptText
    ),
    continueText: getNonEmptyString(
      elAutoContinueText.value,
      DEFAULT_AUTO_CONTINUE_CONFIG.continueText
    ),
    showToast: elAutoContinueShowToast.checked,
    debug: elDebug.checked,
  };

  // 只持久化与默认值不同的用户覆写项，保证未修改字段能随 core/defaults.js 自动更新
  const entries = [
    ['mcp', pickOverrides(nextMcp, DEFAULT_MCP_CONFIG)],
    ['autoApprove', pickOverrides(nextAutoApprove, DEFAULT_AUTO_APPROVE_CONFIG)],
    ['autoContinue', pickOverrides(nextAutoContinue, DEFAULT_AUTO_CONTINUE_CONFIG)],
  ];

  const toSet = {};
  const toRemove = [];
  for (const [key, overrides] of entries) {
    if (Object.keys(overrides).length > 0) {
      toSet[key] = overrides;
    } else {
      toRemove.push(key);
    }
  }

  const done = () => {
    if (chrome.runtime.lastError) {
      setStatus('保存失败', 3000);
      return;
    }
    elApiUrl.value = nextMcp.apiUrl;
    elTemplate.value = nextMcp.promptTemplate;
    elAutoContinueText.value = nextAutoContinue.continueText;
    elAutoContinuePrompt.value = nextAutoContinue.promptText;
    setStatus('已保存');

    if (refreshTargetsIfNeeded || nextMcp.apiUrl !== lastLoadedApiUrl) {
      lastLoadedApiUrl = nextMcp.apiUrl;
      refreshTargets(nextMcp.apiUrl);
    }
  };

  const applyRemove = () => {
    if (chrome.runtime.lastError) {
      setStatus('保存失败', 3000);
      return;
    }
    if (toRemove.length > 0) {
      chrome.storage.local.remove(toRemove, done);
    } else {
      done();
    }
  };

  if (Object.keys(toSet).length > 0) {
    chrome.storage.local.set(toSet, applyRemove);
  } else {
    applyRemove();
  }
}

function initCollapsibleCards() {
  const toggles = document.querySelectorAll('.card-toggle[aria-controls]');
  for (const toggle of toggles) {
    const card = toggle.closest('.card');
    const bodyId = toggle.getAttribute('aria-controls');
    const body = bodyId ? document.getElementById(bodyId) : null;
    if (!card || !body) continue;

    const setExpanded = (expanded) => {
      card.setAttribute('data-expanded', expanded ? 'true' : 'false');
      toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      body.hidden = !expanded;
    };

    setExpanded(false);

    toggle.addEventListener('click', () => {
      const isExpanded = toggle.getAttribute('aria-expanded') === 'true';
      setExpanded(!isExpanded);
    });
  }
}

elEnabled.addEventListener('change', () => saveSettings({ refreshTargetsIfNeeded: false }));
elAutoApproveEnabled.addEventListener('change', () =>
  saveSettings({ refreshTargetsIfNeeded: false })
);
elAutoApproveShowToast.addEventListener('change', () =>
  saveSettings({ refreshTargetsIfNeeded: false })
);
elAutoContinueEnabled.addEventListener('change', () =>
  saveSettings({ refreshTargetsIfNeeded: false })
);
elAutoContinueShowToast.addEventListener('change', () =>
  saveSettings({ refreshTargetsIfNeeded: false })
);
elSaveBtn.addEventListener('click', () => saveSettings({ refreshTargetsIfNeeded: true }));
elRefreshBtn.addEventListener('click', () => refreshTargets());
elResetBtn.addEventListener('click', () => {
  chrome.storage.local.remove(STORAGE_KEYS, () => {
    if (chrome.runtime.lastError) {
      setStatus('恢复默认失败', 3000);
      return;
    }
    loadSettings();
    setStatus('已恢复默认');
  });
});

initCollapsibleCards();
loadSettings();
