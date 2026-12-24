import '../../core/defaults.js';

const DEFAULT_API_URL = globalThis.__gwkDefaults.mcp.apiUrl;
const FETCH_TIMEOUT_MS = 3000;

async function fetchTargets(apiUrl) {
  const url = (typeof apiUrl === 'string' && apiUrl.trim()) || DEFAULT_API_URL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const resp = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });

    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        targets: [],
        error: `HTTP ${resp.status}`,
      };
    }

    const data = await resp.json();
    const list = Array.isArray(data?.targets) ? data.targets : [];
    const targets = [];
    const seen = new Set();

    for (const item of list) {
      if (item && typeof item.id === 'string' && item.id.trim()) {
        const id = item.id.trim();
        if (!seen.has(id)) {
          seen.add(id);
          targets.push({
            id,
            connected: item.connected === true,
          });
        }
      }
    }

    return {
      ok: true,
      status: resp.status,
      targets,
    };
  } catch (err) {
    const isAbort = err && err.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      targets: [],
      error: isAbort ? '请求超时' : (err && err.message) || '网络错误',
    };
  } finally {
    clearTimeout(timer);
  }
}

export function handleMcpMessage(msg, _sender, sendResponse) {
  if (msg && msg.type === 'gwk:mcp:fetch-targets') {
    fetchTargets(msg.apiUrl).then(sendResponse);
    return true;
  }
  return false;
}
