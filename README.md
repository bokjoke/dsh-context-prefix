# 上下文前缀 · dsh-context-prefix

一个 DeepSeek Harness（DSH）插件：在发往模型的正常对话请求中，把设置里填写的前缀加到用户消息最前面；输入框、用户消息气泡、对话界面和本地会话记录中都只保留用户输入的原文。

| 设置界面 | 端到端验证 |
| --- | --- |
| ![设置界面](docs/images/settings.png) | ![对话验证](docs/images/test-chat.png) |

> 截图为验证时的测试前缀 `【测试前缀-7f3a】 `。验证完成后已清空测试前缀，避免影响日常对话；插件保持安装并启用。

## 功能

| 需求 | 实现 | 验证结果 |
| --- | --- | --- |
| 配置界面提供一个可输入文本的框 | 插件详情页的「消息前缀」多行文本框，支持多行、空格和中文 | 在真实 DSH 窗口中输入并保存成功，见 [设置界面](docs/images/settings.png) |
| 每次对话的用户发送内容前添加配置的前缀 | 在 `llm/stream` 水合阶段给发往模型的真实用户消息前置一个文本块 | 模型明确读到 `【测试前缀-7f3a】` 并按测试要求原样回复，见 [对话验证](docs/images/test-chat.png) |
| 用户输入框和对话文本中不显示预输入前缀 | 只修改临时的模型请求副本，不写入会话日志、不修改输入框状态 | 输入框和用户气泡只有用户原文；落盘会话的 `user/message` 也只有原文 |

补充行为：

- 保存后下一轮请求立即生效，不需要重启 DSH 或重载插件。
- 前缀按原样保留，包括首尾空格、换行和纯空白前缀；留空表示关闭注入。
- 只处理正常对话中真实由界面提交的用户消息（`source.kind === 'user'` 且有 `rpcId`）；不处理会话标题/摘要、重试、子代理消息、系统提示、工具结果和其他角色消息。
- 一次请求中，历史里每一条符合条件的用户消息都会带上同一个前缀，而不只处理最后一条，因此模型看到的每一轮用户输入都有前缀。
- 插件只做本地请求改写：没有网络请求、账号凭据、遥测或自定义 RPC 接口。

## 当前安装状态

本仓库已经作为本地 bundle 安装到 DSH 的 `desktop` profile，并在插件页显示为 **上下文前缀**（`v0.1.0`，运行中）。打开 DSH 的 **插件 → 上下文前缀** 即可看到设置框。

测试前缀在验证结束后已清空，因此当前配置为 `prefix: ""`（不注入任何内容）。要启用时，在设置框里输入你自己的前缀并点击 **保存**。

测试环境：DeepSeek Harness `0.4.0-rc.2`（DSH Desktop，Windows）。

## 安装到其他 DSH 环境

需要 DSH `>= 0.4.0-rc.1`（`package.json` 的 `engines.dsh`）。

1. 使用 DSH 插件管理器的本地 bundle 安装能力，将本目录（绝对路径）安装到目标 profile。本环境通过 DSH 的 `plugin_manager` 的 `install_bundle` 完成，安装后 profile 中注册了 bundle `dsh-context-prefix`。
2. 打开 **插件 → 上下文前缀**，确认插件处于「运行中」。
3. 在「消息前缀」中输入前缀并保存。

插件在 profile 的 `cordis.patch.yml` 中对应一条配置：

```yaml
- id: context-prefix
  name: dsh-context-prefix
  config:
    prefix: ""
```

通常不需要手动编辑这个文件；在设置页保存时，客户端会通过 DSH 的 `configForms` 服务写入它。

> 本包未发布到 npm，`package.json` 中保留了 `"private": true` 以避免误发布。仓库仍可作为 GitHub 仓库正常使用；如需发布到 npm，请先移除该字段并补全发布元数据。

## 使用

1. 打开 DSH 左侧 **插件** 页，在「已安装」中选择 **上下文前缀**。
2. 在 **消息前缀** 文本框中输入内容，例如：

   ```text
   请始终使用简体中文回答。
   ```

3. 点击 **保存**（或在文本框内按 `Ctrl+Enter` / `Cmd+Enter`）。按钮旁显示「已保存」后生效。
4. 回到任意对话发送消息。用户气泡和输入框只显示你输入的消息；模型收到的是「前缀 + 用户消息」。
5. 清空前缀：删除文本框里的内容并 **保存**。编辑未保存时可点击 **放弃更改** 恢复到已保存的值。

