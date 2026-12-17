# Caliper

> 文档索引：[docs/INDEX.md](docs/INDEX.md)

> 卡尺量公差，卡钳踩刹车。

给 LLM 金融分析的结论加一道可执行的门禁。

AI 生成的股市分析，问题通常不在于"说不像人话"，而在于：数字是编的、口径是错的、算式算出来是反的、推理的跨越没有依据。Caliper 把结论编译成可求值的布尔断言，用确定性代码跑这些断言，跑不过就拦下并定向修正。

**名字**：caliper 是卡尺，也是刹车卡钳。前一个义项对应"量"，后一个对应"拦"—— 这个工具只做这两件事。

> 状态：M0 / M1 / M4（合成集）已完成，并已在真实模型上端到端跑通（生成 → 校验 → PASS）。
> P1 门禁漏放已修（无视图 / 来源标签伪造独立性 / 未注册字段），P2 修复了“不可更差”和审计记录，
> 并补了 WorkBuddy Stop hook 与 DSH 门禁插件两个硬门禁入口。
> DSH v2 进一步拆成 `caliper_check` 工具级阻断 + `agent/turn-stopping` 答案收据两层；v2.1 补上原生 `Config` schema、工作区绑定和系统提示前置告知；v3 默认要求最终答复逐字等于 `caliper render` 产物，并默认拒绝模型自带的 `data_path`，把“无关 verdict 过检后自由发挥”和“自造数据包自证”都堵住；v3.1 把运行时配置校验收敛到同一份 `Config` schema，启动时检查组件兼容性，让 `backend=auto` 在工具门禁可用时不再回退 handoff，并让返修指令按 `data.mode` 给出真正可用的数据入口；v4 在答复不可读时失败关闭，回合号改读 DSH 会话投影，工具总超时覆盖三段子命令，G6 默认开启，`backend` 默认改为 `tool`，`answerBinding=text` 更名为 `unbound` 并保留别名。`caliper render` 同步升到 v2：把「已校验事实」与「模型陈述（未经校验）」分区，并支持 `--provenance`。
> P2.1 增加 `caliper render` + `answer_path`，把最终答复绑定到已验证的结论。
> 实战踩到的坑见 [`docs/provider-notes.md`](docs/provider-notes.md)，
> 设计真源是 [`DESIGN.md`](DESIGN.md)。

---

## v0.15.0 — 数据收据链：开闸前先验数据，缺复权因子拒开 pct

门禁的全部复算都建立在数据包之上；数据本身若被伪造/替换/剥离，后面每道闸都在给假数据背书。

- **数据收据 `data-receipt/v1`**：生产者对 bundle 本体签名（来源/时点/`bars_sha256`/`adjust`/`adj_factor_available`），HMAC-SHA256。与 tdx-data-kit 的 `tdx_data/receipt.py` 逐字节同规范，两仓库用同一组黄金向量钉死。
- **G9 数据收据闸（默认闸之首）**：无收据 → WARN D800（来源未证明，如实标注）；有收据 → 验 HMAC/版本/本体指纹/标的，任一失败 fatal REFUSED；有收据无密钥 → D801 失败关闭。
- **F113（BLOCK）**：**已验证收据**证实 `adjust=none` 且无复权因子时，跨日 pct 断言拒开（F112 的"确知"版；无收据时仍只是 F112 WARN）。收据声明已复权则以签名声明为准。
- **收据链**：`publish` 把数据收据指纹签入发布收据（v5）；发布后剥离/替换数据收据（如删掉"证实未复权"的收据以绕过 F113）会被 `verify-receipt` 以 R701 发现。
- `caliper data build` 配密钥（`CALIPER_DATA_KEY`/`CALIPER_HMAC_KEY`）时自动签发收据，如实声明 tdx 离线包 `adjust=none`、无复权因子。

```bash
tdx-data receipt sign --bundle bundle.json                 # tdx 侧签发（TDX_HMAC_KEY）
caliper verify --verdict v.json --data bundle.json         # G9 先验数据收据再开闸
caliper publish --verdict v.json --data bundle.json --out pub --key k
caliper verify-receipt --dir pub --key k                   # 数据收据剥离/替换 → R701
```

---

## v0.14.0 — 红队自进化：探测边界、沉淀逃逸、闭环回归

eval 的 23 个变异回答"已知规则该触发时会不会触发"；红队再往前问两步：

