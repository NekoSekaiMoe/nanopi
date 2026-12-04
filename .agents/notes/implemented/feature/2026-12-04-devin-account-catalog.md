# Agent Note: Devin 只列出套餐内模型并附带额度

Status: implemented

Ref: shinytale/agent/nanopi#996

## Problem

Devin provider 的模型目录是手写快照，未经账号目录校验。用户把思考档位切到 high/max 时，手写的 `swe-2-flash-high` / `-max` selector 被盲发到上游，服务端回 `not_found`。同时 nanopi 无法回答「这个账号能用哪些模型、每个模型多少额度」——WindsurfAPI 用两个只读 RPC（`GetCliModelConfigs` + `GetUserStatus`）分别拿账号 selector 目录和套餐/额度，nanopi 完全没有这条读取链。

## Decision

Devin 登录和每次可用性刷新都调用两个零计费只读 RPC：

- `GetCliModelConfigs`（`src/devin/catalog.ts`）解出账号可命名的 selector、显示名和禁用标志；禁用的 selector 仍记入 `selectors` 供 membership 判断，但不作为模型展示。
- `GetUserStatus` 解出套餐名（`#1.13.1.2`，兼容旧版 `#2.2`）、按 selector 的 credit rate（`#1.33.1`，回退到 `#1.13.1.21` 按目录顺序配对）、日/周配额重置时间和 on-demand 余额。

结果以 `DevinAccountCatalog` 存进 OAuth credential 的 `devinCatalog` 字段——和 OpenAI Codex 把 `modelIds` 存进 credential 是同一模式：刷新走 `ModelsImpl.refreshCredentialAvailability()`，任何一次模型刷新（在线或离线恢复缓存）都会跑；`devinProvider()` 额外提供 no-op `fetchModels` 确保它进入可刷新 provider 集合。`auth.json` 因此持久化一份账号目录，离线启动也能过滤。

`filterDevinModels()` 按 `devinCatalog.selectors` 收窄模型目录：

- 某个模型的所有 selector 都不在账号目录里就整条移除，避免盲发 not_found。
- 部分可用时把不可用的思考档位 thinkingLevelMap 值改成 null，可用档位保留；`swe-1-6-slow` 作为不计费 entitlement floor 单独豁免目录 membership。
- 每个保留下来的模型挂 `quota: { plan, creditRate, dailyQuotaResetAt, weeklyQuotaResetAt }`，`creditRate` 取该模型第一个可用 selector 的费率。

`--list-models` 增加 `quota` 列，显示 `plan` 和 `N credits`，无额度信息时显示 `-`。模型对象和列都是增量字段，不改动既有 API/前缀。

Wire 侧 `decodeProto()` 现在把 fixed32/fixed64 值保留成 `{ fixed32 }` / `{ fixed64 }` 而不是丢弃——credit rate 是 fixed32 float，之前会被解码器跳过。

### 超时与降级

两个 RPC 共用 15 秒超时和请求 signal；非 200、非法 protobuf、字段缺失都让 `fetchDevinCatalog()` 抛错，`withDevinCatalog()` 吞掉错误保留旧 credential。没有任何 catalog 元数据时 provider 返回完整手写目录，老账号不会因为一次探测失败就失去所有模型。

## Alternatives considered

- **只去掉 swe-2-flash 的 high/max variants**：能让这个具体报错消失，但账号目录仍然没读，别的盲发 selector 还会 not_found，也回答不了额度问题。否决。
- **在 provider 内部维护 catalog 状态并写 ModelsStore**：`fetchModels` 需要在凭据周期里额外管理状态和新鲜度，而 OpenAI Codex 已经证明 credential 元数据足够；拒绝引入第二处可变状态。
- **把额度塞进模型的 `cost` 字段**：`cost` 是 USD/百万 token 的计费率，credit rate 是每次请求的订阅额度，语义不同；混用会污染 `calculateCost()`。否决。
- **只改 `/usage` 显示额度**：`/usage` 是账号级快照，用户要的是「模型列表里每个模型能用多少」。否决。

## Consequences

- Devin 登录和刷新多两个只读网络请求；两个请求只发往固定的 `server.codeium.com`，携带 session token 但不发聊天内容、不计费。
- `auth.json` 的 devin OAuth 条目多一个 `devinCatalog` 对象；不存 token 以外的敏感数据。
- `--list-models` 表格多一列，其他 provider 的对应位置是 `-`。
- 账号目录未加载时（离线且从未成功探测）仍显示全量手写目录，这是有意的降级；探测成功后才收窄。

## Testing

- `packages/ai/test/devin-catalog.test.ts`：两个 RPC 的 protobuf 解码、按 selector 过滤与思考档位收窄、credit rate 标注、刷新失败降级、经 `Models.refresh({allowNetwork:true})` 的端到端过滤。
- `packages/coding-agent/test/list-models-quota.test.ts`：`--list-models` 的 quota 列显示套餐与费率，无额度时显示 `-`。
