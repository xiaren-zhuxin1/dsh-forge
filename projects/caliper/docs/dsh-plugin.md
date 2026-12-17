# DSH 插件设计（v6 已实现）

目标：让 DSH 在“发布金融结论”这一步强制走 caliper，而不是靠提示词自觉。

## 实现位置

`integrations/dsh-caliper-gate`。两层硬门禁：

1. **执行面**：注册 `caliper_check` 工具。模型传入最终答复全文、Verdict，数据默认由插件按 `symbol + asof` 构建，`data_path` 默认不信任；插件跑 `caliper verify --provenance --out`。默认 `answerBinding=section` 时再跑一次 `caliper render --provenance`，答复必须原样包含 render 产出的已校验事实块，块外正常回答用户问题；缺块返回 `ANSWER_MISMATCH` + `A002` 和 canonical 块，含块时收据绑定答复全文。render v2 把「已校验事实」与「模型陈述（未经校验）」分区。`REFUSED`、不接受的 `DEGRADED` 或 `ANSWER_MISMATCH` 由 `tools/post-execute` 改写成 `isError`，失败项作为纠正反馈回灌，模型在同一回合内重试。
2. **审计面**：`agent/turn-stopping` 读取最后一条 assistant 文本，接口不可读时按 `ANSWER_UNREADABLE` 失败关闭；按 `session + workspace + answer SHA-256 + turn + TTL` 查收据；没有有效收据就 `agent.steer(...)`，同一答复重复失败达 `repeatLimit` 先给一次降级 steer，仍原样重复或达到 `maxAttempts` 才抛错让回合失败。工具阶段另写 `event=tool-check` 审计，逐次记录状态、答案哈希、收据、失败规则、耗时、数据来源与是否复用。

v4.1 再补三条：`trigger=financial` 命中后对本会话粘性，改写措辞不再豁免；同一答复连续未通过达到 `repeatLimit` 抛 `CALIPER_GATE_REPEAT` 立即终止；`caliper render` 不支持 `--provenance` 时去掉参数重试并记住能力位。v4.2 补工具阶段：失败按 `session + turn` 计数、阻断文案显示真实次数、超过 `maxAttempts` 明确提示重复无效，同回合相同答复命中可交付收据时直接复用；`financial` 触发同时读用户问题，用户问过金融后措辞平淡的答复也会被拦。

v5（插件 0.14.0 / caliper 0.8.0）针对实测「答非所问 + 误结论」做结构性修复：`trigger=financial` 先按最后一条用户问题分域，大盘/指数/盘中/境外答复只要求披露与出处（`L302`），不再被拉进没有数据源的 verdict 返修循环，放行写 `DOMAIN_OPEN` 审计；答复夹带个股方向结论仍须收据，个股粘性不覆盖后续大盘问题。默认绑定从整文替换（render-once）改为 `section` 分区嵌入，模型对用户问题的回答不再被 render 存根顶掉。`repeatLimit` 到达时先给一次降级 steer（只保留可复算事实与披露），仍原样重复才终止。render 头部固定携带「口径：A 股个股日线，截至基准日；盘中与实时变化不在本校验范围」，防止旧日线结论被读成当前盘中判断。

v6（插件 0.15.0 / caliper 0.9.0）两项优化：**门禁不侵入原始问题**——收据门禁改为结论触发，只由答复中的个股方向性结论（代码 + 方向词）触发；问事实、问背景、问大盘、问外盘正常回答，无方向的金融数字只要求披露；会话粘性删除，防逃逸改为回合级（`gatedTurns`），同一回合被打回后删词改写不能逃逸，新问题重新路由。**最终输出说人话**——render v3 标题改「校验附注」，summary 置顶、元信息一行、去重精简，事实/陈述分区与注入防御保留；披露措辞改「以下数字未经独立复核」+ 出处；提示词明确先完整回答用户的问题再嵌块，不把回答改成门禁模板。

v6.2（插件 0.16.0）修实测污染链：问大盘复盘，模型读工作区遗留的旧 verdict 当先例，给无关个股写 verdict 并嵌校验附注块，块内「方向：看空」又触发门禁索要收据。修复：`hasStockDirection` 用 `stripVerifiedBlocks` 排除校验附注块内部、只看块外文本（块内方向是已校验结论元信息，不触发门禁；块外另有方向结论仍须收据）；提示词明说历史 verdict/answer 不构成先例、复盘/大盘类问题直接回答并披露、不挑无关个股当过门禁的“测试标的”。建议会话结束清理 `.caliper/verdict_*`、`answer_*` 临时产物。

