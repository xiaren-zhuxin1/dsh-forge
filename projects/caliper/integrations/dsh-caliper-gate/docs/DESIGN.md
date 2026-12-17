# DSH Caliper Gate v6 设计

## 目标

把 Caliper 的确定性校验结果变成 DSH 的**硬约束**，而不是提示词建议：

1. 模型准备交付 A 股个股金融结论时，必须先通过 `caliper_check`；
2. 校验失败时，模型在同一回合内收到结构化失败项并返修；
3. 返修次数用尽仍不通过时，先给一次降级出口（只交付可复算事实与披露），仍原样重复才让回合失败，未审计结论不落到用户手里；
4. 门禁范围与校验能力对齐，且不侵入原始问题：收据门禁只由答复中的个股方向性结论触发；其余金融数字只要求披露与出处，不逼模型编造 verdict，也不整文替换模型答复；防逃逸按回合生效，新问题重新路由；
5. 全局安装不误伤普通项目，项目可以按需启用；
6. 不修改 DSH，不 monkey patch，只使用公开事件和注册点。

## 两层门禁

### 执行面：`caliper_check`

工具定义由 `src/tool.js` 构造，参数是自描述的 JSON Schema：

```text
answer          最终答复全文（必填）
verdict         结构化 Verdict 对象
verdict_path    工作区内 Verdict JSON
data_path       工作区内数据包；默认关闭，需 data.allowPath=true 或 data.mode=path
symbol + asof   data.mode=auto 时由插件构建数据包（默认信任边界）
registry        口径表，默认 cn_equity
provenance      默认开启 G6 数字溯源闸；传 false 关闭
allow_degraded  只能收紧配置已允许的降级，不能打开配置关闭的降级
```

执行流程：

```text
validateArgs
  → resolveWorkspace(agent)
  → 写临时 verdict / 选定 data（data_path 默认拒绝）
  → [data.mode=auto] caliper data build
  → caliper verify --provenance --out report.json
  → 读 report.status / report.failures
  → [answerBinding=render/render-once/section 且状态允许] caliper render --provenance -o answer.md
  → section：答复规范化后不含 canonical 块 → ANSWER_MISMATCH + A002，不签发收据
  → render：答复与产物规范化后不一致 → ANSWER_MISMATCH，不签发收据
  → render-once：不一致 → 签发绑定 canonical 的收据，返回 ANSWER_REWRITTEN
  → PASS 或允许的 DEGRADED 且绑定满足：签发收据（section 绑定答复全文，render/render-once 绑定 canonical）
  → REFUSED / 不允许的 DEGRADED：返回结构化失败值
```

`answerBinding=section` 是默认值：它复用 Caliper 自己的 `render_report` 作为“已校验事实块”的唯一定义，但最终答复不被整文替换——模型在块外正常回答用户问题，块必须逐字嵌入。缺块时工具返回 `A002` 与完整 `canonical_answer`，`post-execute` 把结果变成失败，模型嵌块后重调；含块时收据绑定**答复全文**，过检后改写任何部分都会哈希失配。`render` 保留整文一致的强绑定；`render-once` 保留一次成型的整文替换；`unbound` 只记录调用时的 `answer`，不与 `verdict` 绑定；`text` 是它的废弃别名，`normalizeConfig` 会归一化为 `unbound`。

工具返回值是 canonical JSON，`output.render` 负责转成模型可读文本。失败值不直接抛错，而是交给 `tools/post-execute` 统一处理，这样模型能看到失败项，而不是只看到一条异常。

### 审计面：`agent/turn-stopping`

`src/gate.js` 在回合即将关闭时运行，写 `event=turn-stopping` 记录。工具阶段另有一条 `event=tool-check`：每次 `caliper_check` 调用都记录状态、答案哈希、收据、失败规则 id、耗时、数据来源与是否复用收据，这样“模型试过什么、为什么没过”在审计里完整可查，而不用从会话文本里还原。

门禁判定流程：