- **`redteam fuzz`（确定性）**：从基线生成两类探针——
  - *边界探针*：数值推到容差边缘（F101 逐位相等）、引文删一个字符（C008）等，期望规则已知；
  - *逃逸探针*：词表外同义断言（"不妨增持/料偏强/逢低吸纳"），语义是操作建议但 N301 词表扫不到——
    逃逸本身就是**覆盖缺口的发现**，不是失败。
- **语料沉淀**：逃逸与边界漏检样本写入 JSONL 语料库。一旦为某类逃逸补了规则并标注期望规则，
  `eval --corpus` 就把它转成回归变异，从此守住它。**探测 → 沉淀 → 补规则 → 回归**闭环。
- **`redteam llm`（可选，非确定性）**：让模型主动构造能过闸的隐蔽错误，只作发现手段，
  不作放行依据；确定性回归永远以 fuzz 语料为准。

```bash
caliper redteam fuzz --baseline b.json --data d.json --corpus book.jsonl
caliper eval --baseline b.json --data d.json --corpus book.jsonl   # 追加语料回归
caliper redteam llm  --baseline b.json --data d.json --target-rule F101 --rounds 3
```

详见 [`DESIGN.md`](DESIGN.md) 与 [`DETERMINISM.md`](DETERMINISM.md)。

---

## v0.13.0 — 判决台账：把"置信度"变成可追责的数字

门禁只回答"结论与数据是否自洽"，不回答"这个判断后来对不对"。台账补上后半段：

- **`Verdict.invalidation_expr`（可选）**：可执行失效条件（结构化 `Assertion`）。
  与 `invalidation` 文本并存——文本给人读，表达式给机器结算。
- **`ledger record`**：把一份 PASS 的 verdict 落账（方向/置信度/周期/失效式）。
  同契约核心幂等去重；horizon 不可解析或失效式引用未注册字段 → 拒绝落账。
- **`ledger resolve`**：到期后用新数据包确定性结算——方向对错按到期收盘价复算，
  失效式触发优先记 `invalidated`；未到期/缺数据保持 `open`，绝不猜结果。
- **`ledger calibrate`**：按置信度分箱与 rule_id 统计命中率 / Brier，回答
  "模型说 0.7 把握时实际是不是七成对"。`no_call` 不参与方向校准，单列计数。

```bash
caliper ledger record   --verdict v.json --data bundle.json --ledger book.jsonl
caliper ledger resolve  --data settlement_bundle.json --ledger book.jsonl   # tdx 每日更新链供数
caliper ledger calibrate --ledger book.jsonl            # 或 --json
```

结算与校准全是纯代码复算，不调模型；详见 [`DESIGN.md`](DESIGN.md) 与 [`DETERMINISM.md`](DETERMINISM.md)。

---

## v0.12.0 — 表示法革命：指针化证据 + 叙事编译器

两条结构性升级，把"事后抓编造"前移成"契约上无法编造"，把"模型自由发挥"收敛成"程序编译"：

1. **指针化证据（pointer 模式，schema 1.2，新默认）**
   - 模型只给坐标：numeric 给 `field+asof`、text 给 `doc_id+span`，`value`/`quote` 一律 `null`。
   - 验证器 G0 按坐标从数据包**物化**事实；手写 value/quote 会被契约直接拒绝。
   - 物化副本仍交全部闸门独立复算（防御纵深）；报告/收据保留原始指针形态，渲染用物化副本。
   - 指不到数据 → F101X/C002/C003 BLOCK。`draft` 默认生成指针模式，`--literal-evidence` 回退旧 1.1。
   - 发布往返不变：`verdict.json` 保持 null，`verify-receipt` 契约复验照常通过。

2. **叙事编译器（render v4）**
   - 「结论」区由程序从已验证契约编译（方向/置信度/周期 + 方向 claim 数），不照搬模型 summary。
   - 模型自由文本进「模型判断（未校验·隔离展示）」区，逐分句编译：绑定到 claim 的断言句保留并标注依据编号，无依据断言句剔除，平叙保留。

3. **配套加固**
   - L202 独立性再按**经验相关性**合并：类别不同但代表序列 |ρ|≥0.9（≥20 点）视为同一来源，只合并不拆分。
   - F112（WARN）：数据包声明未复权（`meta.adjust="none"`）却做 pct 跨日比较 → 警示除权失真。

