# Agent Note: `/usage` 订阅额度命令

Status: implemented

## Problem

nanopi 之前只有 `/status`，显示的是本地 token 用量和花费，回答不了「订阅剩余多少、什么时候重置」。
pi-usage、Antigravity-Manager、WindsurfAPI 各自实现了额度读取，但 nanopi 没有对应入口。
需要一条命令，按用户指定的范围读取：pi-usage 里的 Grok Build、OpenAI、Anthropic、OpenCode Go，
Antigravity 的 5h/weekly buckets，以及 Devin CLI 的 daily/weekly 百分比。

## Decision

`/usage` 注册在 `modules/builtin-commands/usage.ts`，检查器在 `usage-checks.ts`，六个检查器并行执行，
结果统一成 `{provider, label, windows[], detail?, error?}`。所有请求只读，不发带 token 的 1-token 模型探测，
避免查询额度反而消耗额度。

各 provider 的取数规则：

- **Grok Build**：SuperGrok / X Premium 的 device OAuth token 用于 Grok Build CLI。凭据从
  `modelRegistry.getProviderAuth("xai")` 取得，请求 `cli-chat-proxy.grok.com/v1/billing?format=credits`，
  并带 CLI 协议头（`x-grok-client-version`、`x-grok-client-identifier`、`x-grok-client-mode`、
  `x-xai-token-auth`、`User-Agent`）。解析 `config` 下的 `monthlyLimit` / `used` / `creditUsagePercent`
  与 `onDemandCap` / `onDemandUsed`，重置时间取 `currentPeriod.end`；订阅档位从
  `/v1/user?include=subscription` 读取，失败则退回 billing 的 `planName` / `subscriptionTier`。
  `api.x.ai/v1/usage` 是 API 用量端点，不是订阅额度端点，不能用来显示 Grok Build 余额。
- **OpenAI Codex**：以 `openai-codex` OAuth 查询 Codex 额度。鉴权选择与 ChatGPT 登录的提示见
  [Codex 用量凭据隔离](../bug-fix/2026-12-04-codex-usage-credential-boundary.md)。
- **Anthropic**：从 `modelRegistry.getProviderAuth("anthropic")` 解析 `sk-ant-oat` 订阅 token，查询
  `api.anthropic.com/api/oauth/usage`。API key 没有订阅额度端点。
- **OpenCode Go**：读 `OPENCODE_GO_WORKSPACE_ID` / `OPENCODE_GO_AUTH_COOKIE`，抓取
  `opencode.ai/workspace/<id>/go` 页面里的 `rollingUsage / weeklyUsage / monthlyUsage` 数据。
- **Antigravity**：从 auth.json 或 `loadCodeAssist` 拿 project id，再 POST
  `retrieveUserQuotaSummary`（先 daily 端点，失败退 sandbox）。proto3 省略零值，所以
  `remainingFraction` 缺失但有 `resetTime` 的 bucket 视为 0% 剩余。
- **Devin CLI**：从 devin OAuth 凭据取 token，`GET /users/current-membership` 解析 org id，
  再读 `GET /<org>/billing/quota/usage` 的 `daily_percentage / weekly_percentage`（上游报的是已用百分比，
  不取反）。`/billing/status` 只读 `plan_slug`。

未配置的 provider 保留一行 `not configured`，不静默省略——用户能看到命令覆盖了哪些服务。
凭据借用 `modelRegistry.getProviderAuth`，它会在必要时刷新 OAuth token，和正常模型请求同源。

### 安全边界

- 所有带凭据的请求 `redirect: "error"`，15s 超时，响应体上限 512KB。
- 不向第三方发送模型请求；无额度端点的服务显示 unavailable，而不是猜测。
- Antigravity 和 OpenCode Go 的敏感配置只读环境变量/agentDir 文件，不写入任何新文件。

## Alternatives considered

**把 pi-usage 整个扩展移植过来**。否决理由：它覆盖 Copilot、OpenRouter、Kimi、Z.AI、Xiaomi 等一堆
用户没要求的服务，还带 widget、startup report、被动 header 采样；这次只要六个点查，移植会把 6000 行
变成 nanopi 的维护负担。

**用 HTTP 探测（1-token 模型请求）推断额度**。这是 pi-usage 在无额度端点时的兜底。否决理由：
探测本身消耗额度，和「查询剩余额度」的目的冲突；用户指定的六个服务都有可用的只读端点。

**让 `/usage` 复用 `/status` 的对话框`。否决理由：`/status` 显示的是本地 token/花费，数据源和
呈现都不同；合并会让一行变成两个互不相干的区块，且 `/status` 已有 ledger 刷新逻辑。

## Consequences

- 命令只在用户主动输入 `/usage` 时发网络请求，没有后台轮询、没有 widget。
- 六个检查共享一次 `Promise.all`，单个 provider 失败不影响其他结果。
- 时间显示为 ISO 字符串，不用用户本地时区歧义表达；数字取整到百分点，避免假精度。
- Antigravity 的 project id 解析依赖 auth.json 里 env 字段的格式，字段缺失时退回 `loadCodeAssist`。

## Testing

- `packages/coding-agent/test/usage-command.test.ts`：格式化输出、六个 provider 的响应解析、
  Antigravity 零值 bucket 的耗尽判定、Devin 已用百分比不被反转。
