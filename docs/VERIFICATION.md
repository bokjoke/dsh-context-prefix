# 验证记录

记录日期：2027-01-01（Asia/Shanghai）  
环境：Windows，DeepSeek Harness Desktop `0.4.0-rc.2`，profile `desktop`。

## 1. 自动化单元测试

命令：

```powershell
node --test
```

结果：14 个测试全部通过（Node `v24.22.3`）。覆盖：

- 多条真实用户消息分别加前缀、原文和非文本块保留、冻结请求不变；
- 合成时间线消息、重试、子代理中继、Agent 指令、工具/助手消息不加前缀；
- 空前缀和空白前缀；
- 标题/摘要等非 agent-loop 请求不加前缀；
- 每次请求读取最新前缀、同一个冻结请求重复执行、重入只注入一次；
- 真实用户消息判定（`rpcId`、role、content/source 形态）；
- 配置 getter/字符串读取；
- 跨插件重载共享去重集合、依赖校验。

## 2. 真实 DSH 设置界面验证

在 DSH 窗口的 **插件 → 上下文前缀** 页面：

1. 页面展示标题「上下文前缀」、版本 `0.1.0`、包名 `dsh-context-prefix`、说明「在发送给模型的用户消息前添加可配置的前缀，同时不在输入框和对话中显示该前缀。」。
2. 设置区出现「消息前缀」文本框、说明文字、**保存** 与 **放弃更改** 按钮；下方显示组件「上下文前缀」处于「运行中」。
3. 在文本框输入 `【测试前缀-7f3a】 `（末尾有一个空格），点击 **保存**。
4. 保存后按钮变为不可用，右侧显示「已保存」。
5. 查看 profile 的 `cordis.patch.yml`，新增条目为：

   ```yaml
   - id: context-prefix
     name: dsh-context-prefix
     config:
       prefix: "【测试前缀-7f3a】 "
   ```

   文件为正确 UTF-8；中文和末尾空格均保留。

截图：[docs/images/settings.png](images/settings.png)（输入测试前缀并保存后的真实界面）。

## 3. 真实对话端到端验证

在 DSH 新建对话，输入并发送：

```text
请只回复你收到的这条用户消息最开头的方括号内容（不要解释，不要调用工具）。
```

观察：

1. **输入框**：输入的内容为上面原文，没有出现 `【测试前缀-7f3a】`。
2. **用户气泡**：只显示上面原文，没有前缀。
3. **模型思考**：`The user message starts with "【测试前缀-7f3a】". They want only that bracketed content as reply, no explanation, no tools.`
4. **助手回复**：`【测试前缀-7f3a】`（这是按测试要求复述前缀，用来证明模型确实收到了它；普通使用时模型输出不会被过滤）。
5. **落盘会话**：在同一次会话的原始事件中，`user/message` 的内容只有用户原文；`assistant/message` 的推理记录明确读到前缀。

截图：[docs/images/test-chat.png](images/test-chat.png)。图中用户气泡只显示原文，而模型思考与回复证明前缀已随用户消息发送给模型。

落盘事件（会话 id `0d1344c8-fc96-4bbe-82bb-9fd6893aff06`）摘要：

```text
user/message:
  请只回复你收到的这条用户消息最开头的方括号内容（不要解释，不要调用工具）。

assistant/message:
  [reasoning] The user message starts with "【测试前缀-7f3a】". They want only that
              bracketed content as reply, no explanation, no tools.
  [text] 【测试前缀-7f3a】
```

该会话的持久化用户消息不含前缀，说明插件没有把预输入内容写入会话记录。

## 4. 验证后的清理

端到端验证后，在插件设置页清空「消息前缀」并保存，避免测试前缀影响日常对话。插件保持安装并启用。上文截图保留验证当时的测试值。

## 5. 复验方法

1. 在 **插件 → 上下文前缀** 中设置一个容易辨认的前缀，保存。
2. 新建对话发送一条短消息，检查输入框和用户气泡只有原文。
3. 让模型复述用户消息开头内容（如本记录中的提示），若模型能准确复述前缀，说明注入生效；不要让模型在普通对话中复述前缀，以免用户误以为前缀显示在对话中。
4. 在会话日志中确认 `user/message` 只有原文。会话日志位置随 DSH 版本变化，本机位于 `.dsh/sessions/<工作区编码>/<会话目录>/session.v4.jsonl.zstd`，内容为 zstd 压缩的 JSONL。
5. 验证完成后清空前缀并保存。

## 6. 未覆盖项

- 未在 DSH 的其他版本、其他操作系统或其他 profile 上执行真实界面验证。
- 未对长文本/超大历史请求做性能基准；注入本身是 O(消息数 + 内容引用) 的浅拷贝与数组展开。
- 未对模型自行复述前缀做内容过滤（按设计不做）。
