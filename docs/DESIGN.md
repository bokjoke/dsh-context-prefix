# 设计说明

## 目标

在 DeepSeek Harness 中增加一个用户可见的配置项，并把该文本只注入到「发往模型的用户消息」开头。约束是：输入框、用户气泡、会话记录和任何持久化存储都不能出现插件预输入的前缀。

## 方案选择

### 1. 在模型请求阶段注入，而不是在输入框或会话层注入

如果向输入框或会话日志写入前缀，就必须随后从 UI 中过滤掉它，涉及输入框状态、消息渲染、复制、导出、标题生成、上下文统计等多个位置，任一遗漏都会让前缀泄露。因此本插件不保存任何带前缀的消息：

- 浏览器端只负责读写 config 中的 `prefix`，不接触对话消息。
- 宿主端只监听 `llm/stream`。该钩子位于 Agent Loop 完成请求组装之后、provider 适配器序列化之前，请求对象是临时的。
- 注入结果是通过浅克隆得到的临时请求，不修改原请求，更不写会话日志。

### 2. 只处理真实用户提交的消息

DSH 请求里 `role === 'user'` 的消息不一定是用户输入。时间线提示、重试提示、子代理中继、Agent 指令等也可能是 user 角色。`lib/prefix.js` 中的 `isHumanUserMessage` 同时要求：

```js
message.role === 'user'
typeof message.id === 'string' && message.id.length > 0
Array.isArray(message.content)
message.source?.kind === 'user'
typeof message.source.rpcId === 'string' && message.source.rpcId.length > 0
```

`rpcId` 来自真实 UI 提交；没有 `rpcId` 的时间线提示等合成消息不会被注入。标题/摘要请求不是 Agent Loop 请求，也不会注入。

### 3. 前缀作为独立文本块

对每条真实用户消息，前缀以独立内容块加入：

```js
content: [{ type: 'text', text: prefix }, ...message.content]
```

原因：

- 不拼接、不修剪，前缀的首尾空白、换行和 Unicode 都原样保留。
- 原文的文本块和非文本块（如图片）完全不变，顺序也不变。
- 当用户只发送图片等非文本内容时，仍能正确附加纯文本前缀。

在真实 DSH `0.4.0-rc.2` 上，模型能够把该文本块视为用户消息开头的内容（已用端到端对话验证）。

### 4. 重入去重

本插件在 `llm/stream` 上注册监听器并重新调用 `ctx.llm.stream(clone)`，让下游监听器和适配器都看到带前缀的请求。这带来一个风险：重新进入监听器时可能再次添加前缀，尤其是插件重载后旧监听器仍可能存活。

解决方式：

- 克隆前用 DSH 的 `markAgentLoopRequest` 保留 agent-loop 身份。
- 把克隆对象放入一个通过 `Symbol.for('dsh-context-prefix.internal-requests')` 挂在 `globalThis` 上的 `WeakSet`。该集合跨插件热重载共享；监听器遇到集合中的请求直接 `next()`。
- 更深一层的保护是 `prefixUserMessages` 是纯函数：即使被重复调用，也只会修改传入的消息数组副本，不会修改原请求。

### 5. 配置实时生效

`Config.prefix` 是带 `.volatile()` 的字符串字段。宿主通过 `ctx.settings.configure({ auto: false }, ctx.fiber)` 把该字段交给 DSH 的 settings 服务做原地更新。`resolveConfiguredPrefix` 每次请求时读取：

- 字段是 getter 时调用 `.get()`，因此 UI 保存后下一轮请求立即使用新值；
- 测试或已解包环境中允许直接传入字符串。

浏览器端通过公开服务 `configForms.get('context-prefix')` 读写同一条配置，并在保存时调用 `form.set('prefix', value)`。文本值不做 trim，支持多行和纯空白。

### 6. 客户端面板

`client.js` 以传统脚本形式导出给 `window.__ModuleLoader__`，由 DSH 客户端加载；不依赖 JSX 编译步骤。面板使用 DSH 的 `slots` 注册在 `plugins.bundle.config` 插槽，`key` 为 bundle 名 `dsh-context-prefix`；样式使用公开的 `--dsw-*` 变量，跟随明暗主题。组件状态：

- 展示值 = 未保存草稿（若有）或已保存值。
- 保存中禁用编辑与按钮；保存成功后清空草稿并显示「已保存」。
- 保存失败保留草稿并显示错误。
- 配置不可用/只读时给出提示。
- 通过 `aria-describedby` 关联说明文字，错误使用 `role="alert"`，状态使用 `role="status"`。

## 请求处理流程图

```text
Agent Loop
  └─ llm.stream(request)                request 深冻结、被 mark
       └─ handler (prepend: true)
            ├─ internalRequests.has(request)? ──是──▶ next()
            ├─ isAgentLoopRequest(request)? ──否──▶ next()
            ├─ prefix = getPrefix()（空）? ──是──▶ next()
            ├─ messages = prefixUserMessages(request.messages, prefix)
            │    └─ 没有真实用户消息? ──是──▶ next()
            ├─ clone = markAgentLoopRequest({ ...request, messages })
            ├─ internalRequests.add(clone)
            └─ ctx.llm.stream(clone)
                 └─ handler 再次进入 → internalRequests 命中 → next()
                      └─ 其余 llm/stream 监听器 → provider 适配器
```

## 失败与边界

- `getInternalRequests` 依赖 `globalThis` 上的 `Symbol.for` 键，仅影响同一进程/同一 realm 内去重；这是有意的进程内协作。
- `WeakSet` 不阻止克隆被 GC；请求结束后无需清理。
- 前缀为空、只有真实用户消息、请求不是 agent-loop 请求时直接 `next()`，直接返回下游返回值，不增加额外包装。
- 前缀处理不改变请求的 `sessionId`、模型、工具配置、`extra` 等其余字段（克隆只覆盖 `messages`）。
- 前缀只附加于消息自身，不改变 role/source/id；下游上下文统计是否把该文本计入 token 取决于其读取时机，但实际会发给模型并消耗 token。

## 安全与隐私

- 无新增网络端点、无遥测、无凭据读取、无文件写入。
- 唯一配置写入由 DSH 自身 `configForms` 完成，写入目标是当前 profile 中插件条目的持久化配置。
- 插件逻辑不记录用户消息或前缀到控制台或日志。
- 前缀对模型可见，因此不要在配置中保存密码或其他秘密（模型提供方会收到它）。
