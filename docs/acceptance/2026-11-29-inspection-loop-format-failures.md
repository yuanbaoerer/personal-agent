# 2026-11-29 · 巡检报告闭环：交付格式失败记录

> 目标：在真实飞书私聊提问「当前最值得推进哪件事」，同一会话收到带 GitHub 证据链接的报告。
> 结果：**未通过**。九轮真实任务里，分析内容多次已经可用，但没有一轮同时满足「合法报告 + 证据可核验 + 自动投递」。2026-11-29 由 owner 决定暂停处理，本文件记录现场，供后续接手。
> 本记录不改变 C04/C11 的 PARTIAL 结论，也不构成 E3 通过。

## 环境

| 字段 | 值 |
| --- | --- |
| 分支 | `fix/receipt-continuation-budget`，基点 `a02c557`，未合并 |
| 模型 | `opencode-go/deepseek-v4.1-flash` |
| Node | 26.12.0 |
| 出网 | 服务以 `NODE_OPTIONS=--use-env-proxy` 启动，代理 `127.0.0.1:7890` |
| 只读授权 | `yuanbaoerer/personal-agent`，preauthorization 至 2026-11-30T10:54Z |
| 项目绑定 | `personal-agent → yuanbaoerer/personal-agent`，repoId `1445007789` |
| 确定性测试 | 687 通过 |

## 轮次

| # | Task | 结束状态 | 成功读取 | 原因 |
| --- | --- | --- | --- | --- |
| 1 | `f2c266f9` | failed | 0 | 提案参数不是 `repo`/`ref` 的合法形状 |
| 2 | `14be248c` | failed | 0 | 每次读取都要逐条审批，审批过期 |
| 3 | `7f4c20c3` | failed | 3 | 三次成功读取占满 3 次派工额度，无法汇总 |
| 4 | `50d118c7` | failed | 1 | 本机直连 GitHub 间歇性 TLS 失败 |
| 5 | `8cca457a` | waiting_user | 3 | 证据里的 `/pulls` 列表页被核验器拒绝 |
| 6 | `997d8917` | waiting_user | 4 | 声明字段/类型与回执不匹配 |
| 7 | `0beadba9` | succeeded（owner `/ack`） | 0 | Router 把旧回执写进 goal，Worker 未读取 |
| 8 | `1c4d3d39` | failed | 3 | 一次输出两个 JSON 对象 |
| 9 | `1eec634b` | failed | 3 | `evidence` 为空数组 |

第 7 轮投递的是 `/ack` 确认，不是核验通过的报告；不计入闭环。

## “交付格式”具体指什么

Worker 只能返回一段文本，host 按以下契约把它当作程序数据：

1. **一个 JSON 对象**：host 取第一个 `{` 到最后一个 `}`；多对象、围栏、前后散文都可能导致解析失败。
2. **必填结构**：`status` ∈ `working|waiting_user|waiting_external|ready|failed`；`summary` 非空；`evidence` 为非空数组，每项 `{kind, value}`；`ready` 才进入完成核验。
3. **绑定仓库的证据**：`completionCriteria` 含 `repo`、`requiredEvidenceKinds:["github"]`、`requireStructuredClaims:true`。因此还要求至少一条 `githubClaims`，且每条必须在同仓库、同任务版本的成功回执里找到同名字段与同值。
4. **链接来源**：`evidence` 里的 GitHub URL 只能来自回执的 `source` / item `url`，或是由成功的 `issues/pulls/commits` 读取对应的规范列表页；从 issue 正文抄来的链接不算。
5. **判定**：不满足时首轮自动 requeue 补一轮（把具体原因写回 Worker 提示）；第二次仍不满足，按 verdict 落到 `needs_review` 或 `failed`。

观察到的违规都属于第 1、2、3、4 条，而非分析本身：空证据、双对象、裸换行、字符串布尔、单数 `issue` 别名、无回执链接、零读取。

## 已提交的修复

| 提交 | 行为 |
| --- | --- |
| `202f735` | Worker 的 `ref`/列表读取按任务绑定解析仓库；不匹配项目/仓库仍拒绝 |
| `163c758` | 成功回执后的续跑不占失败重试；模型/工具预算不变 |
| `7c8b3f5` | 成功列表读取可引用其规范列表页；被拒链接点名具体 URL |
| `565f6f0` | 终端任务后的明确重试直接建新任务，不再二次确认 |
| `922e1f4` / `21ca18d` | 提示明确结构化声明门槛；容忍字符串内裸换行；接受 `issue/pull` 别名与回执字段；类型化声明可省略 `repo` |
| `a9c1724` | 声明值按语义比较（`"false"` 对 `false` 通过，写反仍拒绝） |
| `9ee3b28` / `ff34c81` / `02e8ace` | 任何未通过核验或非法 JSON 都自动补一轮，原因写回提示；第二次仍失败才保留终态 |
| `21ca18d` | Worker 提示列出可引用的回执 URL，正文链接不再被误当证据 |

## 剩余问题与建议

1. **决定性组装（推荐）**：Worker 只提交 `{recommendation, rationale, evidenceRefs[], claims[]}`，飞书正文由程序按回执生成。自由文本 JSON 的格式失败将不再存在。
2. 备选：给 Worker 真正的 function-calling 通道，而不是文本 JSON。
3. Router 侧建议在程序层校验 goal 不含旧 URL/SHA，而不只靠提示。
4. 网络前提：本机直连 GitHub 不稳定，服务必须带 `NODE_OPTIONS=--use-env-proxy`；否则 `fetch failed`。
5. 验收口径：本轮没有可签收的 E3；C04/C11 仍为 PARTIAL。

## 继续复现

```sh
HOST=127.0.0.1 NODE_OPTIONS=--use-env-proxy \
  node --env-file-if-exists=.env apps/agent/src/main.ts
```

预授权过期后先在飞书发送 `/allow-read yuanbaoerer/personal-agent`，再发送巡检问题。任务与投递记录在 `data/agent.sqlite` 的 `pa_tasks` / `pa_actions` / `pa_outbox`；模型原始输出在 `data/pi.sqlite` 的 `entries`。
