'use strict';

const DEFAULT_MCP_CONFIG = {
  enabled: true,
  apiUrl: 'http://127.0.0.1:16002/api/targets',
  position: 'suffix',
  separator: '\n\n',
  promptTemplate:
    '【@Mcp Route Proxy 当前mcp id 为 "{{id}}"，后续需要使用mcp工具时使用这个id】',
  debug: false,
};

const DEFAULT_AUTO_APPROVE_CONFIG = {
  enabled: true,
  showToast: true,
  debug: false,
};

const elEnabled = document.getElementById('mcpEnabled');
const elApiUrl = document.getElementById('apiUrl');
const elPosition = document.getElementById('position');
const elTemplate = document.getElementById('promptTemplate');
const elDebug = document.getElementById('debug');
const elAutoApproveEnabled = document.getElementById('autoApproveEnabled');
const elAutoApproveShowToast = document.getElementById('autoApproveShowToast');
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

function loadSettings() {
  chrome.storage.local.get(
    { mcp: DEFAULT_MCP_CONFIG, autoApprove: DEFAULT_AUTO_APPROVE_CONFIG },
    (stored) => {
      const cfg = { ...DEFAULT_MCP_CONFIG, ...(stored.mcp || {}) };
      const autoCfg = { ...DEFAULT_AUTO_APPROVE_CONFIG, ...(stored.autoApprove || {}) };

      elEnabled.checked = Boolean(cfg.enabled);
      elApiUrl.value = cfg.apiUrl || DEFAULT_MCP_CONFIG.apiUrl;
      elPosition.value = cfg.position === 'prefix' ? 'prefix' : 'suffix';
      elTemplate.value = cfg.promptTemplate || DEFAULT_MCP_CONFIG.promptTemplate;
      elDebug.checked = Boolean(cfg.debug);

      elAutoApproveEnabled.checked = Boolean(autoCfg.enabled);
      elAutoApproveShowToast.checked = Boolean(autoCfg.showToast);

      refreshTargets(elApiUrl.value);
    }
  );
}

function saveSettings() {
  const nextMcp = {
    enabled: elEnabled.checked,
    apiUrl: elApiUrl.value.trim() || DEFAULT_MCP_CONFIG.apiUrl,
    position: elPosition.value === 'prefix' ? 'prefix' : 'suffix',
    separator: DEFAULT_MCP_CONFIG.separator,
    promptTemplate: elTemplate.value.trim() || DEFAULT_MCP_CONFIG.promptTemplate,
    debug: elDebug.checked,
  };
  const nextAutoApprove = {
    enabled: elAutoApproveEnabled.checked,
    showToast: elAutoApproveShowToast.checked,
    debug: elDebug.checked,
  };
  chrome.storage.local.set({ mcp: nextMcp, autoApprove: nextAutoApprove }, () => {
    setStatus('已保存');
    refreshTargets(nextMcp.apiUrl);
  });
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

elEnabled.addEventListener('change', saveSettings);
elAutoApproveEnabled.addEventListener('change', saveSettings);
elAutoApproveShowToast.addEventListener('change', saveSettings);
elSaveBtn.addEventListener('click', saveSettings);
elRefreshBtn.addEventListener('click', () => refreshTargets());
elResetBtn.addEventListener('click', () => {
  chrome.storage.local.set(
    { mcp: DEFAULT_MCP_CONFIG, autoApprove: DEFAULT_AUTO_APPROVE_CONFIG },
    () => {
      loadSettings();
      setStatus('已恢复默认');
    }
  );
});

initCollapsibleCards();
loadSettings();
