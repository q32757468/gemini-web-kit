import './core/defaults.js';
import { handleMcpMessage } from './features/mcp/background.js';

const handlers = [handleMcpMessage];

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  for (const handle of handlers) {
    const handled = handle(msg, sender, sendResponse);
    if (handled) return true; // 保持异步响应通道打开
  }
  return false;
});
