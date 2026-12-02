# Agent Note: Antigravity 登录改为纯本地回调完成

Status: implemented

## Problem

`antigravity.ts` 的登录在启动 loopback 回调服务器的同时，还跑一个 `manual_code` 提示让用户粘贴
重定向 URL（`"Complete login in your browser, or paste the redirect URL here:"`）。回调和粘贴
彼此竞速，谁先到谁完成登录（`waitForCallbackOrManualInput`）。用户（issue #972）要的是：去掉
这个粘贴步骤，浏览器授权成功后 nanopi 自动写入 oauth 凭据并提示登录成功。

这条路径和 [Antigravity 对齐官方客户端的改造](../../implemented/bug-fix/2026-11-26-antigravity-login-matches-agy-client.md)
是同一处登录，那篇笔记记的「手动粘贴的 URL 也校验 state」在本次改动里被收窄——手动入口不存在了，
state 只在 loopback 回调上校验。

## Decision

`packages/ai/src/auth/oauth/antigravity.ts`：

- 登录只依赖 loopback 回调。`startOAuthCallbackServer` 删掉「端口被占就放弃、走粘贴」的回退：先用
  固定端口 `51121`，被占再退回系统分配的空闲端口；两个都起不来就直接报错，不再给出手动入口。
- 删掉 `waitForCallbackOrManualInput` 调用与 `parseRedirectInput` 辅助函数，直接 `await callback.wait()`。
  不再发出 `manual_code` 提示，`auth_url` 的 instructions 改成「授权后自动保存凭据并完成登录」。
- `auth_url` 与 token 交换、`resolveProject`、返回 credential 的链路保持不变。credential 仍由
  `Models.login` 写入 `CredentialStore`，UI 的成功提示（`Logged in to Google Antigravity`）沿用现有的
  `completeProviderAuthentication`——「写入 oauth 信息并提示登录成功」由既有链路完成，登录流程本身
  不需要再加通知。

`packages/ai/test/antigravity-oauth.test.ts` 改为用真实 loopback 回调驱动登录：在 `auth_url` 事件里
按 `redirect_uri` + `state` 发一个 GET 到回调服务器，断言拿到凭据、回调页是 200、instructions 不再
含 `paste`，并让 prompt 一旦被调用就失败，从而锁死「不再有手动粘贴」。另加一条用例确认 state 不匹配的
杂散回调只会拿到 400 页面、不会触发 token 请求、也不会结束登录。

## Alternatives considered

- **保留手动粘贴但把提示文案改成「授权成功后自动登录」**：文案变了行为没变，输入框还在，`manual_code`
  提示依然存在；用户要的是去掉这一步，不是改叫法。
- **保留粘贴作为端口分配失败时的兜底**：这样就必须维持 `parseRedirectInput`、state 校验和
  `waitForCallbackOrManualInput`，手动入口没有真正删除。改动的价值就在于移除这条并行路径和它的测试面，
  宁可在无法绑定本地端口时明确失败，也不静默退化回手动模式。
- **去掉回调服务器，改为轮询 Google 的 token 端点**：授权码只会通过重定向交给客户端，没有回调就没有
  授权码；且轮询需要额外的端点支持，超出本次范围。

## Consequences

- 收益：Antigravity 登录只剩一条完成路径，UI 上不再出现让人粘贴 URL 的输入框，授权成功后自动收尾。
- 代价：需要浏览器和 nanopi 在同一台机器（或能访问 loopback 地址）。SSH 等远端场景不能用粘贴绕过；
  若 `NANOPI_OAUTH_CALLBACK_HOST` 指向的回环地址不可达，登录无法完成。其他 provider（Anthropic、
  OpenRouter、OpenAI Codex、Sign in with ChatGPT）的手动路径不受影响。
- state 校验仍保留，只是从「回调 + 粘贴」两处收敛到回调一处；杂散回调的既有语义不变——返回错误页面，
  不结束等待。