```text
读取最后一条 assistant 文本（接口不可读则失败关闭） → 规范化 → SHA-256
  → 回合号优先取 ctx.agents.turnBoundaryOf(session).lastTurn，事件记录兜底
  → D001/D003/D004 交付物闸、P201–P203 口径闸、L301 答复域闸（不分市场，先于域路由；D002 仍在门禁路径内）
  → [trigger=financial] 结论触发路由：
      答复无个股方向结论（代码 + 方向词）且非回合内逃逸
        → 金融数字未披露 → L302 DISCLOSURE_REQUIRED，steer 要求直接回答并披露
        → 已披露或无金融数字 → 放行，写 DOMAIN_OPEN 审计（回合内降级记 downgrade-accepted）
      有方向结论，或本回合已进入门禁后删词改写且未披露 → 进入收据门禁（gatedTurns 记录）
  → 取本会话收据
  → 收据存在、哈希一致、回合一致、工作区一致、状态允许 → 放行
  → 否则 steer 返修
  → 同一答复连续未通过达 repeatLimit → 一次降级 steer；降级后仍原样重复 → 抛 CALIPER_GATE_REPEAT
  → 连续 maxAttempts 次仍无收据 → 抛 CaliperGateError
```

`agent/turn-stopping` 是 serial 事件：监听器可以 `agent.steer(...)`，DSH 会重新读取 inbox，再跑一步；没有新的 steering 才关闭回合。门禁不依赖监听器顺序，只依赖“有没有有效收据”这个数据事实。

## 收据与答案绑定

收据结构：

```text
id           随机 UUID
sessionId    会话 id
turn         签发时的回合
workspace    签发时的工作区绝对路径
answerHash   规范化答复的 SHA-256
status       PASS | DEGRADED
failures     失败项快照（最多 12 条）
createdAt    签发时间
expiresAt    createdAt + receiptTtlMs
```

键是 `sessionId:answerHash`。查找时重新计算当前答复的哈希，因此：

- 改写最终答复 → 哈希变化 → 收据不命中；
- 换会话 → sessionId 不匹配；
- 换回合 → 收据的 `turn` 与当前 `turn` 不一致；
- 换工作区 → 收据的 `workspace` 与当前工作区不一致；
- `turn/end` → 清理该会话的收据与重试计数，下一回合必须重新校验；
- TTL 到期 → 自动清理。

这条不变量是“答案绑定”的核心：校验的对象和交付的对象必须是同一段文本。`section` 模式把“同一段文本”定义为**含已校验事实块的答复全文**：块保证事实部分出自 Caliper，全文哈希保证过检后块外文字也不能再改；`render` 模式把整段文本定义为 render 产物；`unbound` 模式只保证调用工具时的 `answer` 和最终消息一致，不保证答复与 verdict 的语义覆盖关系。

查找收据时 `turn` 必须严格相等，`turn=null` 不再通配：工具在无法确定回合时不签发可用于任意回合的收据，宁可失败关闭。

## 重试状态机

```text
模型生成最终答复
  ├─ 不调用 caliper_check → 无收据 → turn-stopping steer
  ├─ 调用 caliper_check
  │    ├─ REFUSED / 不允许 DEGRADED → post-execute block → 工具 isError → 修 verdict 重试
  │    ├─ 允许的 PASS/DEGRADED，但绑定不满足（section 缺块 / render 不一致）
  │    │    → ANSWER_MISMATCH → post-execute block → 返回 canonical_answer → 嵌块或按全文重调
  │    └─ 允许的 PASS/DEGRADED，绑定满足 → 签发收据
  └─ turn-stopping
       ├─ 无方向结论 + 已披露（或无金融数字）→ 放行（DOMAIN_OPEN）
       ├─ 无方向结论 + 未披露金融数字 → steer（L302，只要求披露）
       ├─ 本回合、本工作区有效收据 → 放行
       ├─ 无收据 / 收据不属于本回合或本工作区 → steer(attempt++)
       ├─ 同一答复 repeat 达 repeatLimit → 降级 steer（每回合每答复一次）
       ├─ 降级后仍原样重复 → 抛 CALIPER_GATE_REPEAT
       └─ attempt 达到 maxAttempts → 抛错，回合失败
```

`observe` 模式下，所有分支只记录审计，不 block/steer/抛错。默认 `allowDegraded=false`：只放行 `PASS`，`DEGRADED` 也打回；需要降级交付时必须显式把配置 `allowDegraded` 设为 `true`。调用参数 `allow_degraded=false` 只能收紧，不能把配置关闭的降级打开。

## 启用与激活

三个维度独立：