v6.3（插件 0.17.0）新增 `R101` 问题相关性校验（工具层拒绝为大盘/盘中/境外泛问自选个股签结论）与 `L303` 复盘类答复披露要求，并补全金融意图词表（「复盘」）、指数独立口径字段（F103）、审计 stateDir 落点。

v6.4（插件 0.18.0）降低模型使用门禁的认知成本：section 绑定支持占位符 `{{caliper_block}}` 一次过——工具自动嵌块、收据绑定成品答复、返回 `ANSWER_COMPOSED` 与成品全文，模型原样发出即可，消除「answer 须含块但块要渲染后才有」的鸡生蛋问题，不用本地复刻块格式或预留两次调用；块由工具生成更安全。提示词劝阻为大盘宽度/涨跌家数逐页抓数百页行情（抽样或列数据缺口即可），工具描述与提示词写明一次过流程以减少模型读源码。

v6.10（插件 0.19.2，候选 CR-D01）方向判定补口语化买入词：旧词表只有书面动作词，session-0062dbca 的「能参与，但要按回踩低吸的强势股做」被判 `DOMAIN_OPEN`、不需要收据。改为 `STRONG_CLAIM` + `WEAK_CLAIM` 两层词表，并补紧邻否定前缀/句内否定/盘口三组豁免（否则「不要低吸」「不做打板接力」「低吸资金」全部误杀）。样本集正例 10 / 反例 13，全部通过；登记见插件 `docs/RULE_CANDIDATES.md`。

v6.9（插件 0.19.1）工具侧也按工作区判激活：session-afee168a 在 `/home/lucas/Analysis`（无 `.caliper/enabled`）里 `caliper_check` 跑了 5 次、落审计与 `verified.json`。`activation: project` 此前只在回合门禁判定，工具是进程级全局注册、任何工作区可执行，与 DESIGN.md「全局安装不影响没有标记的项目」矛盾。新增 `workspaceActive()`（只看工作区，不带会话记忆），工具最前面短路返回 `NOT_ACTIVE`，不跑 CLI、不签收据、不写审计，post-execute 走 accept；工具描述写明只在启用工作区调用。

v6.8（插件 0.19.0）修 v6.7 的越预算豁免：预算早退放在 `turn-stopping` 所有检查之前，越 45 分钟后收据门禁、披露、交付物与口径检查全部被跳过，未校验的方向结论也能交付。改为预算只取消 steer：硬约束照常执行，不合规抛 `CALIPER_GATE_BUDGET` 失败关闭，已合规答复照常放行，`TURN_BUDGET` 降为审计标记。附带测试卫生修复：`r101` 假 runner 不再把产物写进仓库（删除已提交的 `integrations/dsh-caliper-gate/data`、`.gitignore` 去尾斜杠）、`plugin.test.mjs` 不再写死他人机器的 DSH 模块路径（解析不到即 skip）、`budget.js` 支持注入时钟与 `clearAll()`、装配钩子保留段对象字段并对 `next()` 返回值做回退。

v6.7（插件 0.18.3）回合时间预算：session-b254565d 跑 4 小时 09 分，其中 140.5 分钟是模型在 bash 里 `sleep` 做冷却重试（51 次调用、单次 600s、`timeoutMs` 到 720000），端点 30 轮重试从不成功。sleep 在 bash 工具里，门禁拦不到过程，只能拦「再来一轮」：越 `turnBudgetMinutes`（默认 45）后 `turn-stopping` 不再 steer，按现状收口并审计 `TURN_BUDGET`；`caliper_check` 同步在 summary 前置 `B101 超预算`。教训：任何「让模型自己等」的设计都不受门禁约束，只能用预算把回合封口。

v6.6（插件 0.18.2）`activation: project` 真正按工作区生效：插件与提示词段都是进程级全局注册，旧实现注册即写死文本，未带 `.caliper/enabled` 的工作区也被注入门禁提示词。改为注册空占位段，文本由 `system-prompt/assemble` 按当次装配所属工作区填入，并用装配方 ctx 解析工作区、每步返回段副本避免跨工作区串味。

