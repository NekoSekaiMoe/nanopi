# Agent Note: Devin provider 走 WindsurfAPI 网关，登录与请求头分开

Status: implemented

Ref: shinytale/agent/nanopi#988

## Problem

Issue #988 要求参考 `dwgx/WindsurfAPI` 给 nanopi 加 Devin API 登录和请求头支持。WindsurfAPI 是
一个自托管网关：账号池用 `POST /auth/login` 收 `devin-session-token$...`，对外只暴露 OpenAI /
Anthropic / Gemini 兼容端点，调用方拿网关自己的 `API_KEY` 走 `Authorization: Bearer`。

这里有两个容易混为一谈的凭据，必须分清：

1. **网关调用凭据**（`API_KEY`）：nanopi 调 `/v1/chat/completions` 时发的 Bearer key。
2. **上游会话 token**（`devin-session-token$<JWT>`）：网关 `/auth/login` 收的账号池条目，
   网关内部才用它，且上游发的是 `Basic <token>-<token>`（token 双写、短横线拼接）。

如果让 nanopi 直接拿会话 token 当 Bearer key，网关的 `validateApiKey()` 会 fail-closed 拒绝；
如果去实现一个 Devin Auth1/Firebase 登录算法，那是在 nanopi 里重造网关已有的账号池逻辑。

## Decision

**devin 是"连到 WindsurfAPI 网关"的 provider，不是直连 Devin 云。** provider id `devin`，
走 `openai-completions` 适配器，`baseUrl` 默认 `http://127.0.0.1:3003/v1`（WindsurfAPI 默认
端口 3003），可用 `DEVIN_BASE_URL` 或登录时存进 credential env 的 `DEVIN_BASE_URL` 覆盖。

**登录凭据是网关 API key，不是会话 token。** `devinProvider.auth.apiKey` 基于 `envApiKeyAuth`
读取 `DEVIN_API_KEY` / `WINDSURFAPI_API_KEY`，`login` 交互式收 key 和网关地址，把地址存进
credential 的 `env.DEVIN_BASE_URL`。`auth.oauth` 提供 `Sign in with WindsurfAPI`：`auth login --provider devin`
打开 WindsurfAPI dashboard，上游 Google/GitHub 登录由 dashboard 自己完成；用户填 dashboard password，
flow 以 `PUT /dashboard/api/settings/credentials`（空 body）验证 operator 身份并从响应读取生效的网关 key，
存成 OAuth credential，同时记下 `DEVIN_BASE_URL`。`resolve` 只在有显式 `DEVIN_BASE_URL`（credential env 或环境）时把它作为
`AuthResult.auth.baseUrl` 返回——`Models.applyAuth` 只认 `auth.baseUrl`（`models.ts` 的
`requestModel` 构造），且不设时保留模型自己的 baseUrl，这样 models.json 配的 endpoint
不会被无条件覆盖。会话 token 由网关自己的 `/auth/login` 或 Dashboard 入池，nanopi 不碰。

**请求头只注入网关实际用于会话粘性的信号。** `withDevinHeaders` 在 `stream` / `streamSimple`
入口把 `options.sessionId` 写成 `x-session-id`，大小写不敏感地尊重调用方已设的值。WindsurfAPI
在带 API key 时用 body 的 `user` / `safety_identifier` / `prompt_cache_key` 等做 caller key，
`x-session-id` 只在本地开放模式作为 dashboard session 标识读取。因此这个头在本地部署下参与
路由粘性，在带 key 的多租户部署下由网关忽略——不伪造内容、不覆盖调用方信号。

**模型目录来自 WindsurfAPI 的 catalog 快照。** `generate-models.ts` 新增 `devinModels()`，
列出快照里的常用 selector alias（`swe-2`、`claude-*`、`gpt-*`、`gemini-*`、`kimi-*`、`glm-*`
等），baseUrl 同上。网关只服务该账号 live catalog 里的 selector，目录只是"可输入的 alias"，
网关会对不在目录里的模型报 400，nanpi 不假装可用。devin 加入 `KnownProvider`、
`env-api-keys.ts`、generator 的 `allModels`、`buildconfig.json` 的 provider set，和所有新 provider
的落点一致。

## Alternatives considered

### 把 OAuth 实现成上游 Devin Auth1 / Firebase 登录
最强理由：issue 说"Devin API 登录"，看起来应该由 nanopi 自己完成 Google/GitHub OAuth 并把会话 token 入池。
否决理由：WindsurfAPI 已经把这条链封装在 dashboard 里，而且对外端点只认网关自身的 `API_KEY`；上游会话 token
连 Bearer 校验都过不了。让 dashboard 做上游 OAuth，nanopi 只保存/校验网关 key，避免维护第二套登录算法。
OAuth credential 仍只是网关 key 的存储形状，`refresh` 返回原值，不产生新的上游 token。

### 不建内置 provider，让用户写 models.json

最强理由：网关是用户自托管的，endpoint 因人而异，一个默认 baseUrl 的 provider 似乎多余。
否决理由：那用户得自己拼 OpenAI 兼容的 baseUrl、key 和模型 id，还得知道 `x-session-id` 粘性
信号。内置 provider 把默认地址、env key 名和会话头收在一处，models.json 仍可覆盖；这也是
OpenCode / Antigravity / Kiro 这类网关 provider 的既有做法。

### 请求头写死在 api 适配器里，不包一层 ProviderStreams

最强理由：只有一处调用，少一层间接。
否决理由：`withOpenCodeSessionHeader` 已经立了"provider 层包一层加法"的先例，直接改适配器要
碰 OpenAI 兼容的公共代码路径，风险更大；包装层还能让单元测试不联网就验证头注入。

## Consequences

- `devin` provider 进 `builtinProviders()`，模型目录随生成产物发布；改目录要改 generator 而非
  生成的 `.models.ts`。
- 会话头在 ai 包的 provider 层注入，不经过 coding-agent 的 `transformHeaders`；直接调用
  `provider.stream` 也有这个头。
- 新增 `DEVIN_API_KEY` / `WINDSURFAPI_API_KEY` / `DEVIN_BASE_URL` 三个 env 入口，环境变量
  表（`env-api-keys.ts`）随之更新。
- OAuth flow 注册在 `scripts/oauth-flows.mjs`、`load.ts`、`bundled-oauth.ts` 和
  `buildconfig.json`。`base` flavor 默认不含 OAuth flow，只能用 env / API key 登录。