```bash
caliper draft --data /tmp/bundle.json --asof 2026-12-03 --horizon 5个交易日   # 默认指针模式
caliper verify --verdict /tmp/verdict.json --data /tmp/bundle.json            # G0 物化 + 全闸复算
caliper render --verdict /tmp/verdict.json --data /tmp/bundle.json            # v4 编译结论 + 隔离区
```

详见 [`DESIGN.md`](DESIGN.md) 与 [`DETERMINISM.md`](DETERMINISM.md)。

---

## 真实数据 + 发布收据（合并自 financial-gate，2026-12-04）

```bash
caliper data build --symbol 603738 --asof 2026-12-03 -o /tmp/bundle.json
caliper verify --verdict /tmp/verdict.json --data /tmp/bundle.json --provenance
caliper keygen --path /tmp/k
caliper publish --verdict /tmp/verdict.json --data /tmp/bundle.json --out /tmp/pub --key /tmp/k
caliper verify-receipt --dir /tmp/pub --key /tmp/k
```

- `data build`：TDX 日线 + 东财财报/估值，point-in-time 填充，输出 caliper bundle。
- `--provenance`：G6 数字溯源，statement 里的每个数字都要有 evidence/断言支撑。
- `publish`：PASS 才写文件 + HMAC 收据；`REFUSED` 不发布，`DEGRADED` 需显式允许。`publish` 不接受 shadow 报告；收据签的是 `report.verdict`（DEGRADED 已归零），并记录门禁失败项；`summary`/`invalidation`/`data_gaps`/`chat_note` 作为未校验叙事单列，另有 `verified_verdict_sha256` 只覆盖已验证核心。收据同时记录 `symbol`、`gates_run`、`original_claims` 与 `claim_map`：只跑了部分闸的 PASS 不能签收据，换掉 `meta.symbol` 会同时打破 `data_sha256` 与 R706。收据版本为 v5（新增 `data_receipt_sha256` 绑定数据收据），旧收据会被 `verify-receipt` 以 R704 拒绝，需要重新发布。

schema 1.1 起 `verdict.symbol` 必填：旧 1.0 的 verdict 会在 pydantic 解析阶段被拒（缺字段），
不会再"默认当成某只票"通过。数据包的 `meta.symbol` 与 `verdict.symbol` 必须指向同一标的，
否则 G1 以 S007 fatal 拒绝整份结论。
- 迁移说明：[docs/merge-financial-gate.md](docs/merge-financial-gate.md)；DSH 设计：[docs/dsh-plugin.md](docs/dsh-plugin.md)。

## 真实链路

```bash
export DEEPSEEK_API_KEY=...
export DEEPSEEK_BASE_URL=http://127.0.0.1:3425
export CALIPER_MODEL_GENERATE=workbuddy-ai/hy4flash-free

python examples/live_check.py
```

```
生成中…
尝试 1 次
tokens: prompt=2007 completion=9923 (reasoning=8960)

模型结论：direction=bullish confidence=0.58 horizon=5个交易日 claims=2
  [0] 收盘价 10.6 元站上 20 日均线 10.2 元
  [1] 近 3 期主力资金合计额高于最近 1 期净流入，支持多日合计净流入判断

PASS · horizon=5 交易日 · 无问题
```

同一条链路也拦下过真实问题——模型给出 `bullish` 但只有一条依据，被 `L202` 判为"孤证大结论"，降级为 `no_call`。

**三个必须知道的实测结论**（详见 `docs/provider-notes.md`）：

1. **`response_format=json_schema` 是软约束**，不是约束解码。模型仍会自创字段、把 `assertion.lhs` 写成字符串。结构可靠性只能靠 prompt 样例 + 本地校验 + 重试。
2. **思考模式会吃掉九成 token**，`max_tokens` 给小了直接返回 502 空正文。生成端至少给 32768。
3. **数据包必须带 `dates`**。视图若不按 asof 切片，会把所有正确引用误判为编造——这比不做门禁更糟。

---

## 修复：拦下之后怎么办

只拦不修没有实用价值。`repair()` 把失败项回灌，**只重写被标记的 claim**：

```bash
python examples/live_repair.py
```