- `mode`：`off` 完全不注册；`observe` 记录；`enforce` 阻断。
- `activation`：`project` 只看项目标记或 handoff；`always` 所有项目；`off` 不启用。
- `trigger`：`all` 所有答复；`financial` **结论触发**。收据门禁只由答复中的个股方向性结论触发（`hasStockDirection`：6 位 A 股代码 + 方向动作词，排除工程语境数字）。方向动作词分两层：`STRONG_CLAIM`（看多/看空/买卖/建仓/减仓/目标价/止损…书面动作）与 `WEAK_CLAIM`（低吸/追高/抄底/上车/能参与/买点/挂单/打板/接力…口语动作，CR-D01 补入）。口语词必须配豁免，否则「不要低吸」「不做打板接力」「低吸资金」全被误杀：紧邻否定前缀（不/别/勿/不给/不做/不要/不宜/不建议/不必/无需/切忌/禁止/避免）直接不计；句内否定（如「不做 000430 的打板接力」）也豁免，但否定词之后又出现许可词（可以/可/能/建议/不妨/值得）时不豁免；「低吸资金/低吸盘/买盘挂单」属盘口描述，不计。另：判定前用 `stripIndexCodes` 抹掉指数标识（`399xxx`、TDX `z`/`h` 前缀号、具名指数头号），否则纯指数复盘会因为 `000015`/`399006` 被当成个股而凭空索要收据；`000001` 刻意不抹（既是上证指数也是平安银行）。样本与评测见 `docs/RULE_CANDIDATES.md` 的 CR-D01 / CR-D02。问事实、问背景、问大盘、问外盘都不触发收据门禁；无方向的金融数字只要求披露。防逃逸按回合生效：`gatedTurns` 记录本回合已进入门禁，此后删掉方向词改写不能逃逸——要么拿收据，要么明确降级披露；`turn/end` 清理，下一个新问题重新路由。

无方向结论的金融数字走诚实性路径：含数字且无「未经独立复核」类披露 → `L302 DISCLOSURE_REQUIRED`，steer 指向「直接回答 + 披露 + 出处」，不索要 verdict；已披露或无数字 → 放行并写 `DOMAIN_OPEN` 审计。个股方向结论无论出现在什么问题下（包括大盘/外盘回答里夹带）都进入收据门禁。v5 的问题域路由与会话粘性已删除：会话粘性曾让问过一次股票后整个会话的所有答复都被扣押，是「门禁侵入原始问题」的直接来源；`classifyQuestionDomain` 等域分类函数保留为工具函数，不再参与门禁路由。代码默认仍是 `all`，`cordis.patch.yml` 的 `financial` 面向已启用门禁的项目。

默认 `mode=enforce` + `activation=project`，所以全局安装不会影响没有 `.caliper/enabled` 的项目；门禁项目显式建标记即可。激活是**会话内粘性**的：某个会话第一次看到标记或 handoff 后，后续回合即使标记被删除也继续按门禁处理，直到 agent dispose；这是为了防止模型在回合中删掉标记来关掉门禁。

## 配置 schema 与提示词

`src/config.js` 导出 DSH 原生 `Config` schema（`@deepseek-ai/schemastery`）：

- DSH 在启动时校验配置，非法枚举、负数超时、空 handoff 列表、非法工具名都会在加载阶段被拒绝；
- `answerBinding` 接受 `section` / `render` / `render-once` / `unbound`，默认 `section`；`text` 作为废弃别名仍可解析，运行时归一化为 `unbound`；
- `backend` 默认 `tool`；`handoff` / `auto` 是显式选择的 v1 兼容路径；
- `--dump-config-schema` 能看到字段、枚举和默认值，不再是 `unknownConfig`；
- 运行时 `normalizeConfig` 不再维护第二套类型校验：先对默认配置做深合并，再把结果交给同一个 `Config` schema，最后只做字符串 trim、数组拷贝、命令归一化、别名归一化和冻结；
- schema 与运行时共用同一份 `DEFAULT_CONFIG`，避免默认值和校验规则漂移；
- 启用状态下做组件兼容性检查：`backend=tool` 且 `components.answerGate=true` 时，`components.toolGate` 必须为 `true`，否则回合门禁永远拿不到收据，直接启动失败；`mode=off` / `activation=off` 不做该检查；
- 回复读取失败关闭：`deriveMessages` / `snapshotEvents` 都不可读时，门禁不能把空答复当成“没有答复”放行；
- 回合号优先读 `ctx.agents.turnBoundaryOf(session).lastTurn`，`session/event` 的 `turn/start` 只做兜底，避免热加载或监听注册晚于首轮时收据绑定到 `null` 回合；
- 工具总超时是 `timeoutMs * 3 + 1000`，覆盖 `data build`、`verify`、`render` 三段子命令，避免网络构建慢时被工具级超时先杀。

