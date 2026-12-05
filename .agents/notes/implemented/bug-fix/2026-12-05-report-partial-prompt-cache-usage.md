# Agent Note: 部分缓存计数与代理边界

Status: implemented

Related: [缓存统计区分未上报与零命中](2026-12-05-distinguish-unreported-prompt-cache.md)

## Problem

Chat Completions 只返回写入计数时，用量被标成未上报，合并用量也丢失了上报标记。Anthropic Messages 把缺失计数视为零的默认规则覆盖了兼容代理；代理省略读写计数时，未知输入被算成真实未命中。

## Decision

`packages/ai/src/api/openai-completions.ts` 的 `parseChunkUsage` 和 `packages/ai/src/api/anthropic-messages.ts` 的 `stream` 都把任一数字读写计数视为已上报，显式零也有效。没有读计数时，已知写入照计，剩余输入仍是 `cacheUnknown`。

Anthropic 仅在官方 `api.anthropic.com` 将缺失计数视为零。`stream` 检查响应 URL 的 hostname，没有响应 URL 才用 SDK 客户端的 `baseURL`。最终端点可能与模型声明的 `baseUrl` 不同；[hostname 判定](2026-11-14-provider-detection-matches-hostnames.md#decision)不会命中路径或伪装域名。

`message_start` 初始化本次响应的上报状态，`message_delta` 记录后续出现的计数。省略或 null 不清除此前的读写计数与上报状态；最终未知量使用最新输入总数。

## Alternatives considered

- 沿用 provider 名或适配器类型决定默认值。实现简单，但 Anthropic 兼容代理可以沿用相同模型名和 API，不能据此推断代理报告了缓存。
- 只看最终用量事件。无需记忆流状态，但兼容代理会在早期事件上报计数、随后只更新输出，终帧不能替代完整计数。

## Consequences

- 已上报的部分不丢失，缺报的部分也不会拉低命中率。token 与计费计算不变。
- 代理必须明确上报计数才获得完整的命中率口径。会话只保存解析后的用量，不改写历史记录，也不能从历史零计数恢复代理省略的字段。

## Testing

- `packages/ai/test/openai-completions-provider-stream-event.test.ts` 覆盖仅写入、显式零和 null，不改变计费。
- `packages/ai/test/anthropic-sse-parsing.test.ts` 覆盖官方缺省、代理漏报、流中计数保留；`packages/ai/test/anthropic-cache-write-1h-cost.test.ts` 校验 1h tier 计费和仅写入的未知量。