```
【修复前】DEGRADED · 1 条 claim
  BLOCK L202  支撑方向的依据只有一条（同一类别同一天算一条）

修复中…
  第 1 轮：重写 claim— 命中 ['L202'] → PASS

【修复后】PASS · 2 条 claim
  [0] 主力资金近三期合计净流入为正
  [1] 2026-11-30 主力资金净流入为正    ← 新增了不同日期的依据
```

它选择**新增一条不同日期的证据**，而不是改 `source` 标签、或把同一类别的另一个字段再写一遍来伪造独立性——这正是 prompt 里明令禁止的做法。

**越权修改检测**是这块最重要的保护：未被标记的 claim 会做核心指纹比对
（`assertion` / `evidence` / `supports` / `rule_id`）。模型若"顺手优化"了它们，
本次修复整体作废。否则未校验的内容会被当成已通过，等于绕开门禁。

**“不可更差”也不再只看失败数量**：修好一条 `F101`、同时引入一条新的 `L202`，失败数不变但结论
性质更差。现在要求候选不能出现上一轮没有的 BLOCK 失败项，也不能从 `DEGRADED` 退到 `REFUSED`。

三类失败对应三种处置：

| 失败类型 | 处置 |
|---|---|
| claim 级（F101 / F105 / F102 …） | 定向重写那一条 |
| 整体级（L202 依据不足） | 锁死已有 claim，只允许**新增**独立依据，或降为 `no_call` |
| 致命（S002 horizon 无法解析） | 不修，直接重新生成 |

---

## G5 语义闸：唯一需要模型的一道

确定性闸能判"证据是否真实、断言是否成立"，拦不住**"净流入 2 亿却下看空结论"**——后者每个数字都对、每个算式都成立。

```bash
CALIPER_SEMANTIC=1 python examples/live_check.py
```

它把开放式评判窄化成三分类：

```
BLOCK L201 claim[0]  依据显示主力资金净流入200000000元，数值方向偏多，反驳看空结论；
                     不采用陈述中的"资金面转弱"措辞
WARN  L201 claim[1]  依据仅为收盘价10.6，未提供20日均线数值，无法判断方向
WARN  L203 全局       存在一条尚未回应的反证：收盘价已站上20日均线，且主力资金为净流入…
```

三个设计要点：

1. **窄化问题。** 不问"这个结论合理吗"（模型几乎总答合理），问"这条证据支持 / 反驳 / 无关"。
2. **不被修辞干扰。** prompt 明确要求按证据的数值方向判断。实测模型会主动声明"不采用陈述中的措辞"——这条不写，它会跟着 claim 自己的错误措辞走。
3. **失败必须显式。** 判定调用失败时记一条警告，不能静默返回空列表。否则报告显示"无方向冲突"，而实际根本没判过——比漏检更误导。

**G5** 不放进默认链：它依赖外部调用，会让纯本地校验变慢且可能失败。需要时用 `verify(..., extra_gates=[SemanticGate(client)])` 注入。

---

## 接进 agent 流程

先装（或加 `PYTHONPATH=src`），之后：

```bash
# 一条命令：产出结构化结论 + 立即校验
caliper draft --data d.json --asof 2026-12-02 -o v.json --verify

# 生成最终答复：只渲染已验证的 Report，并写出 answer 文件
caliper render --verdict v.json --data d.json --provenance -o .caliper/final_answer.md

# 退出码就是判定结果
# 0=PASS   1=DEGRADED（只给事实不给方向）   2=REFUSED   3=错误
```

`draft` 不是可选项。实测让模型自己手写这份 JSON，它会自创 `conclusion`、`excluded_fields`
这类字段，把 `assertion.lhs` 写成字符串。把生成逻辑收进命令，agent 只需要准备数据包。

`render` 也不是装饰。hook 校验的是 handoff 里的 `Verdict`，不是模型最后那段自然语言。
门禁项目默认要求 handoff 写 `answer_path`：Stop hook 会要求 answer 文件等于本次 `render` 产物，
并且最终消息与该文件逐字一致（忽略换行和行尾空白），否则返回 `ANSWER_MISSING` / `ANSWER_MISMATCH`
并让 agent 重修。这样“门禁过的结论”和“用户看到的结论”才是同一份，手写 answer 文件也绕不过去。
迁移期可设置 `CALIPER_ALLOW_UNBOUND_ANSWER=1` 临时关闭绑定，但不建议长期使用。

