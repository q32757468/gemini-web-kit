(function () {
  'use strict';

  if (globalThis.__gwkDefaults) return;

  const MCP_PROMPT_TEMPLATE =
    '### Mcp Route proxy\n@Mcp Route Proxy 当前mcp id 为 "{{id}}"，后续需要使用mcp工具时使用该 id';

  const AUTO_CONTINUE_PROMPT = [
    '## 工具调用补充',
    '当且仅当同时满足以下条件时，在最终回复末尾额外附加一个独立的 JSON 代码块：',
    '1. 本轮工具调用次数已达到上限；',
    '2. 本轮停止的唯一原因是“工具调用达到上限”，不存在其他停止或阻塞原因，例如等待用户补充信息等；',
    '3. 停止后你可以无障碍地继续后续流程。',
    '附加内容必须严格为：{"type":"gwk-json","reason":"tool limit"}',
    '如果本轮停止同时由其他原因导致，或无法确定是否仅因工具调用上限而停止，则不要附加该 JSON。除上述场景外，不要输出该 JSON，也不要将其作为工具调用参数或普通回复内容的一部分。',
  ].join('\n');

  globalThis.__gwkDefaults = Object.freeze({
    mcp: Object.freeze({
      enabled: true,
      apiUrl: 'http://127.0.0.1:16002/api/targets',
      position: 'suffix',
      separator: '\n\n',
      promptTemplate: MCP_PROMPT_TEMPLATE,
      debug: false,
    }),
    autoApprove: Object.freeze({
      enabled: true,
      showToast: true,
      debug: false,
    }),
    autoContinue: Object.freeze({
      enabled: true,
      position: 'suffix',
      separator: '\n\n',
      promptText: AUTO_CONTINUE_PROMPT,
      continueText: '继续',
      showToast: true,
      debug: false,
    }),
  });
})();