v6.5（插件 0.18.1）修 v6.4 的在线事故：插件把 `{{caliper_block}}` 原样写进 `systemPrompt.section()` 的段文本，而 DSH 系统提示词层默认对段文本做 `{{name}}` 插值，该名字不是注册变量 → 装配阶段抛 `unknown prompt variable`，会话无法开始。修复：该段注册时 `interpolate: false`；回归测试必须用真实 `renderPrompt` 渲染段文本，不能只断言假 ctx 收到的对象。今后任何插件段文本出现 `{{...}}`，要么引用已注册变量，要么关插值。

## 为什么不再只做 turn-stopping

v1 只靠 `agent/turn-stopping` + `stop_hook.py`，模型必须先写 handoff、再调外部脚本；工具级失败无法在同一回合内结构化重试。v2 把“校验”前移成工具调用，把“最终答复绑定”留在回合边界：

- 工具级：失败 → `post-execute block` → 模型立刻看到 `F101/F102/...` 失败项；
- 工具级：verify 通过但答复不等于 render 产物 → `ANSWER_MISMATCH` → 模型拿到 canonical 全文重调；
- 回合级：没有收据 → `steer` → 模型补调用；
- 收据绑定答复哈希，防止“拿安全答案过检、再换危险答案”；`render` 模式进一步防止“拿无关的安全 verdict 过检、再自由发挥长文”。

## 使用的 DSH 扩展点

- `ctx.tools.register(ToolDefinition)`：注册 `caliper_check`，注册即绑定当前 fiber；
- `tools/post-execute`：`{kind:'block', feedback, info}`；
- `agent/turn-stopping`：serial，`agent.steer(UserMessage)`；
- `ctx.agents.turnBoundaryOf(session).lastTurn`：回合号权威来源；`session/event` 的 `turn/start` 与 `turn/end` 只做兜底和清理；
- `agent/disposed`：清理会话收据和计数；
- `ctx.effect`：生命周期释放；
- `ctx.systemPrompt.section()`：门禁规则前置告知；
- `ctx.workingDirectory.ensure(agent, signal)`：取工作目录；
- 原生 `Config` schema：DSH 启动时校验配置，`--dump-config-schema` 可见；运行时 `normalizeConfig` 深合并后复用同一份 schema，不再维护第二套类型校验，并做组件兼容性检查。

没有 `ctx.tools.guard()`、没有 `publish_audited`；这些是旧方案，v2 不再依赖。

## 启用

默认 `mode=enforce` + `activation=project`：只有项目根存在 `.caliper/enabled` 或 handoff 文件时才生效。全局安装不会误伤普通项目；`mode=observe` 先观察误杀。

```text
.caliper/enabled
```

## 兼容

`backend` 默认 `tool`。`auto` 先看收据；只有 `components.toolGate=false` 时才回退 handoff 文件，工具门禁可用时不会退回弱路径。`backend=handoff` 直接调用 v1 `integrations/workbuddy-stop-hook/stop_hook.py`，保留 `answer_path`、`stop_state.json`、`CALIPER_MAX_ATTEMPTS`、`CALIPER_ALLOW_DEGRADED`。这条回退路径不受 `answerBinding=render` 约束，强度低于工具模式；需要 v1 兼容时显式用 `handoff` 或 `auto`。

## 已知限制

- 已在隔离的 DSH `0.2.2-rc.5` headless profile 验证插件加载、配置树和原生 schema；带真实模型凭据的回合仍需手工跑。
- `answerBinding=section` / `render` 会额外跑一次 `caliper render`，延迟接近双份 verify；延迟敏感项目可切到 `unbound`，但 `unbound` 不构成答复绑定，也不校验答复与 verdict 的语义覆盖关系。
- `render v2` 已把 `claim.statement` 等模型文本移入「模型陈述（未经校验）」区，`render` 绑定只保证“用户看到的是 render 产物、且分区没有被改写”，不保证模型陈述经过语义校验；`--provenance` 覆盖 `claim.statement`、`summary`、`invalidation`、`data_gaps` 里的数字。
- `caliper data build` 可能访问行情源；稳定场景应预构建数据包并使用 `data.mode=path`。默认 `data.allowPath=false`，`auto` 模式不接受模型提供的 `data_path`，避免模型用自洽数据包自证。
- 收据只在进程内存中，TTL 到期、`turn/end` 或 agent dispose 后失效。

详细配置、工具参数、状态机与故障排查见 `integrations/dsh-caliper-gate/README.md` 和 `docs/DESIGN.md`。