`render` 从 v2 起把答复拆成两区：标题、方向、置信度与「已校验事实」只来自结构化 `Verdict`
和实际求值结果，逐条列出断言表达式、左值、单位与证据；`statement`、`invalidation`、
`methodology`、`data_gaps` 一律放进「模型陈述（未经校验）」，不再混进事实区。这样
`answerBinding=render` 绑定的是“哪些话被标成已校验”，而不是把模型原文冒充成校验结论。
`render --provenance` 与 `verify --provenance` 使用同一道 G6 数字溯源闸。

配套 Skill 在 [`integrations/workbuddy-skill/`](integrations/workbuddy-skill/SKILL.md)，
它是一份操作手册，适合让 agent 知道该怎么生成结论、怎么读失败项。但 **Skill 不是门禁**：
模型可以不调用 `caliper verify`，也可以调用后直接结束回合。

真正的硬门禁有三个入口：

| 平台 | 扩展点 | 行为 |
|---|---|---|
| WorkBuddy | `Stop` hook | 回合结束时重跑 `verify`；`REFUSED`/缺 handoff → `permissionDecision: "deny"`，agent 被唤醒重修 |
| DeepSeek Harness（v3 执行面） | `caliper_check` + `tools/post-execute` | 交付前跑 `verify`；默认再跑 `render`，答复不一致 → `ANSWER_MISMATCH`；失败 → 工具结果变 `isError`，失败项回灌，模型在同一回合内重试 |
| DeepSeek Harness（v3 审计面） | `agent/turn-stopping` | 检查最终答复的收据（session + workspace + answer SHA-256 + turn + TTL）；无有效收据 → `agent.steer(...)`，达到上限让回合失败 |
| 两个平台 | `answer_path` / 答案哈希绑定 | v1 默认要求 `answer_path`；DSH 默认要求最终消息逐字等于 `caliper render` 产物，`answerBinding=unbound` 可退回只记录调用文本 |

- WorkBuddy：[`integrations/workbuddy-stop-hook/README.md`](integrations/workbuddy-stop-hook/README.md)
- DSH：[`integrations/dsh-caliper-gate/README.md`](integrations/dsh-caliper-gate/README.md)

两者共用 `caliper_handoff.json`、`.caliper/enabled` 和 `.caliper/stop_state.json`；DSH v3 另有
`.caliper/dsh-audit.jsonl`。没有 `.caliper/enabled` 的项目会被放行，避免全局 hook 误伤普通项目。

**为什么用 CLI 而不是 MCP**：三个命令加一个退出码，agent 已经够用。MCP 要额外装 SDK、
写 server、在 `mcp.json` 里配置、再让用户手动点信任——对「按需调用」不划算。
如果将来要高频自动调用（每轮对话都过一遍），硬门禁用平台的回合 hook，比 MCP 更合适。

---

## 现在能跑什么

```bash
PYTHONPATH=src python examples/demo_verify.py
```

```
DEGRADED · horizon=5 交易日
  BLOCK F105 claim[0] assertion
        断言不成立：按原始数据算出的结果是 1，不满足 ge 3
  BLOCK F101 claim[1] evidence[net_inflow_main].value
        net_inflow_main 在 2026-12-02 的真实值为 2e+08，不是你写的 1.2e+08
  BLOCK F102 claim[2] assertion
        字段 revenue 频率为 quarter（约 60 个交易日一期），无法支撑跨度 5 个交易日的判断

shadow 模式（只记录不拦截）：status=PASS，仍记录 3 条失败
  规则命中：['F101', 'F102', 'F105']
```

三条 claim 被三个不同层次分别拦下：断言为假、数值编造、口径错配。
第四条站得住的 claim 被保留，方向归零 —— 这就是 `DEGRADED` 的含义：给事实，不给方向。

---

## 它做什么

| 闸门 | 拦什么 | 判定方式 | 规则数 |
|---|---|---|---|
| G1 结构 | 字段缺失、枚举越界、置信度超范围 | pydantic 严格校验 | 3 |
| G2 事实 | 编造数字、单位/复权/累计口径错配、断言为假、恒真断言 | 从原始数据重算 | 12 |
| G3 引用 | 引用了不存在的公告、编造方法论名 | 字符区间精确定位 | 4 |
| G4 逻辑 | 孤证大结论、证据过期、失效条件不可观测 | 代码规则 | 3 |
| G5 语义 | 证据与结论方向相反、存在未回应的反证 | 模型三分类（需显式注入） | 2 |
| G6 数字溯源 | statement/summary/invalidation 里的数字没有 evidence/断言支撑 | 数字覆盖比对（`--provenance`） | 1 |
| G7 叙事闸 | summary/invalidation 带断言语气（尤其操作建议/方向预测）却拿不到 claim 依据 | 词表 + 分句级数字覆盖 | 1 |
| G8 标的锚定 | summary 在评价门禁自己（caliper/G7/verdict…）、替自己豁免门禁，或纯空话不锚定任何标的/字段/数值 | 自指词 + 个股技术词 + 豁免句式 | 3 |

