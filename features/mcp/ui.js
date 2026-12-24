(function () {
  'use strict';

  const ui = window.__gwkUi;
  if (!ui) return;

  const DEFAULT_MCP_CONFIG = {
    enabled: true,
    apiUrl: 'http://127.0.0.1:16002/api/targets',
    position: 'suffix',
    separator: '\n\n',
    promptTemplate:
      '【@Mcp Route Proxy 当前mcp id 为 "{{id}}"，后续需要使用mcp工具时使用这个id】',
    debug: false,
  };

  let config = { ...DEFAULT_MCP_CONFIG };
  let availableTargets = []; // [{ id: string, connected: boolean }]
  let selectedId = '';
  let fetchStatus = 'idle'; // 'idle' | 'loading' | 'ok' | 'error'
  let menuOpen = false;
  let wasOnNewChat = false;

  let lastSubmitOnNewChatAt = 0;
  let lastInjectedAt = 0;
  let missCheckTimer = 0;

  let uiRoot = null;
  let uiTrigger = null;
  let uiMenu = null;
  let layoutRaf = 0;
  let lastRenderKey = '';
  let lastPosKey = '';

  function log(...args) {
    if (config.debug) console.log('[GeminiWebKit:MCP:UI]', ...args);
  }

  function isActiveNewChatPage() {
    return config.enabled && ui.isNewChatPage();
  }

  // ==================== 与 MAIN 世界通信 ====================
  function syncConfigToMain() {
    window.dispatchEvent(
      new CustomEvent('gwk:mcp:sync-config', {
        detail: {
          enabled: config.enabled,
          position: config.position,
          separator: config.separator,
          promptTemplate: config.promptTemplate,
          debug: config.debug,
        },
      })
    );
  }

  function setSelectedId(id) {
    const clean = typeof id === 'string' ? id.trim() : '';
    selectedId = clean;
    window.dispatchEvent(
      new CustomEvent('gwk:mcp:set-selection', {
        detail: { id: clean },
      })
    );
    log('选中 MCP ID:', clean || '(无)');
    renderUiState();
    positionUi();
  }

  // ==================== 拉取 Targets（通过 background） ====================
  function fetchTargets() {
    fetchStatus = 'loading';
    renderUiState();

    try {
      chrome.runtime.sendMessage(
        { type: 'gwk:mcp:fetch-targets', apiUrl: config.apiUrl },
        (resp) => {
          if (chrome.runtime.lastError || !resp || !resp.ok) {
            fetchStatus = 'error';
            availableTargets = [];
            if (selectedId && isActiveNewChatPage()) {
              setSelectedId('');
            }
            log('获取 targets 失败:', chrome.runtime.lastError?.message || resp?.error);
          } else {
            availableTargets = Array.isArray(resp.targets) ? resp.targets : [];
            fetchStatus = 'ok';
            const exists = availableTargets.some((t) => t.id === selectedId);
            if (selectedId && !exists && isActiveNewChatPage()) {
              setSelectedId('');
            }
            log('已拉取 MCP 实例:', availableTargets);
          }
          renderUiState();
          positionUi();
        }
      );
    } catch (e) {
      fetchStatus = 'error';
      availableTargets = [];
      log('发送消息到 background 失败:', e);
      renderUiState();
    }
  }

  function findComposerForm() {
    return document.querySelector('form:has([role="textbox"])') || document.querySelector('form');
  }

  // ==================== 构建与渲染胶囊 UI ====================
  function ensureUiMounted(container) {
    const targetParent = container || document.body;
    if (!targetParent) return;
    if (uiRoot && uiRoot.parentElement === targetParent) return;

    if (uiRoot) {
      lastPosKey = '';
      targetParent.appendChild(uiRoot);
      renderUiState(true);
      return;
    }

    lastRenderKey = '';
    lastPosKey = '';

    const root = document.createElement('div');
    root.id = 'gwk-mcp-root';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'gwk-mcp-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      menuOpen = !menuOpen;
      if (menuOpen && fetchStatus !== 'loading') {
        fetchTargets();
      }
      renderUiState();
      positionUi();
    });

    const menu = document.createElement('div');
    menu.className = 'gwk-mcp-menu';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('data-open', 'false');
    menu.addEventListener('click', (e) => e.stopPropagation());

    root.appendChild(trigger);
    root.appendChild(menu);
    targetParent.appendChild(root);

    uiRoot = root;
    uiTrigger = trigger;
    uiMenu = menu;

    renderUiState(true);
  }

  function renderUiState(force = false) {
    if (!uiRoot || !uiTrigger || !uiMenu) return;

    const theme = ui.isDarkTheme() ? 'dark' : 'light';
    const targetSig = availableTargets
      .map((t) => `${t.id}:${t.connected ? 1 : 0}`)
      .join('\u0001');
    const renderKey = `${theme}|${selectedId}|${fetchStatus}|${menuOpen}|${targetSig}`;
    if (!force && renderKey === lastRenderKey) return;
    lastRenderKey = renderKey;

    uiRoot.setAttribute('data-theme', theme);
    uiTrigger.setAttribute('data-selected', selectedId ? 'true' : 'false');
    uiTrigger.setAttribute('aria-expanded', menuOpen ? 'true' : 'false');

    while (uiTrigger.firstChild) uiTrigger.removeChild(uiTrigger.firstChild);

    if (selectedId) {
      const target = availableTargets.find((t) => t.id === selectedId);
      const isConnected = target ? target.connected : false;

      const dot = document.createElement('span');
      dot.className = 'gwk-mcp-dot';
      dot.setAttribute('data-state', isConnected ? 'ok' : 'standby');

      const label = document.createElement('span');
      label.className = 'gwk-mcp-label';
      label.textContent = selectedId;
      uiTrigger.title = `首条消息将注入 MCP ID: ${selectedId}（${isConnected ? '已连接' : '待连接'}）`;

      const clearBtn = document.createElement('span');
      clearBtn.className = 'gwk-mcp-clear';
      clearBtn.title = '取消选择';
      clearBtn.appendChild(ui.createSvg([{ d: 'M18 6L6 18' }, { d: 'M6 6l12 12' }], 12, 2));
      clearBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        menuOpen = false;
        setSelectedId('');
      });

      const chevron = ui.createSvg([{ d: 'M6 9l6 6 6-6' }], 14, 1.9);
      chevron.classList.add('gwk-mcp-chevron');

      uiTrigger.append(dot, label, clearBtn, chevron);
    } else {
      uiTrigger.title = fetchStatus === 'error' ? `无法连接 ${config.apiUrl}` : '选择 MCP Route Proxy 实例';
      if (fetchStatus === 'error') {
        const dot = document.createElement('span');
        dot.className = 'gwk-mcp-dot';
        dot.setAttribute('data-state', 'err');
        uiTrigger.appendChild(dot);
      } else {
        const icon = ui.createSvg(
          [
            { d: 'M12 22v-5' },
            { d: 'M9 8V2' },
            { d: 'M15 8V2' },
            { d: 'M18 8v5a6 6 0 0 1-12 0V8Z' },
          ],
          14,
          1.8
        );
        icon.style.opacity = '0.78';
        uiTrigger.appendChild(icon);
      }

      const label = document.createElement('span');
      label.className = 'gwk-mcp-label';
      label.textContent = fetchStatus === 'error' ? 'MCP 离线' : 'MCP';

      const chevron = ui.createSvg([{ d: 'M6 9l6 6 6-6' }], 14, 1.9);
      chevron.classList.add('gwk-mcp-chevron');

      uiTrigger.append(label, chevron);
    }

    uiMenu.setAttribute('data-open', menuOpen ? 'true' : 'false');
    while (uiMenu.firstChild) uiMenu.removeChild(uiMenu.firstChild);

    const header = document.createElement('div');
    header.className = 'gwk-mcp-menu-header';

    const title = document.createElement('span');
    if (fetchStatus === 'error') {
      title.textContent = 'MCP 实例（接口离线）';
    } else if (fetchStatus === 'loading' && availableTargets.length === 0) {
      title.textContent = 'MCP 实例（获取中…）';
    } else {
      title.textContent = `MCP 实例（${availableTargets.length} 个）`;
    }

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'gwk-mcp-refresh';
    refreshBtn.title = '刷新实例列表';
    refreshBtn.setAttribute('data-loading', fetchStatus === 'loading' ? 'true' : 'false');
    refreshBtn.appendChild(
      ui.createSvg([{ d: 'M21 12a9 9 0 1 1-2.64-6.36' }, { d: 'M21 3v6h-6' }], 14, 1.8)
    );
    refreshBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      fetchTargets();
    });

    header.append(title, refreshBtn);
    uiMenu.appendChild(header);

    const createOption = (text, value, dotState, tip = '') => {
      const active = selectedId === value;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gwk-mcp-item';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      if (tip) btn.title = tip;
      if (active) btn.setAttribute('data-active', 'true');

      const d = document.createElement('span');
      d.className = 'gwk-mcp-dot';
      d.setAttribute('data-state', dotState);

      const sp = document.createElement('span');
      sp.className = 'gwk-mcp-item-text';
      sp.textContent = text;

      btn.append(d, sp);
      if (active) {
        btn.appendChild(ui.createSvg([{ d: 'M20 6L9 17l-5-5' }], 14, 2.2));
      }

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        menuOpen = false;
        setSelectedId(value);
      });
      return btn;
    };

    uiMenu.appendChild(createOption('不使用 MCP', '', 'idle'));

    const divider = document.createElement('div');
    divider.className = 'gwk-mcp-divider';
    uiMenu.appendChild(divider);

    if (availableTargets.length > 0) {
      for (const target of availableTargets) {
        uiMenu.appendChild(
          createOption(
            target.id,
            target.id,
            target.connected ? 'ok' : 'standby',
            target.connected ? '已连接' : '待连接（可用）'
          )
        );
      }
    } else if (fetchStatus === 'error') {
      const empty = document.createElement('div');
      empty.className = 'gwk-mcp-empty';
      const d = document.createElement('span');
      d.className = 'gwk-mcp-dot';
      d.setAttribute('data-state', 'err');
      const txt = document.createElement('span');
      txt.textContent = '无法连接本地接口';
      empty.append(d, txt);
      uiMenu.appendChild(empty);
    } else if (fetchStatus === 'loading') {
      const empty = document.createElement('div');
      empty.className = 'gwk-mcp-empty';
      empty.textContent = '正在获取实例列表…';
      uiMenu.appendChild(empty);
    } else {
      const empty = document.createElement('div');
      empty.className = 'gwk-mcp-empty';
      empty.textContent = '暂无可用的 MCP 实例';
      uiMenu.appendChild(empty);
    }
  }

  function positionUi() {
    if (!uiRoot || !uiMenu) return;
    const form = findComposerForm();
    if (!form) {
      if (uiRoot.style.display !== 'none') uiRoot.style.display = 'none';
      lastPosKey = 'none';
      return;
    }

    const mountParent = form.parentElement || document.body;
    if (uiRoot.parentElement !== mountParent) {
      mountParent.appendChild(uiRoot);
      lastPosKey = '';
    }

    const formRect = form.getBoundingClientRect();
    if (formRect.width < 120 || formRect.height < 20) {
      if (uiRoot.style.display !== 'none') uiRoot.style.display = 'none';
      lastPosKey = 'none';
      return;
    }

    if (uiRoot.style.display !== 'inline-block') {
      uiRoot.style.display = 'inline-block';
    }
    const rootWidth = uiTrigger ? uiTrigger.getBoundingClientRect().width : 90;
    const chipHeight = 36;

    const region = form.closest('[data-chat-container], [role="region"]');
    const tablist = region ? region.querySelector('[role="tablist"]') : null;
    const tabRect = tablist ? tablist.getBoundingClientRect() : null;

    let layout = 'inline';
    let offsetTop = 14;
    let menuAlign = 'right';

    if (tabRect && tabRect.width > 0 && tabRect.bottom >= formRect.bottom) {
      const candidateLeft = formRect.right - rootWidth - 4;
      if (candidateLeft < tabRect.right + 14) {
        layout = 'below-tabs';
        offsetTop = Math.round(tabRect.bottom - formRect.bottom + 12);
        menuAlign = 'center';
      }
    }

    const approxBottom = formRect.bottom + offsetTop + chipHeight;
    const placement = window.innerHeight - approxBottom < 220 ? 'top' : 'bottom';
    const posKey = `inline-block|${layout}|${offsetTop}|${placement}|${menuAlign}`;
    if (posKey === lastPosKey) return;
    lastPosKey = posKey;

    uiRoot.setAttribute('data-layout', layout);
    uiRoot.style.setProperty('--gwk-offset-top', `${offsetTop}px`);
    uiMenu.setAttribute('data-placement', placement);
    uiMenu.setAttribute('data-align', menuAlign);
  }

  function updateUiVisibility() {
    const onNewChat = isActiveNewChatPage();

    if (onNewChat && !wasOnNewChat) {
      menuOpen = false;
      clearTimeout(missCheckTimer);
      setSelectedId('');
      fetchTargets();
    } else if (!onNewChat && wasOnNewChat) {
      menuOpen = false;
      if (selectedId) {
        const recentlySubmitted = Date.now() - lastSubmitOnNewChatAt < 4000;
        if (!recentlySubmitted) {
          selectedId = '';
          window.dispatchEvent(new CustomEvent('gwk:mcp:clear-unused'));
        } else {
          const submitTs = lastSubmitOnNewChatAt;
          clearTimeout(missCheckTimer);
          missCheckTimer = setTimeout(() => {
            if (lastInjectedAt < submitTs) {
              ui.showToast('⚠️ MCP 提示词未命中注入，Gemini 接口结构可能已变更', 5000);
            }
          }, 2600);
        }
      }
    }
    wasOnNewChat = onNewChat;

    if (!onNewChat) {
      if (uiRoot && uiRoot.style.display !== 'none') {
        uiRoot.style.display = 'none';
        lastPosKey = 'none';
      }
      return;
    }

    const form = findComposerForm();
    ensureUiMounted(form ? form.parentElement : document.body);
    renderUiState();
    positionUi();
  }

  function scheduleUiSync() {
    if (layoutRaf) return;
    layoutRaf = requestAnimationFrame(() => {
      layoutRaf = 0;
      updateUiVisibility();
    });
  }

  // ==================== 初始化与事件监听 ====================
  function loadConfigAndStart() {
    chrome.storage.local.get({ mcp: DEFAULT_MCP_CONFIG }, (stored) => {
      config = { ...DEFAULT_MCP_CONFIG, ...(stored.mcp || {}) };
      syncConfigToMain();
      scheduleUiSync();
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes.mcp) return;
      const prevApi = config.apiUrl;
      config = { ...DEFAULT_MCP_CONFIG, ...(changes.mcp.newValue || {}) };
      syncConfigToMain();
      if (config.apiUrl !== prevApi && isActiveNewChatPage()) {
        fetchTargets();
      }
      scheduleUiSync();
    });

    window.addEventListener('gwk:mcp:injected', () => {
      lastInjectedAt = Date.now();
    });

    window.addEventListener('gwk:route-change', scheduleUiSync);
    window.addEventListener('popstate', scheduleUiSync);
    window.addEventListener('resize', scheduleUiSync);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && isActiveNewChatPage()) {
        fetchTargets();
        scheduleUiSync();
      }
    });

    document.addEventListener(
      'keydown',
      (e) => {
        if (
          e.key === 'Enter' &&
          !e.shiftKey &&
          !e.isComposing &&
          ui.isNewChatUrl() &&
          e.target &&
          e.target.closest &&
          e.target.closest('[role="textbox"]')
        ) {
          lastSubmitOnNewChatAt = Date.now();
          window.dispatchEvent(
            new CustomEvent('gwk:mcp:mark-submit', { detail: { ts: lastSubmitOnNewChatAt } })
          );
        }
        if (e.key === 'Escape' && menuOpen) {
          menuOpen = false;
          renderUiState();
        }
      },
      true
    );

    document.addEventListener(
      'click',
      (e) => {
        if (ui.isNewChatUrl() && e.target && e.target.closest && e.target.closest('form button')) {
          lastSubmitOnNewChatAt = Date.now();
          window.dispatchEvent(
            new CustomEvent('gwk:mcp:mark-submit', { detail: { ts: lastSubmitOnNewChatAt } })
          );
        }
        if (menuOpen && uiRoot && !uiRoot.contains(e.target)) {
          menuOpen = false;
          renderUiState();
        }
      },
      true
    );

    const observer = new MutationObserver((mutations) => {
      const toast = document.getElementById('gwk-toast');
      const hasExternal = mutations.some((m) => {
        const t = m.target;
        if (!t) return false;
        if (uiRoot && (t === uiRoot || uiRoot.contains(t))) return false;
        if (toast && (t === toast || toast.contains(t))) return false;
        return true;
      });
      if (hasExternal) scheduleUiSync();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'aria-expanded'],
    });
  }

  loadConfigAndStart();
})();