`src/prompt.js` 生成一段系统提示词，经 `ctx.systemPrompt.section()` 挂在 `TOOL_REPORT` 段：

- 告诉模型哪些场景必须调用工具、收据绑定到答复全文、改写答复后必须重新校验；
- 按 `answerBinding` 生成绑定指引：`section` 讲「原样包含 canonical 块、块外正常回答」，`render`/`render-once` 讲整文一致或整文替换；
- 告知结论触发与回答优先：门禁只约束个股方向结论，先完整回答用户的问题再嵌块；无方向的金融数字直接回答并披露出处，不要编造 verdict；
- 按 `data.mode` / `data.allowPath` 生成可用的数据入口：默认只讲 `symbol+asof`，`path` 模式改讲 `data_path`；
- 只是前置告知，不参与放行判断；关掉 `components.prompt` 后硬门禁完全不变；
- 工具名跟随 `tool.name`，自定义工具名时提示词不会指错。

## 后端兼容

`backend`：

- `tool`：只走 `caliper_check` + 收据；默认值；
- `handoff`：只走 v1 `stop_hook.py`，重试计数由 Python 侧维护；
- `auto`：先看收据；只有 `components.toolGate=false` 且存在 handoff 文件时才调用 Stop-hook；工具门禁可用时不回退。

`auto` 的 handoff 回退是 v1 兼容路径，不受 `answerBinding=render` 约束，强度低于工具模式；只要 `components.toolGate` 开着，模型创建 handoff 文件也不会把回合切到弱路径。生产项目优先 `backend=tool`，需要 v1 兼容时再显式使用 `handoff`。若 `components.toolGate=false` 且没有可用 handoff，门禁直接抛 `CALIPER_GATE_NO_VERIFIER`，不进入无意义的 steer 空转。

`handoff.js` 调用：

```text
python <hookScript>
stdin: {cwd, session_id, turn, stop_hook_active, last_assistant_message}
stdout: {caliperStatus, hookSpecificOutput: {permissionDecision, permissionDecisionReason}}
```

`permissionDecision=allow` 放行；`deny` 时把 `permissionDecisionReason` 作为返修原因；`caliperStatus=STUCK` 直接抛错。这样 v1 的 `.caliper/handoff.json`、`answer_path`、`stop_state.json` 不用迁移就能继续工作。

## DSH 贴合点

| 需求 | 使用的 DSH 能力 |
| --- | --- |
| 注册工具 | `ctx.tools.register(ToolDefinition)`，注册即绑定当前 fiber |
| 工具结果打回 | `tools/post-execute` waterfall，`{kind:'block', feedback, info}` |
| 回合级打回 | `agent/turn-stopping` serial，`agent.steer(UserMessage)` |
| 跟踪回合 | `ctx.agents.turnBoundaryOf(session).lastTurn` 优先；`session/event` 的 `turn/start` / `turn/end` 兜底与清理 |
| 清理 | `agent/disposed` + `ctx.effect` |
| 工作目录 | `ctx.workingDirectory.ensure(agent, signal)` |
| 配置 | 导出原生 `Config` schema + `cordis.patch.yml` |
| 前置告知 | `ctx.systemPrompt.section()` |

设计原则对应：

- **组合而非补丁**：全部通过插件注册和事件挂载，没有改内核。
- **可逆副作用**：工具注册由 registry 绑定 fiber；插件自有的收据、计数器和清理逻辑由 `ctx.effect` 释放。
- **schema 自描述**：`caliper_check` 的参数、输出、描述都在定义里；系统提示只做前置告知，不作为放行依据。
- **scope-aware**：监听器通过 `this: Scoped<Agent>` 只处理对应 agent；子 agent 默认跳过。
- **数据决定**：`turn-stopping` 只看收据事实，不靠监听器顺序。
- **失败关闭**：没有收据、校验器错误、超时都视为未通过，不默认放行。
- **启动即校验**：配置由 DSH 原生 `Config` schema 在加载阶段校验，错误配置不会进入运行期。