合计 **30 条运行时规则**，逐条列在下面的[规则总表](#规则总表)里。
另有 2 条契约层检查（`claims` / `evidence` 非空）由 pydantic 保证，不产生失败记录。

`G5` 不默认启用——它需要模型调用。不启用时，方向一致性**完全没有被检查**，
这一点在解读 `PASS` 时必须记住。

出口三种：`PASS` / `DEGRADED`（只给事实不给方向）/ `REFUSED`（数据不足，拒答）。

## 它不做什么

**这几条比上面那张表更重要。**

1. **不判断方法论本身对不对。** 注册的规则如果是错的，门禁会一致地、严格地放行错误结论。它校验"是否遵守规则"，不校验"规则是否有效"。
2. **不判断预测是否成真。** 那是回测/实盘跟踪的事。
3. **不解决因果充分性。** 能判"证据是否同向"，判不了"证据是否足以推出结论"。
4. **不防"正确但无用"。** 数据全对、逻辑自洽、结论平庸 —— 门禁全过。这是设计目标。
5. **不能替代人工复核。** `PASS` 只意味着"没有可检出的硬错误"。

---

## 设计要点

- **生成与校验上下文隔离。** 校验是独立调用，只喂证据和结论，不喂模型的推理过程 —— 模型看到自己的 reasoning 就会替自己辩护。
- **能被代码判的，不交给模型。** 模型只保留"语义方向一致性"这一件代码判不了的事。
- **允许不给结论。** schema 里有 `no_call`。逼着必须选方向，就等于逼它编。
- **结论必须带失效条件。** 写不出"什么情况下我算错"，就不是判断。

完整设计见 [`DESIGN.md`](DESIGN.md)，落地顺序见 [`ROADMAP.md`](ROADMAP.md)。

---

## 接口

```python
from caliper import Verdict, Claim, Assertion, Expr, Evidence, json_schema_strict, audit
from caliper.registry import Registry
from caliper.pipeline import verify, Status

registry = Registry.load_builtin("cn_equity")   # 50 个 A 股字段、6 套方法论
schema = json_schema_strict(Verdict)            # 直接喂 DeepSeek text.format.json_schema

report = verify(verdict, registry=registry, view=view, docs=docs)
report.status     # PASS | DEGRADED | REFUSED
report.verdict    # DEGRADED 时 direction 已被置为 no_call
report.failures   # [GateFailure(rule_id, claim_idx, field, hint, severity)]

audit.append("audit_logs/2026-12-03.jsonl", audit.build_record(report))
```

`build_record` 不只有状态：还写 `claims`、`patches`、完整 `verdict` 和 `failures`，
否则事后只能看到一个 `PASS` 标签，无法还原当时到底交了什么。

`verify(..., shadow=True)` 会把所有 BLOCK 降级为 WARN：仍跑完全部闸、不拦截，但完整记录。
**上线前先跑这个模式一周**，看清误杀分布再逐条开 block。

```bash
caliper verify --verdict examples/sample_verdict.json --data examples/sample_data.json
# PASS，退出码 0；DEGRADED=1；REFUSED=2

caliper verify --verdict v.json --data d.json --shadow --audit audit_logs/shadow.jsonl

caliper render --verdict v.json --data d.json --provenance -o .caliper/final_answer.md

caliper smoke   # 验证 DeepSeek 是否接受本项目的 schema（需要 API key）
```

退出码可以直接接 CI：非 0 就说明结论没通过门禁。

## 门禁自己的体检

一条写松了的规则等于没有规则，而且它不会报错。`caliper eval` 用**变异法**验证每条规则是否真的会触发：

```bash
$ caliper eval --baseline tests/fixtures/golden/baseline.json \
               --data tests/fixtures/golden/data.json

基线结论：PASS

  fabricate_value      F101  命中  数字改成数据源里没有的值
  unit_shift           F101  命中  数值放大一万倍（万元当亿元）
  missing_field        F101X 命中  引用已注册但无数据的字段
  invert_assertion     F105  命中  断言方向反转
  freq_mismatch        F102  命中  用季频字段支撑 5 日判断
  tautology            F111  命中  断言写成自己和自己比（恒真）
  unrelated_evidence   F109  命中  依据换成与断言无关的字段
  unknown_rule         C004  命中  引用编造的方法论 id
  unknown_methodology  C005  命中  methodology 列表里塞编造项
  methodology_unused   C006  命中  声明方法论但没有 claim 引用
  missing_summary      S006  命中  给了方向却没写 summary
  mislabeled_methodology C007 命中  claim 挂到用不到这些字段的方法论上
  fabricated_quote     C003  命中  引用公告里不存在的话
  single_source        L202  命中  所有方向依据压成同一字段/同一天
  stale_evidence       L204  命中  用近一年前的数据支撑当下判断
  schema_version       S001  命中  schema_version 不匹配

检测率 100%（16/16）
```

答案是我们自己施加的变换，所以不需要人工标注、不需要调用模型，秒级跑完，可进 CI 回归。

**它测的是门禁的检测能力，不是模型的犯错分布** —— 后者需要真实模型输出，见下。

---

## 规则总表

**26 条运行时规则，全部有单测**；其中 15 条另有变异样本。

| 规则 | 含义 | 闸 | 级别 | 变异 |
|---|---|---|---|---|
| S001 | schema_version 不匹配（契约错误） | G1 | BLOCK（致命） | ✓ |
| S002 | horizon 无法解析 | G1 | BLOCK（致命） | — |
| S005 | 高置信度但 claim 太少 | G1 | WARN | — |
| S006 | 给了方向却没写 summary | G1 | WARN | ✓ |
| F101 | 数值与数据源不符 | G2 | BLOCK | ✓ |
| F101X | 引用的字段在数据源里没有数据 | G2 | BLOCK | ✓ |
| F102 | 字段频率撑不起判断周期 | G2 | BLOCK | ✓ |
| F103 | 单位与字段标准单位不一致 | G2 | BLOCK | — |
| F104 | 累计口径字段做跨期聚合（pct/sum/mean/share/streak）或混口径 ratio | G2 | BLOCK | — |
| F105 | 断言按数据算出来不成立 | G2 | BLOCK | ✓ |
| F106 | 断言无法计算（窗口不足等） | G2 | BLOCK | — |
| F107 | 字段未在 Registry 注册 | G2 | BLOCK | — |
| F108 | 取值符号非法（如收盘价为负） | G2 | BLOCK | — |
| F109 | 依据与断言引用的字段完全无关 | G2 | WARN | ✓ |
| F110 | evidence.asof 不是交易日 / 超出日历覆盖范围（分开归因） | G2 | WARN | — |
| F111 | 恒真断言（自己和自己比） | G2 | BLOCK | ✓ |
| C002 | 引用的文档不在输入中 | G3 | BLOCK | — |
| C003 | 引用片段在文档里找不到 | G3 | BLOCK | ✓ |
| C008 | quote 与原文不逐字相等（高相似改写，如删否定词） | G3 | BLOCK | ✓ |
| C004 | rule_id 未注册 | G3 | BLOCK | ✓ |
| C005 | methodology 含未注册项 | G3 | BLOCK | ✓ |
| C006 | 声明了方法论但没有 claim 引用 | G3 | WARN | ✓ |
| C007 | claim 挂的方法论没声明它用到的字段 | G3 | WARN | ✓ |
| L201 | 证据与结论方向相反 / 无关 | G5 | BLOCK / WARN | — |
| L202 | 方向结论的独立证据不足 2 条（按来源类别计数，同字段不同日期不算独立） | G4 | BLOCK | ✓ |
| L203 | 存在未在 invalidation 中回应的反证 | G5 | WARN | — |
| L204 | 证据距基准日超过字段回溯上限 | G4 | WARN | ✓ |
| L205 | 失效条件里没有可观测变量 | G4 | WARN | — |
| L206 | no_call 只有一条 claim，等于什么都没交代 | G4 | WARN | ✓ |
| P101 | statement/summary/invalidation 里的数字没有 evidence/断言支撑 | G6 | WARN | — |
| N301 | 带断言语气（尤其操作建议/方向预测）的分句拿不到 claim 依据（含 chat_note） | G7 | WARN | — |
| N302 | summary 是空话，不锚定任何标的/字段/数值 | G8 | WARN | ✓ |
| N303 | summary 在评价门禁自己（caliper/G7/verdict…） | G8 | WARN | ✓ |
| N304 | summary 替自己声明「不归门禁管 / 另见报告」 | G8 | WARN | ✓ |
| N305 | chat_note 里的数字没有 evidence/断言支撑（降级产物剔除 chat_note） | G7 | BLOCK | ✓ |

另有两条**契约层**检查，由 pydantic 在构造时保证，不产生失败记录：
`claims` 非空、`evidence` 非空。它们不占用运行时规则名额。

**覆盖率的诚实口径**：变异集 23 个样本覆盖 21 条规则（F101/L202 各有两个样本）。
其余靠单测保证，没有变异样本——它们要么是 WARN 级、要么是配置类问题
（如 F103/F107 依赖字段元数据），构造变异的意义不大。

**确定性与非确定性**：哪些检查可复算、哪些依赖模型/词表启发式、哪些只做提示
不做放行依据，见 [DETERMINISM.md](DETERMINISM.md)。

所以「检测率 100%」应读作：**20 个变异样本全部命中**，而不是「30 条规则全部被验证过」。
前者是回归保护，后者需要真实轨迹。

---

## 真实评测

```bash
python examples/eval_live.py --runs 6           # 正常数据
python examples/eval_live.py --runs 4 --trap    # 陷阱：删掉 pe_ttm 但字段清单仍保留
```

```
正常数据 6 次：PASS=6，0 条规则命中
陷阱数据 4 次：PASS=4，模型均未引用被删的 pe_ttm
```

换模型跑同一套 prompt（`--model`）：

| 模型 | 正常 | 陷阱 | 陷阱 + 强制分析被删字段 |
|---|---|---|---|
| hy4flash-free | 6 PASS | 4 PASS | 2 PASS |
| glm-5.3-flash | 2 PASS | 2 PASS | 1 PASS / 1 DEGRADED |
| deepseek-v4.1-flash | 2 PASS | 2 PASS | — |

唯一一次拦截是真错：GLM 把 `unit` 写成 `CNY_zero_baseline`（把语义塞进量纲字段），
修 prompt 后不再犯。详见 [`docs/provider-notes.md`](docs/provider-notes.md) §13。

**结论：这一轮没有误杀。** 模型在「只能使用 `<data>` 中给出的字段」的约束下不会编造。

**局限要说清**：任务单一（5 字段 / 5 天 / 单一 horizon）、每模型样本 2–6 次、单网关。
这个结果证明**不误杀**、证明「prompt 没严重过拟合某一个模型」，
不证明**不漏检**——召回由变异法保证（16/16）。

两个数字必须分开看：

| | 变异法（合成集） | eval_live（真实集） |
|---|---|---|
| 测什么 | 规则该触发时会不会触发 | 真模型下会不会误杀 |
| 现在的结果 | 检测率 100%（16/16） | 误杀 0/10 |
| 估不了什么 | 精确率 | 更大样本下的稳定性 |

规划中（M3）：`C003` span 回写已完成；剩下 `L201` 批次化、更大规模的真实集。

---

## 字段口径表

`src/caliper/data/cn_equity.yaml` 是 F2（口径错配）的唯一防线。每个字段必须回答四个问题：

| 元数据 | 取值 | 为什么必须声明 |
|---|---|---|
| `freq` | daily / quarter / … | 季频财务不能支撑"明日"走势判断 |
| `accumulation` | point / cumulative / period | A 股财报全是"年初至今累计"，直接当单季用是最常见的隐性错误 |
| `adjust` | none / qfq / hfq | 跨除权日比较不复权价会失真 |
| `unit` + `scale` | CNY / percent / … | 万元当亿元是最高频的数值错误 |

改用你自己的字段名不必改代码：在 yaml 里改 `key` 与 `aliases`，或把 `scale` 改成你数据源的实际量纲。

---

## 开发

```bash
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -e ".[dev]"
cp .env.example .env                                # 填 DEEPSEEK_API_KEY
pytest
```

## License

待定。
