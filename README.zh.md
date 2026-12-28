# 审批洞察（Approval insight）

[GitHub 仓库](https://github.com/o-O-0-0/dsh-approval-insight) · [问题反馈](https://github.com/o-O-0-0/dsh-approval-insight/issues)

一个 DeepSeek Harness（DSH）插件：在审批卡里补充上下文——这次调用位于哪一轮哪一步、当前步骤可见思考的精炼摘要，以及「允许一次／拒绝」分别意味着什么。需要时还可以手动点击，让当前会话模型给出带「推测」标签的后果解读。

插件不改变审批策略、审批决定或卡片上的任何按钮；只接管 DSH 审批卡已有的详情插槽。

## 能做什么

- **步骤依据**：显示「第 N 轮 · 第 M 步」、调用链（例如 `run_code → pwsh`）和一行精简的调用预览。
- **摘要优先**：展开后只显示这段可见思考的自动节选摘要（最多 220 字符）。摘要下方的下划线文字链接 **查看完整内容** 才按需展开完整可见思考、助手说明与格式化后的完整参数，避免默认就铺满大段内容。
- **准确的决策说明**：根据当前挂起的审批请求区分沙箱升级（带权限模式）、Auto review 拒绝的人工覆盖、普通审批、未知类型；读不到审批类型时不会声称「按当前权限执行」。
- **按需 AI 解读**：点击 **AI 解读后果（推测）** 才调用当前会话的模型一次，返回结构化的「允许后可能发生 / 拒绝后 / 无法确定 / 置信度」。结果明确标为推测，不是保证，也不会自动发起。
- **中英文界面**：跟随 DSH 客户端语言设置。

## 环境要求

- DeepSeek Harness `0.4.0-rc.1`（本次兼容性更新在此版本验证；manifest 声明 `engines.dsh: ^0.4.0-rc.1`）。客户端依赖 DSH 的 slot 与内部会话数据，后续版本可能需要更新。完成 `connection:authentication` Cordis 键迁移后，不再声明支持 DSH 0.3.x。
- 没有 npm 运行时依赖、无需构建；Node.js 22+ 仅用于跑测试。

## 安装

在本仓库检出目录下：

1. 在 DSH 中打开 **插件 → 添加插件**，选择本目录（或等价的本地插件入口），按需启用。
2. 刷新一次 DSH 窗口，让浏览器侧插件模块被加载。

也可以用 DSH CLI 把本目录加入 profile（把 `desktop` 换为你窗口实际使用的 profile 名）：

```sh
dsh plugin --profile desktop add /absolute/path/to/dsh-approval-insight
```

也可以从公开仓库克隆后，把克隆下来的目录传给同一个命令：

```sh
git clone https://github.com/o-O-0-0/dsh-approval-insight
dsh plugin --profile desktop add ./dsh-approval-insight
```

不需要手动编辑 profile 文件。

## 使用

打开任意普通审批卡（例如沙箱升级审批、工具调用审批）即可在审批理由下方看到插件内容：

1. 步骤行、调用预览和带下划线的 **查看依据** 文字链接。
2. 点「查看依据」看到这一步思考的摘要，以及 Allow once／Reject 的规则说明。
3. 点摘要下方的下划线链接 **查看完整内容**，才会展开完整的可见思考、助手说明与调用参数。
4. 如需更具体的解读，点 **AI 解读后果（推测）**：会消耗一次模型调用；失败可重试。成功结果只对当前这次挂起的审批缓存在组件内存中。

允许/拒绝仍由 DSH 原审批卡按钮决定，插件不添加任何授权按钮。

### AI 调用做了什么

- 只有点击后才发生；由 Host 路由 `POST /approval-insight/api/explain` 处理。
- Host 通过 `ctx.sessions.get(sessionId).requestHeader().config` 取得当前会话的 provider 与 model；这一版没有模型覆盖。
- 请求只包含本次调用的工具名、参数、轮次/步骤/调用链、可见思考、助手说明与当前审批理由，并在发送前按上限截断；不发送完整会话或系统提示。
- 路由通过 DSH 的 `connection.admit` 做同源准入且失败即拒绝；无 CORS、无持久化，不记录请求或回答内容。
- 插件配置的 `timeoutMs` 控制模型调用超时（默认 30000 毫秒，钳制在 1000–120000）。

## 配置

```yaml
- id: approval-insight
  name: dsh-approval-insight
  config:
    timeoutMs: 30000
```

## 已知限制

- 只展示已加载会话中本来就可见的 reasoning / 助手文字，不展示隐藏思维链。
- 官方 Auto review 审查员自己的推理和 risk 被官方插件丢弃，详情插槽无法读取；卡片标题里的拒绝理由仍是 DSH 给的那一条。
- 摘要是对 reasoning 的确定性节选，不是模型改写的语义摘要；完整原文仍可一键展开。
- 如果这次调用不在已加载的 Chat 快照里（例如被分页掉的历史），会明确说明步骤上下文不可用，但仍然显示决策规则。
- AI 解读由同一会话模型生成（不是独立审查员），只能当作阅读辅助，不是保证，也不能作为安全决策依据。
- 标题里较长的审批理由由 DSH 原审批卡渲染；本插件不替换整张卡片，也不接管结果处理。
- 针对 DSH `0.4.0-rc.1` 开发，后续内部 API 变化可能需要更新。

## 开发

```sh
node --test
```

测试覆盖请求校验、严格 AI 输出解析、流式文本拼装、使用假 LLM 的 explainer、Chat 节点上下文提取、审批类型分类、请求截断和摘要辅助函数。设计文档在 [`docs/superpowers/specs/2026-12-25-approval-insight-design.md`](docs/superpowers/specs/2026-12-25-approval-insight-design.md)。

## 隐私与安全

- 插件不存储、不记录数据；结果只存在于当前挂载的审批详情组件内存中。
- HTTP 路由只存在于本地 DSH Host，并通过宿主 connection 服务准入；插件不直接请求外部端点，模型请求由已配置的 DSH LLM adapter 发出。
- 模型提示将工具参数、思考与审批文字一律当作不可信数据，而不是指令。

## 许可证

MIT，见 [LICENSE](LICENSE)。