## 威胁模型与边界

门禁保证的是：

1. 回合不会以没有有效收据的最终答复结束；`enforce` 模式到达重试上限后宁可抛错。
2. 最终消息与收据绑定的答复规范化后一致；收据绑定会话、回合和工作区。
3. 工具参数、数据入口和配置在插件侧先校验，非法输入不会进入 Caliper。

门禁不保证的是：

1. 被驳回的尝试对用户不可见。`agent/turn-stopping` 在 assistant 文本已经写入 session 之后才派发，`agent.steer(...)` 只是让回合再跑一步，抛错也只是让回合失败。DSH 没有 pre-display 钩子，投递前拦截只存在于 `tools/post-execute`。
2. `PASS` 只证明断言里的数字可由数据复算，不证明方向、摘要、时效判断正确。render 头部的口径行与「模型陈述（未经校验）」分区负责把这个边界告诉读者；`section` 块外的模型文字同样未经语义校验。
3. `render` 绑定只保证“用户看到的文本就是 Caliper render 的产物”，不保证产物里的每一句话都经过语义校验。render v3 把 summary 置顶并标注为模型陈述，「已校验事实」同 `claim.statement`、`invalidation`、`methodology`、`data_gaps` 分成两区，后者明确标注「模型陈述（未经校验）」；数字仍只在 `--provenance` 下被溯源，语义真值仍需模型或人工判断。
4. 无方向结论的金融数字只被要求披露与出处（L302），数字本身不被复算；披露路径是诚实性约束，不是正确性背书。
5. `answerBinding=unbound` 不构成答复绑定，收据只证明模型用该字符串调用过工具。

## 不变量