## 工作原理（简述）

```text
用户发送原文
    │
    ├─ 输入框 / 用户气泡 / 会话日志：始终只保存原文
    │
    └─ Agent Loop 组装请求 → llm/stream 监听器（本插件，prepend）
                                  │
                                  ├─ 读取当前 prefix；为空则直接放行
                                  ├─ 复制请求，为每条真实用户消息前置 { type: "text", text: prefix }
                                  ├─ 标记副本，再次进入 llm/stream（避免重复添加）
                                  └─ 下游模型适配器只看到带前缀的副本
```

核心技术点：

- 宿主半部在 `llm/stream` 瀑布式钩子上以 `prepend: true` 注册；只处理被标记为 agent-loop 的请求。
- 不修改 Agent Loop 传入的深冻结请求；构造浅克隆、使用 `markAgentLoopRequest` 保持请求身份，再通过 `ctx.llm.stream(clone)` 重新进入瀑布。
- 使用跨热重载共享的 `WeakSet` 标记自己创建的副本，保证每次请求只注入一次，即使插件被重载。
- 浏览器半部通过 DSH 官方客户端模块加载器注册原生设置面板，使用 `slots`、`locale`、`configForms` 服务，不引入独立前端构建链。

更细的钩子顺序、边界情况与设计取舍见 [docs/DESIGN.md](docs/DESIGN.md)。

## 测试

单元测试只依赖 Node.js 内置模块（Node `>= 20`）：

```powershell
node --test
```

当前结果：**14 个测试全部通过**，覆盖消息筛选、前缀原样保留、冻结请求保护、重入去重、热更新、空白前缀和异常依赖。

真实 DSH 端到端验证的步骤、可复现证据和边界见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

真实的端到端验证摘要（`desktop` profile，DSH `0.4.0-rc.2`）：

1. 在插件设置页输入 `【测试前缀-7f3a】 ` 并保存。
2. 新建对话，发送：`请只回复你收到的这条用户消息最开头的方括号内容（不要解释，不要调用工具）。`
3. 用户气泡只显示上述原文；模型思考中出现 `The user message starts with "【测试前缀-7f3a】"`，回复 `【测试前缀-7f3a】`。
4. 落盘的 `user/message` 内容只有第 2 步的原文，没有前缀；`assistant/message` 中的思考明确读取到了前缀。

## 已知边界

- **只隐藏插件预输入的前缀，不过滤模型输出。** 如果模型自己复述了前缀（如上述测试让模型复述），这段文字会正常显示在助手消息中。
- 前缀仅存在于「本次发往模型的请求副本」中。会话导出、复制原文、查看历史记录都不会带前缀，这是有意设计。
- 前缀同样应用于请求历史里的真实用户消息，所以长前缀会增加每轮输入 token 用量；请按需填写。
- 若同时安装其他也会改写用户消息的插件，实际拼接位置取决于 `llm/stream` 监听器顺序。本环境同时启用了 `dsh-context`（系统提示词前缀），两者可共存，已验证本插件前缀出现在真实用户消息开头。
- 修改前缀后在下一轮请求生效；已经发出的请求不会回改。
- 目前仅在本仓库对应的 Windows DSH Desktop `0.4.0-rc.2` 上完成真实界面验证；其他 DSH 版本/平台需要按 [docs/VERIFICATION.md](docs/VERIFICATION.md) 重新确认。

## 仓库结构

```text
.
├─ index.js                  # 宿主入口：Config、settings 接入、llm/stream 监听
├─ client.js                 # 客户端入口：插件设置页原生面板
├─ lib/prefix.js             # 纯函数：消息筛选、前缀注入、重入去重
├─ test/prefix.test.mjs      # 14 个单元测试
├─ cordis.patch.yml          # DSH bundle 注册补丁
├─ locale/                   # 中英文插件名称与描述
├─ icon.svg                  # 插件图标
├─ docs/images/              # 真实 DSH 界面截图
├─ docs/DESIGN.md            # 设计说明
├─ docs/VERIFICATION.md      # 验证记录
├─ CHANGELOG.md
└─ LICENSE
```

## 许可

[MIT](LICENSE)
