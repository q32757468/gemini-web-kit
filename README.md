# Gemini Web Kit

面向 `https://gemini.google.com` 的零构建 Chrome Manifest V3 模块化增强扩展。

## 目录结构

```text
gemini-web-kit/
├── manifest.json                 # MV3 清单（按 core -> features 顺序加载）
├── background.js                 # Service Worker 消息分发入口（ES Module）
├── core/
│   ├── defaults.js               # 全局唯一默认配置源（MAIN / ISOLATED / Popup / SW 共享）
│   ├── hook-pipeline.js          # MAIN 世界：统一 XHR 拦截、首条消息提示词管线 + SPA 路由广播
│   ├── ui-utils.js               # ISOLATED 世界：共享页面监听调度器 + SVG/主题/输入框/Toast 工具
│   └── toast.css                 # 全局 Toast 样式
├── features/
│   ├── mcp/
│   │   ├── background.js         # 代理请求本地 Mcp Route Proxy targets 接口
│   │   ├── hook-main.js          # 注册到首条消息管线，首条消息一次性注入 MCP ID
│   │   ├── ui.js                 # 新建对话胶囊选择器 UI 与状态管理
│   │   └── ui.css                # 胶囊与菜单样式
│   ├── auto-approve/
│   │   └── content.js            # 监听工具授权确认卡片，自动点击“始终允许”
│   └── auto-continue/
│       ├── hook-main.js          # 注册到首条消息管线，注入工具调用上限提示词
│       └── content.js            # 监听末尾工具上限 JSON，自动输入并发送“继续”
└── popup/
    ├── popup.html / .css / .js   # 扩展弹窗设置面板
```

## 后续扩展新功能的方式

1. 在 `features/<feature-name>/` 下创建对应模块文件。
2. 如需给新对话首条消息注入提示词，在 `hook-main.js` 中调用 `window.__gwkMain.registerFirstMessagePrompt(id, providerFn)`；如需自定义拦截页面网络请求，调用 `window.__gwkMain.registerXhrInterceptor(fn)`，并在 `manifest.json` 的 `MAIN` 脚本数组末尾追加。
3. 如需页面 UI 或 DOM 监听，复用 `window.__gwkUi`（含 `watchPage` 共享调度器），并在 `manifest.json` 的 `ISOLATED` 脚本/样式数组末尾追加。
4. 如需跨域请求，在 `background.js` 的 `handlers` 数组中注册该功能的 message handler。
5. 默认配置统一定义在 `core/defaults.js`（挂载到 `globalThis.__gwkDefaults`），用户自定义配置按功能命名空间存放在 `chrome.storage.local`（例如 `mcp`、`autoApprove`、`autoContinue`）。

## 安装使用

1. 打开 Chrome 地址栏输入 `chrome://extensions/`，开启右上角**开发者模式**。
2. 点击**加载已解压的扩展程序**，选择本目录（`gemini-web-kit`）。
3. 如之前在油猴中启用过同功能脚本，请先禁用或删除，避免重复注入。
4. 刷新 `https://gemini.google.com/app` 即可使用。