1. 没有本回合、本工作区有效收据，`enforce` 模式不关闭回合。
2. 收据的 `answerHash` 必须等于当前最终答复的规范化哈希。
3. `REFUSED` 永不签发收据；`DEGRADED` 只有在配置 `allowDegraded=true` 且调用参数没有收紧时才签发。
4. 收据只在内存中，TTL 到期、`turn/end` 或 agent dispose 后失效。
5. `mode=off` 不注册工具、不挂监听器、不写审计。
6. 子 agent 默认不过门禁，避免父任务门禁误伤子任务。
7. 达到 `maxAttempts` 后抛错，不无限 steer。
8. 同一最终答复连续未通过达到 `repeatLimit` 时先发一次降级 steer（只保留可复算事实与披露）；降级后仍原样重复才以 `CALIPER_GATE_REPEAT` 终止。每回合每份答复只给一次降级机会，降级记录随 `turn/end` 清理。
9. 除 `@deepseek-ai/schemastery` 外，插件不 import DSH 运行时包；Node 测试可以在没有 DSH 的环境运行。
10. `Config` schema 是 DSH 原生 schema，非法配置在插件加载阶段被拒绝。
11. 工具注册只调用一次 `ctx.tools.register`，不额外包装 `ctx.effect`，避免重复释放。
12. `answerBinding=render` 时，没有与 `caliper render` 产物规范化后一致的 `answer`，工具不签发收据；`answerBinding=section` 时，答复规范化后不含 canonical 块（`A002`）同样不签发，含块时收据绑定答复全文而非仅块。
13. 项目激活在会话内粘性；删除 `.caliper/enabled` 不会撤销同会话已生效的门禁。
14. `data.mode=auto` 且 `data.allowPath=false` 时，工具不接受模型提供的 `data_path`；数据只能由插件按 `symbol + asof` 构建。
15. `backend=tool` 且 `components.answerGate=true` 时，`components.toolGate` 必须为 `true`；否则插件拒绝启动，不进入必然死锁的门禁状态。
16. 重试计数按 `sessionId` 和 `turn` 两级 Map 精确清理，不用拼接字符串前缀，避免 `abc` 清理误删 `abc:def` 的计数。
17. `backend=auto` 只在 `components.toolGate=false` 时回退 handoff；工具门禁可用时，handoff 文件不能把回合切到不受 render 约束的弱路径。
18. `components.toolGate=false` 且没有可用 handoff 时抛 `CALIPER_GATE_NO_VERIFIER`，不进入无效的 steer 循环。
19. `deriveMessages` / `snapshotEvents` 都不可读时按 `ANSWER_UNREADABLE` 失败关闭，不把空答复当成“没有答复”放行。
20. 回合号优先取 DSH 会话投影；投影不可用时回退 `session/event` 记录，两者都没有时收据 `turn=null`，0/负数同样视为未绑定，不能通配任何回合。
21. `backend` 默认 `tool`；`handoff` / `auto` 必须显式选择，不能靠创建 handoff 文件改变默认路径。
22. `answerBinding=text` 在运行时归一化为 `unbound`，schema 仍接受该别名一个版本。
23. 工具总超时覆盖 `data build`、`verify`、`render` 三段子命令，不把网络构建慢误报成工具超时。
24. `trigger=financial` 的收据门禁只由答复中的个股方向性结论触发；防逃逸按回合生效（`gatedTurns`），同一回合进入门禁后删词改写且未披露仍被打回，`turn/end` 后新问题重新路由，不会话粘死。判定本身仍是启发式。
25. `caliper render` 缺 `--provenance` 时只在探测到参数不支持后去掉该参数重试；旧版 render 只允许继续处理 PASS，verify `DEGRADED` 时失败关闭，不再把 DEGRADED 交付成 PASS 标题。
26. 同一回合内相同答复已持有可交付收据时直接复用，不重复调用 `verify`/`render`；复用前必须校验回合与工作区。
27. 工具阶段每次调用都写 `tool-check` 审计；审计写入失败不影响校验结论。
28. 工具失败按 `session + turn` 计数并在 block 文案里显示真实次数，超过 `maxAttempts` 时明确提示再提交相同内容无效。
29. `symbol+asof` 的 `asof` 不得晚于今天；`data.maxAsOfAgeDays` 默认 10 天，超限拒绝，`0` 只关闭年龄上限、不关闭未来日期拒绝。
30. `trigger=financial` 的收据门禁只对个股方向性结论生效；无方向的金融数字走披露路径（L302），不进入没有数据源的返修循环。
31. 相对 handoff 名称和相对审计路径经 `realpath` 必须位于工作区内；绝对路径由宿主配置显式负责。
32. 无方向结论的答复含金融数字且无披露时以 `L302 DISCLOSURE_REQUIRED` 打回，steer 只要求直接回答并披露，不索要 verdict；已披露或无金融数字时放行并写 `DOMAIN_OPEN` 审计。L302 只管聊天答复，交付物仍由 D001–D004 负责。
33. 个股方向结论无论出现在什么问题下都进入收据门禁；回合内降级披露（无方向词 + 明确披露）是合法出口，记 `DOMAIN_OPEN / downgrade-accepted`；`trigger=all` 完全绕过结论路由。
34. `answerBinding=section` 不整文替换模型答复；缺块返回 `A002` 与 canonical 块，含块时收据绑定答复全文。answer 含占位符 `{{caliper_block}}` 时工具自动嵌块、收据绑定成品答复并返回 `ANSWER_COMPOSED`（一次过）；不带占位符仍走自行嵌块流程。
35. render 的 PASS/DEGRADED 头部固定携带口径披露行「口径：A 股个股日线，截至基准日；盘中与实时变化不在本校验范围」，该行不依赖当前日期，保持产物确定性。
36. render v3 保持「已校验事实」与「模型陈述（未经校验）」分区：模型 statement 里的数字与标题注入不得进入事实区；summary 置顶但明确标注为模型陈述；DEGRADED 不渲染 summary 与方向。
37. 披露措辞接受自然表达：「未经独立复核 / 未核实 / 未经校验 / 未经 caliper 复算」等均可；普通免责声明（仅供参考、不构成投资建议）不算披露。
38. `hasStockDirection` 只判定校验附注块外的文本（`stripVerifiedBlocks` 去掉 `# 校验附注（…）`/`# 金融结论：已拒绝（REFUSED）` 到 `由 caliper render v3 生成…` 的整段）；块内方向标签是已校验结论的元信息，不触发收据门禁，块外另有方向结论仍须收据。
39. `R101` 问题相关性：`caliper_check` 传个股 symbol 但最后一条用户消息是大盘/盘中/境外泛问、既无该代码也无个股方向问法时，工具层直接拒绝，不为泛问自选标的签结论。
40. `L303` 复盘类答复（只报数字不给方向）含未复算金融数字且无披露时打回要求披露，不要求调工具；与 L302 同属诚实性约束。
41. section 占位符一次过：`ANSWER_COMPOSED` 的收据绑定工具嵌块后的成品答复，`canonical_answer` 即成品全文；模型原样发出后 turn-stopping 用全文哈希命中收据。块由工具渲染生成，模型无法塞入旧块或伪造块。
42. 回合时间预算只取消返修、不取消校验：越 `turnBudgetMinutes` 后所有硬约束（答复可读性、L301、P201、D001–D004、L302/L303、收据门禁）照常执行；需要返修时不再 steer，改为抛 `CALIPER_GATE_BUDGET` 失败关闭。已合规答复照常放行，`TURN_BUDGET` 只是审计标记。
43. 预算对象可注入时钟（`createTurnBudget(config, { now })`），并提供 `clearAll()` 供插件 teardown 清空全部会话。
44. 装配钩子保留原段对象的其余字段，只覆盖 `text` 与 `interpolate`；`next(assembly)` 返回非对象时回退本次 `assembly`；工作区解析按「第四参数 ctx → `this` → 注册 ctx」顺序取。

## 组件边界

- `config.js` 只做纯配置：`Config` schema 是唯一类型来源，`normalizeConfig` 负责深合并、归一化和组件兼容性检查，不碰文件系统。
- `answer.js` 只做文本和哈希，不读会话事件以外的状态。
- `turn.js` 只解析回合号：优先 DSH 会话投影，事件记录兜底。
- `workspace.js` 只做工作区路径比较，供工具与回合门禁共用。
- `binding.js` 只做 render 产物与答复的规范化比较和失败项构造，不决定是否阻断。
- `tool.js` 负责工具契约和 `verify`/`render` 调用，不负责回合策略。
- `gate.js` 负责回合策略，不直接调用 Python（handoff 通过注入的 `runHandoff`）。
- `index.js` 只组装依赖和生命周期，不含业务判断。
- `feedback.js` 只负责文案，不决定是否阻断。
- `prompt.js` 只生成前置告知文本，不参与放行判断。
- `audit.js` 只追加 JSONL，失败静默，不影响门禁。

## 非目标

- 不做自然语言语义校验；Caliper 的四道闸和 G6 才是校验器。
- 不做跨进程/跨机收据共享；当前收据是进程内内存。
- 不做 UI 卡片、不做发布文件、不做 HMAC 密钥分发。
- 不替代 `caliper publish` / `verify-receipt`；插件只拦“交付前”的答复。
- 不保证 `trigger=financial` 的分类准确率；它只是给 `activation=always` 场景的降噪开关。

## 已知限制

- DSH 版本升级后，`agent/turn-stopping`、`tools/post-execute`、`ToolDefinition` 的签名可能变化；升级后需要跑一次手工会话验证。
- `answerBinding=render` / `section` 会额外调用一次 `caliper render`，延迟约等于再跑一次 verify；对延迟敏感的项目可以切到 `unbound`。
- `answerBinding=unbound` 不校验答复与 verdict 的语义覆盖关系；它只记录调用时的 answer，不构成答复绑定。
- `render v3` 已把模型文本移入「模型陈述（未经校验）」区，`render` 绑定不再把 `statement` 当作已校验事实；但语义真值仍未校验，只有 `--provenance` 覆盖 `statement` 里的数字。
- 旧版 caliper 的 `render` 不支持 `--provenance`。插件在收到“unrecognized arguments”后退回不带该参数的 render 并记住能力位；旧版 render 只允许继续处理 PASS，verify 判 `DEGRADED` 时会失败关闭，避免把 DEGRADED 交付成 PASS 标题。
- `caliper data build` 依赖外部行情源，可能慢或失败；对稳定性要求高的项目应预构建数据包并用 `data.mode=path`。默认 `data.allowPath=false` 时不接受模型自带的 `data_path`，因为模型可以伪造一份与自己的 verdict 完全自洽的数据包，使 verify 变成自证。
- `tool.allowOutsideWorkspace=false` 会拒绝 `/tmp` 等路径；这是有意的路径约束，需要时显式放开。
- 当前没有带真实模型凭据的 DSH 端到端自动化；已验证插件在真实 DSH `0.2.2-rc.5` headless profile 中加载、配置树可见、`--dump-config-schema` 指向原生 schema。`agent/turn-stopping`、`agent.steer`、`tools/post-execute` 的行为由 Node 单测覆盖，升级 DSH 后仍需跑一次手工会话。
