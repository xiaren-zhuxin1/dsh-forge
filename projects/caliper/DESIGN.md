# Caliper — 设计方案

> 给 LLM 金融分析的结论加一道可执行的门禁。
>
> 状态：设计稿 v0.1 · 2026-12-03
> 本文所有 DeepSeek API 事实标注了来源与可信度；未实测的标 `[待实测]`。

---

## 0. 一句话

把 AI 的自然语言结论**编译成可求值的布尔断言**，用确定性代码跑这些断言，跑不过就拦下并定向修正。

门禁不判断"说得对不对"，它只判断"这句话所依赖的事实是否真实存在、所依赖的算式是否成立、方向是否被证据支持"。

## 0.1 答复版式 v5：两区契约（结论先行，校验附注在后）

section 绑定模式的最终答复固定两区：

1. **正文区（模型写）**：先给用户问题的结论，再展开论述；未经校验的推断以
   「以下未经校验」开头。正文永不被校验块打断。
2. **校验区（caliper 程序生成）**：`render_report_section()` 产出的紧凑附注块，
   由插件统一追加在答复末尾（`---` 分隔），不得插进正文中间。

块内版式（约 10 行）：

* 一行编译结论头（方向/标的/置信度/周期），不再重复「标的/方向/置信度」两遍；
* 已校验事实三列表格：断言（模型短语）· 复算结果（✓ 物化数值比较，表达式语法
  不进正文）· 数据出处（field@asof）；CNY 大额折「亿/万」（展示层约定，确定性）；
* 交易计划一行（标「模型提案」），失效条件一行（标「模型原文」）；
* 警告/未通过项/数据缺口仅在有内容时出现。

**视觉分层**：整块包 blockquote——渲染器灰阶显示，天然次于正文结论。刻意不用
HTML/style 着色：聊天端渲染器未确认放行内联样式，严格渲染器会剥掉标签，最坏
情况把标签原文吐进答复，污染逐字绑定与审计哈希；blockquote 是纯文本，可移植、
可哈希、可审计。

**full（render-once）渲染保持 v4 不变**：那里块=全文，模型判断隔离区仍然必要；
section 模式下正文区本身就是模型判断，块内不复述 summary/chat_note/方法论。

**收据号**：预占式签发——插件在 render 之前 mint 出收据 id，经 `--receipt` 写进
附注块数据行（`receipt xxxxxxxx`），签发收据时复用同一 id。答复里看到的收据号
与收据台账、`dsh-audit.jsonl` 审计一致，可直接对账。

---

## 1. 问题：什么叫"不可信的结论"

先给四类失败模式分别定义，因为它们需要完全不同的检测手段。混在一起谈是这类项目失败的主因。

### F1 事实虚构（Fabrication）

结论引用的数字、事件、公告，输入里根本没有。

> "公司三季度净利 12.7 亿，同比增长 43%" —— 输入里没有这两个数。

**检测手段：纯代码。** 取值比对 + 原文定位。100% 可判。

### F2 口径错配（Mismatch）

数字本身真实存在，但被用在错误的口径上。这类错误**最隐蔽，也最常被忽略**——因为它能通过任何"数字对不对"的检查。

> 把三季报的**累计**营收当**单季**营收做同比；
> 用**不复权**价算涨跌幅，跨了一次除权；
> 把"万元"当"亿元"放进同一个算式；
> 用**季度**财务数据去支撑**明日**走势判断。

**检测手段：注册表元数据 + 算式求值。** 需要预先声明每个字段的频率、复权方式、累计口径、单位，然后检查参与同一算式的字段口径是否自洽。

大多数门禁方案只做了 F1，漏掉 F2。而实盘里 F2 造成的误判不比 F1 少。

### F3 断言为假（False Assertion）

数字都对、口径也对，但它算出来的结论和事实相反。

> "主力资金连续三日净流入"，实际三日合计为负。

**检测手段：把断言写成表达式，重算。** 这是纯代码能判的，但前提是——**结论必须带一个可求值的表达式**。自然语言的"持续流入"没法算。

### F4 推理不成立（Unsupported Inference）

每一步都真、算式也对，但从证据到结论的跨越不成立。

> "北向资金净流入 30 亿，因此明日上涨概率大" —— 两个陈述都真，但前者不是后者的充分依据。

**检测手段：只能做窄判定，做不了充分判定。** 见 §5.4。这类必须明确接受"检不全"。

**设计边界**：Caliper 主攻 F1/F2/F3（确定性可判），F4 只做"方向一致性"和"反证存在性"两道窄检查。不承诺解决因果充分性。

---

## 2. 设计原则

**P1 生成与校验必须上下文隔离。**
同一个上下文里问"你刚才的结论有依据吗"，模型答"有"的概率极高——这是自我肯定偏差，不是能力问题。校验必须是独立调用，且**只喂证据和结论，不喂它的推理过程**。模型看到自己的 `reasoning` 就会开始为自己辩护。

**P2 能被代码判的，绝不交给模型判。**
数字复算、原文匹配、证据计数、时效检查——全部确定性实现。模型的判断只留给"语义方向"这一件代码判不了的事。每多交给模型一项，门禁本身就多一份不确定性。

**P3 允许"不给结论"。**
schema 里必须有 `no_call`。如果门禁逼着模型必须给出方向，它一定会编一个——这是幻觉的直接来源。宁可输出"证据不足，不给方向"。

**P4 失败要能定位到字段，而不是"重写一遍"。**
整篇重生成会引入新幻觉，且你无法知道改了什么。修复必须携带 `(规则ID, claim下标, 字段名, 期望值, 实际值)`。

**P5 门禁自身要被评测。**
一条写松了的规则等于没有规则，而它不会报错。必须有拦截精确率/召回率的回归集。没有评测的门禁，三个月后就会退化成装饰。

---

## 3. 架构

```
Bundle（输入数据包） + Verdict（模型结论）
        │
        ▼
   ┌─ Gate 1 结构 ─── schema 可解析、必填齐备、枚举合法
   ├─ Gate 2 事实 ─── 2a 取值 · 2b 口径 · 2c 断言求值
   ├─ Gate 3 引用 ─── span 定位校验、注册表存在性
   ├─ Gate 4 逻辑 ─── 4a 方向一致性 · 4b 独立证据数 · 4c 反证 · 4d 时效
        │
        ├── 全过 → PASS
        ├── 可修 → REPAIR(≤2) → 回到 Gate 1
        ├── 修不动 → DEGRADE（降级：只给事实，不给方向）
        └── 核心崩塌 → REFUSE（拒答）
```

门禁是**线性串联**，不是图。每道闸产出 `GateResult(rule_id, passed, failures[])`，任一 `severity=block` 的失败即中断后续闸——因为后面的闸依赖前面的结论成立。

**不需要 LangGraph。** 一个 for 循环加一个状态枚举就够了。引入编排框架只会让调试变难。

---

## 4. 数据契约

契约是整个系统的基础。形状不对，校验无从谈起。

### 4.1 为什么用 `required + null` 而不是可选字段

DeepSeek 的约束解码有硬限制：走 `strict` 时**所有 `properties` 必须全部列进 `required`**，且 `additionalProperties: false`；不支持 `minLength`/`maxLength`/`minItems`/`maxItems`。

这个限制反过来是好事：

- 模型**不能省略字段**，只能填 `null`。省略是静默的，`null` 是显式的。
- 强制它对每个字段表态。缺数据就必须写进 `data_gaps`，不能装没看见。

所以 schema 的设计约定是：**字段全 required，缺失语义用 `null` 表达。**

### 4.2 Claim 与 Assertion

核心改动：**每条 claim 必须携带一个可求值的布尔断言 `assertion`，`statement` 只作人类可读的展示。**

```python
class Expr(BaseModel):
    fn: Literal["sum", "mean", "last", "pct", "ratio", "share", "count"]
    field: str                      # 必须在 Registry 中注册
    window: int | None = None       # 期数
    denominator: str | None = None  # ratio 用
    asof: date | None = None        # 缺省取 bundle 的交易日

class Assertion(BaseModel):
    op: Literal["gt", "ge", "lt", "le", "eq", "neq", "between"]
    lhs: Expr
    rhs: Expr | float
    unit: str                       # 声明单位，与 Registry 比对

class Evidence(BaseModel):
    kind: Literal["numeric", "text"]
    # numeric
    source: str | None              # 数据源键
    field: str | None
    asof: date | None
    value: float | None
    # text
    doc_id: str | None
    span: tuple[int, int] | None    # 字符区间 [start, end)
    quote: str | None               # 必须 === docs[doc_id].text[start:end]

class Claim(BaseModel):
    statement: str                  # 给人看
    assertion: Assertion            # 给机器算 —— 这是关键
    evidence: list[Evidence]        # 不许为空
    supports: Literal["direction", "confidence", "context"]
    rule_id: str | None             # 触发的哪条方法论规则
```

**为什么 `assertion` 比 `derivation` 字符串好**：
自然语言的"主力资金持续流入"无法判定；字符串表达式 `sum(net_inflow_main,3) > 0` 能算但需要 eval；而结构化 `Assertion(op=gt, lhs=Expr(sum, net_inflow_main, 3), rhs=0)` 能算、能被静态检查、不需要 eval、能精确报错到 `lhs.window`。**任何引入 `eval` 的方案都是安全隐患，不要用。**

### 4.3 Verdict

```python
class Verdict(BaseModel):
    schema_version: str             # "1.1"（字面）/ "1.2"（指针），协议会演进
    evidence_mode: Literal["literal", "pointer"]  # 由 schema_version 推导，二者必须自洽
    asof: date                      # 结论基准日
    direction: Literal["bullish", "bearish", "neutral", "no_call"]
    confidence: float               # 0–1
    horizon: str                    # "5个交易日"，必填，不许空
    claims: list[Claim]             # ≥1
    invalidation: str               # 失效条件，不许空、不许"视情况而定"
    data_gaps: list[str]            # 缺什么数据，显式声明
    methodology: list[str]          # 用了哪几套方法，须在 Registry 注册
```

两个字段是灵魂：

- **`invalidation`**：写不出"什么情况下我这个判断算错"，就不是判断，是情绪。空字符串或纯套话（"若市场变化"）直接拦截。
- **`data_gaps`**：给模型一个诚实的出口。有这个出口，它就不需要靠编造来填补空白。

#### 4.3.1 指针化证据（v0.12.0，schema 1.2，新默认）

字面模式（1.1）让模型手写 `evidence.value` / `evidence.quote`，闸门事后抓编造——
这是"先污染后治理"。指针模式（1.2）把表示法反过来：

- numeric evidence 只给 `field + asof`，`value` 必须 `null`；
- text evidence 只给 `doc_id + span`，`quote` 必须 `null`；
- 验证器 G0（`pointers.materialize_pointers`）按坐标从数据包**物化**事实，
  生成可复算副本交全部闸门照常独立核对（防御纵深）。

"编造一个数字"这个动作在契约层不存在：pydantic 校验强制 `(schema_version=="1.2")
==(evidence_mode=="pointer")`，pointer 模式手写 value/quote 直接拒绝。物化失败不是
异常而是闸门失败（F101X/C002/C003 BLOCK）。报告与收据保留**原始指针形态**（null），
渲染与断言快照用物化副本——发布的 `verdict.json` 永远可通过契约复验。

生成端 `draft` 默认指针模式（`build_system(evidence_mode="pointer")` 给坐标样例），
`--literal-evidence` 回退 1.1。修复端按当前 verdict 的 mode 选样例，避免模式漂移。

### 4.4 字段 → 闸门映射（实现时的 checklist）

| 字段 | 主检闸 | 规则 ID |
|---|---|---|
| `schema_version` | G1 | `S001` |
| `direction` / `confidence` / `horizon` | G1 | `S002` 枚举与范围 |
| `claims` 非空 | G1 | `S003` |
| `evidence` 非空 | G1 + G3 | `S004` / `C001` |
| `evidence.value` | G2a | `F101` |
| `evidence.asof` | G2b | `F102` 频率对齐 |
| `assertion.unit` | G2b | `F103` 单位一致 |
| 字段复权/累计口径 | G2b | `F104` |
| `assertion` 求值 | G2c | `F105` |
| `evidence.doc_id` 存在 | G3 | `C002` |
| `evidence.span` 命中 | G3 | `C003` |
| `rule_id` 存在 | G3 | `C004` |
| `methodology` 存在 | G3 | `C005` |
| `supports=direction` 的方向一致性 | G4a | `L201` |
| 独立证据数 | G4b | `L202` |
| 反证存在性 | G4c | `L203` |
| `evidence.asof` 时效窗口 | G4d | `L204` |
| `invalidation` 可操作 | G4e | `L205` |

一张表就是验收标准。每条规则一个单元测试。

---

## 5. 四道闸的判定算法

### 5.1 G1 结构

pydantic v2 `model_validate`，`strict=True`。失败直接重问（不消耗修复配额，因为这是格式问题不是内容问题）。

额外三条业务规则：

- `confidence` 与证据数不匹配：`confidence > 0.7` 且 `len(claims) < 2` → 警告（不拦截，记日志）
- `horizon` 与 `evidence.asof` 跨度矛盾：用 30 日数据判断"明日"，标注（见 L204）
- `direction != "no_call"` 时必须至少有一条 `supports=direction` 的 claim

### 5.2 G2 事实（三层，这是投入产出比最高的一道）

**2a 取值校验 `F101`**

```python
actual = registry.fetch(source, field, asof)   # 从原始表取
if not math.isclose(claim_value, actual, rel_tol=1e-6):
    fail(F101, expected=actual, actual=claim_value)
```

不允许 LLM 参与，不允许"大致相等"。取不到值 → `F101_MISSING`，同样拦截（模型引用了不存在的数据点）。

**2b 口径校验 `F102–F104`** —— 这是本方案区别于通用 guardrails 的地方。

Registry 为每个字段声明元数据：

```python
FieldSpec(
    key="revenue",
    freq="quarter",          # 日 / 周 / 月 / 季 / 年
    accumulation="cumulative",  # 累计 or 单期
    adjust="none",           # 复权方式（行情类）
    unit="CNY",
    scale=1e8,               # 表中存的是"亿元"
    sign_convention="positive",  # 净流入的正负号约定
)
```

三道检查：

- `F102` 频率对齐：参与同一 `assertion` 的所有字段，频率必须兼容。用 `freq=daily` 的字段去解释 `horizon="5日"` 可以；用 `freq=quarter` 的字段支撑 `horizon="明日"` 拦截。
- `F103` 单位一致：`assertion.unit` 必须等于 lhs 字段的 `unit × scale`，且 rhs 同单位。**"万元 vs 亿元"是实测最高频的数值错误**，这一条能抓住。
- `F104` 口径一致（v0.11.0 扩展为聚合白名单）：`accumulation=cumulative` 的字段只允许 `last` 与同口径 `ratio`；`pct/sum/mean/share/streak(window>1)` 一律拦截（跨期聚合把重叠区间重复计入）；`ratio` 两侧口径不一致也拦截。跨除权日比较未复权价仍是已知边界（需复权因子数据源，见 DETERMINISM.md）。

**2c 断言求值 `F105`**

```python
lhs = evaluate(claim.assertion.lhs, bundle)   # 自写递归下降，白名单函数
truth = compare(lhs, claim.assertion.rhs, claim.assertion.op)
if truth is False:
    fail(F105, expression=render(claim.assertion), actual=lhs)
```

`evaluate` 只认 §4.2 里的 7 个函数，字段名不在 Registry 直接抛错。**没有 Python `eval`，没有属性访问。**

注意：`F105` 判的是"这条断言本身是否为真"，不是"它是否支持结论"。后者归 G4。

### 5.3 G3 引用

**核心技巧：让模型做"定位"，不做"复述"。**

让模型复述一段原文，它必然改写字句；改写之后模糊匹配就不可靠了。改成让它给**字符区间**：

```json
{"doc_id": "ann_20261202", "span": [1204, 1268], "quote": "公司拟以自有资金回购不超过2亿元"}
```

校验退化成一行：

```python
actual = docs[doc_id].text[start:end]
if actual != quote:  → F103 失败
```

零歧义，可人工复核，成本为零。

**自愈回退（v0.11.0 收紧为逐字相等）**：模型数错位置是常事，但"内容相似"不等于
"内容相同"——0.95 的相似度足以把"不存在重大风险"改成"存在重大风险"。因此：

- quote 在文档中**逐字存在**、只是坐标错 → 把 span 回写到精确匹配处（确定性自愈）
- quote 不逐字存在 → 一律拦截：相似度 ≥ 0.92 记 `C008`（改写了原文），否则 `C003`（找不到）。
  相似度只用于归因与提示最接近的位置，**不放行、不回写**

回写很重要——下次重试时模型拿到的是修正后的坐标，不会反复错同一个位置；
但回写只允许指向精确匹配，否则等于把改写后的话印成"已校验事实"。

另外 `C004`：`rule_id` 和 `methodology` 必须在 Registry 的方法论表中存在。模型编一个不存在的方法名（"动量衰减模型v2"）能被直接抓出来。

### 5.4 G4 逻辑（必须承认它检不全）

**4a 方向一致性 `L201`**

不能问"这个结论合理吗"。把它拆成可判的小问题，且**批量一次问完**：

```
系统：你是严格的证据审查员。只判断证据是否在方向上支持结论，不考虑其他因素。
      证据与结论无关时答 irrelevant。不要推测，不要补充。

用户：
结论方向：看多（horizon: 5个交易日）
证据 1：主力资金近 3 日合计净流入 4.2 亿元
证据 2：股价位于 20 日均线上方
证据 3：公司公告拟回购不超过 2 亿元
```

输出严格三分类 `supported / contradicted / irrelevant`。参数：`reasoning.effort = "none"`，`temperature = 0`。

**为什么这个设计能work**：三分类 NLI 是窄任务，模型准确率高；开放式的"评价这段推理"是宽任务，模型会倾向于附和。把宽问题窄化，是这一层唯一可靠的做法。

**上下文隔离（P1 落地）**：这次调用**不包含** `statement` 全文、不包含 `reasoning_content`、不包含任何模型的自我解释。只给证据原文和方向标签。

**4b 独立证据数 `L202`** —— 纯代码

```python
independent = {registry.independence_group(e.field) for e in direction_claims_evidence}
if len(independent) < 2:  → block
```

独立性按**来源类别**计数，不按日期（v0.11.0）：同一字段不同日期是同一条自相关
序列的两个采样，不是两条独立证据。"三个指标都指向上涨"常常是同一个数据源换三个字段算出来的，独立性是假的；`Evidence.source` 是模型自由文本，不能作为独立性依据。这一条不需要模型，成本为零，能筛掉大量"孤证大结论"。

**经验相关性合并（v0.12.0）**：类别标签声称独立还不够——两个不同类别的代表序列若
高度相关，信息上仍是同一条。L202 对每个类别取一个代表字段，用纯 Python Pearson
相关（回看 60 日、≥20 点）两两计算，|ρ|≥0.9 的类别用 union-find 合并到同一根，再数
独立来源。**只合并不拆分**：标签说同类的绝不因低相关而拆开；数据不足或无视图时退化
为纯类别计数。阈值 0.9 刻意保守，只并几乎重合的序列，避免误并弱相关的真独立证据。

**4c 反证 `L203`** —— 独立调用，只给证据

```
仅依据以下证据，给出反驳"看多"这个判断的最强一条理由。
如果证据不支持任何反驳，输出 null。
```

若返回非空且其依据能在 bundle 中定位 → 结论不稳健 → 要求模型在 `invalidation` 中回应它，否则降置信度至 ≤0.5。

这一条的价值不在"判对错"，在于**强制模型面对反方**。实测能显著降低过度自信。

**4d 时效 `L204`** —— 纯代码

```python
lookback = registry.rule(rule_id).max_lookback
if asof - e.asof > lookback:  → 标注"证据过期"，降置信度
```

用三个月前的数据判断明日走势，在代码层面就该被标记。

**4e 失效条件 `L205`**

`invalidation` 非空 + 必含至少一个**可观测变量名**（在 Registry 中注册的字段名）+ 一个数值或方向词。纯字符串规则能做到 80%，剩下的 20% 用极轻量判定。这一栏空着就拦，因为"没有失效条件的判断"无法被事后追责，也就无法改进。

---

### 5.5 口径元数据：字段表怎么填

F2 的检测完全依赖 `src/caliper/data/cn_equity.yaml`。这张表填得对不对，直接决定门禁能不能拦住口径错误——填错了，门禁会拿着错误的元数据"严格地"放行。

每个字段必须回答四个问题：

| 元数据 | 取值 | 不声明会怎样 |
|---|---|---|
| `freq` | tick / daily / weekly / monthly / quarter / year | 季频财务去支撑"明日"判断，F102 拦不住 |
| `accumulation` | point / cumulative / period | 累计额当单季用，F104 报不出来 |
| `adjust` | none / qfq / hfq | 跨除权日比较不复权价，涨跌幅失真 |
| `unit` + `scale` | CNY / share / percent / times / ratio / rank / point / code / text | 万元当亿元进同一算式，F103 失效 |

`scale` 的语义是「表中数值 × scale = 标准单位下的数值」。三个例子：

- 成交额以**亿元**存储 → `scale: 1e8`
- 成交量以**手**存储 → `scale: 100`（1 手 = 100 股）
- 涨跌幅以 `3.5` 表示 3.5% → `scale: 0.01`（标准单位是小数 `0.035`）

**三个真实坑，都是我在建表时踩到才写进来的：**

**坑 1 · 除权日的前收盘。**
涨跌幅必须用 `pre_close`，不能用"上一交易日的 close"。交易所的 `pre_close` 已按除权除息调整，两者在除权日相差一个除权幅度。用错会把 10% 的除权算成 10% 的下跌。所以 `pre_close` 在表里是独立字段，`notes` 里写明了这一点。

**坑 2 · 财报是年内累计，不是单季。**
一季报 = 1–3 月，中报 = 1–6 月，三季报 = 1–9 月，年报 = 1–12 月。把三季报营收当"单季营收"做同比，会得到严重高估的增长率。还原单季必须相减：`Q3单季 = 三季报累计 − 中报累计`。这就是为什么 `revenue` / `net_profit` / `operating_cash_flow` / `eps` / `roe` 全部标 `cumulative`——只有标了，`F104` 才能在模型用 `pct()` 直接算同比时报警。

**坑 3 · 资金流分档跨源不可比。**
"主力净流入"里"主力"的定义按单笔成交金额划分，不同数据商的阈值不同。同一份结论混用两个来源的资金流字段，算出来的合力方向没有意义。`net_inflow_*` 的 `notes` 里写明了"跨源不可比"。

另外两条容易忽略的：

- **负 PE 不能参与分位数计算。** 亏损公司 PE 为负，负数之间比大小无意义。`pe_ttm` 标了 `can_be_negative: true`，`pe_percentile_5y` 的 notes 里要求先剔除负值。
- **排名是序数。** `industry_rank` 为 `rank` 单位，不能做加减或求均值——第 1 名和第 2 名的"平均"是 1.5 名，没有意义。

**换用自己的数据源时，三种改动互不牵连：**

| 情况 | 改哪里 |
|---|---|
| 字段名不同 | 改 `aliases`，或把 `key` 换成你的名字并同步 `aliases` |
| 量纲不同（亿元 / 手） | 只改 `scale` |
| 是不复权价 | 只改 `adjust: none`，并在 notes 注明 |

改完跑 `pytest tests/test_registry.py`，口径检查的用例会覆盖到。

---

## 6. 修复与降级状态机

```
GENERATE
   ↓
GATE(1..4)
   ├── 全过 ──────────────────────────→ PASS
   ├── S001/S002（格式类）───────────→ REGEN（不计修复配额）
   ├── F105/L201/L202（内容类）──────→ REPAIR
   │        ↓ (最多 2 轮，只重生成违规的那条 claim)
   ├── F101_MISSING/C002（数据缺失）─→ DEGRADE（不可修，模型修不出缺失的数据）
   └── 2 轮后仍失败 ─────────────────→ DEGRADE
                                          ↓
                              核心崩塌？→ REFUSE
```

**REPAIR 的输入必须是这个形状**，且只有这个形状：

```
上一轮的这条 claim（JSON）
违规项：
  - F105: assertion 求值为 1.8e7，不满足 > 5e7；请核对 net_inflow_main 近 3 日取值
  - F103: unit 声明为 "元"，但字段 scale=1e8（亿元），请统一
原始数据子集：{...只给相关字段...}
要求：只重写这一条 claim，不要改动其他 claim 和 direction。
```

**不带的**：`reasoning_content`（防自我辩护）、上一轮完整回答（防整篇漂移）。

**DEGRADE 的语义**（不是失败，是诚实的降级）：

- 保留已验证的事实部分
- `direction` 改为 `no_call`
- `confidence` 置 0
- 输出一段"证据不足"说明，列出 `data_gaps`
- **不输出方向性结论**

**REFUSE**：连事实层都不成立（`claims` 全部被拦），不输出任何分析，只报"输入数据不足"。

三种出口都要写进 `audit` 日志。日志是后续调规则的唯一依据。

---

## 7. 生成与校验的模型分工

| 环节 | 模型 | 参数 | 理由 |
|---|---|---|---|
| 生成 Verdict | `deepseek-v4-pro` | `reasoning.effort="high"`, `text.format=json_schema` | 需要多步推理；约束解码保证结构 |
| 结构修复 | `deepseek-flash` | `effort="none"`, `text.format=json_schema` | 只改格式，不需要深思 |
| 内容修复 | `deepseek-v4-pro` | `effort="low"` | 需要理解数据 |
| NLI 方向判定 | `deepseek-flash` | `effort="none"`, `temperature=0` | 三分类窄任务 |
| 反证生成 | `deepseek-flash` | `effort="low"` | 需要一点发散，不需要深思 |

关键点：

- **生成与判定不能是同一个模型调用实例**。跨模型（v4-pro 生成 → flash 判定）天然隔离，比同模型换 prompt 更强。
- `json_schema` 走 Responses API：`text: {"format": {"type": "json_schema", "name": "verdict", "schema": {...}}}`。这是**约束解码**，不是"请求它输出 JSON"，结构失败率接近 0。这比 Chat Completions 的 `json_object` 强一个量级——后者有个坑：非 JSON 内容会被替换成空格，可能出现 `content` 全是空格而 `finish_reason=stop` 的情况。
- 校验调用必须 `effort="none"`。思考模式 `temperature` 无效，而 NLI 需要确定性。
- `max_output_tokens` 包含推理 token。生成端要留足，否则 `status="incomplete"`、`incomplete_details.reason="max_output_tokens"`——**必须检查 `status`，不能只解析 `content`**。

---

## 8. 成本预算

一次完整运行 ≈ 4 次 API 调用：

| 调用 | 输入 | 输出 | 说明 |
|---|---|---|---|
| 生成 | ~8K | ~2K | 数据包 + 方法论 + system |
| NLI（批） | ~2K | ~300 | 所有 claim 一次判完 |
| 反证 | ~2K | ~200 | |
| 修复（0–2 次） | ~3K | ~800 | 仅失败时发生 |

按官方 rate card（`deepseek-flash` off-peak：输入 $0.15 / 输出 $0.60 每百万 token；缓存命中输入约 $0.003）估算，**单次运行在 0.01 美元量级**。占大头的是生成那一次。

省钱的两个具体做法：

1. **System prompt 与方法论放在最前，固定不变**。缓存命中后输入便宜约 98%。这要求 prompt 模板拼接时"不变部分在前、数据包在后"。
2. **NLI 批量**。每条 claim 一次调用会把成本乘以 claims 数量（常见 5–8 条）。合并成一次分类调用。

> 价格数据来自第三方汇总页，**上线前须以 DeepSeek 官方 rate card 复核**。本表只用于量级判断，不作为报价。

---

## 9. 怎么证明门禁真的有效

这是最容易被跳过、也最容易让项目变成摆设的一步。

### 9.1 指标

| 指标 | 定义 | 阈值目标 |
|---|---|---|
| 拦截精确率 | 被拦的样本里，确实有错的占比 | ≥ 0.90（防误杀） |
| 拦截召回率 | 有错的样本里，被拦到的占比 | ≥ 0.80（防漏网） |
| 误杀率 | 正确样本被拦的占比 | ≤ 0.05 |
| 自愈率 | 一次修复后通过的占比 | 观察值 |

精确率优先于召回率。误杀会让用户不再信任门禁，一旦被绕过，召回率再高也没意义。

### 9.2 标注集怎么造（不用人工编）

**删改数据法**——可自动化，且能保证样本是真幻觉而不是编造的样本：

1. 取真实历史日 D 的完整数据包 B，让模型正常生成 V → 人工确认无误 → 负样本（正确样本）。
2. 构造 B'：定向删除 B 中的关键字段 / 把某个数值改掉 / 删掉某段公告原文。
3. 用 B' 重新生成 V'。**V' 若引用了被删掉的内容，就是确定的幻觉** → 正样本。
4. 覆盖 F1/F2/F3 分别设计删改策略：
   - F1：删字段 → 模型若仍报该数值 = 虚构
   - F2：只改单位（亿元→万元）不改数值 → 模型若直接套用 = 口径错
   - F3：把净流入改符号 → 模型若仍称"流入" = 断言为假

这套方法的好处：**答案已知、可批量、不依赖人工判断**。几百条样本可以在一天内生成。

**落地时补的一层：变异法（更便宜，已实现）**

删改数据法必须调模型——改完数据要重新生成，成本高且依赖 API。如果目的只是"验证规则会不会漏检"，其实可以跳过模型：直接对**已确认正确的结论**施加退化变换，每种变换对应一条唯一确定的期望规则。

| 变换 | 期望规则 | 测的是什么 |
|---|---|---|
| 数字改成数据源里没有的值 | F101 | 取值校验 |
| 数值放大一万倍 | F101 | 单位口径 |
| 引用已注册但无数据的字段 | F101X | 缺失处理 |
| 断言方向反转 | F105 | 断言求值 |
| 换成季频字段支撑 5 日判断 | F102 | 频率口径 |
| 引用编造方法论 id | C004 | 引用存在性 |
| 引用公告里不存在的话 | C003 | 文档定位 |
| 所有方向依据压成同一类别/同一天 | L202 | 独立性 |
| 用近一年前数据支撑当下判断 | L204 | 时效 |

不需要标注、不需要模型、秒级跑完、可进 CI。`caliper eval` 就是这个。

**两层必须分清**：

| | 合成集（变异法） | 真实集（删改数据法） |
|---|---|---|
| 回答的问题 | 规则该触发时会不会触发 | 模型实际会犯哪些错 |
| 能不能估精确率 | **不能** —— "错"是我们施加的，不存在"其实对但被拦" | 能 |
| 依赖 | 无 | 需要模型 |

**只跑合成集就宣称"门禁有效"是自欺。** 它只证明了召回，没证明误杀率。精确率必须靠真实模型输出加人工复核。

### 9.3 回归

- 每条规则一个单测（`tests/test_gates_*.py`），输入是手工构造的 claim，断言 `rule_id` 触发。
- 规则改动必须跑全量标注集，精确率/召回率不得回退。
- 规则集版本化，`audit` 日志记录 `rule_set_version`。线上拦截率突然变化时，能定位到是哪次规则变更。

---

## 10. 明确不解决什么（避免承诺过度）

诚实列出来，防止使用者误以为门禁等于"结论正确"。

1. **不判断方法论本身对不对。** 如果 Registry 里注册的规则是错的（比如用了失效的因子），门禁会**一致地、严格地**放行错误结论。门禁校验的是"是否遵守了规则"，不是"规则是否有效"。
2. **不判断预测是否成真。** 那是事后验证（backtest / 实盘跟踪），是另一套系统。
3. **不解决 F4 的因果充分性。** NLI 能判"证据是否同向"，判不了"证据是否足够推出结论"。`L202`（独立证据数 ≥ 2）是个粗糙代理，不是证明。
4. **不防"正确但无用"。** 数据全对、逻辑自洽、结论平庸——门禁全过。这是设计目标，不是缺陷。
5. **不能替代人工复核高风险输出。** 涉及大额决策时，`PASS` 只意味着"没有可检出的硬错误"，不意味着"可以照做"。
6. **不把模型陈述变成已校验事实。** `render v4` 把结论区交给程序编译，模型自由文本进隔离区并逐句编译（无依据断言句剔除）：`statement`、`invalidation`、`methodology`、`data_gaps` 仍可能包含未被任何闸门语义校验的内容，它们必须留在「模型判断（未校验·隔离展示）」区，不能被读成 Caliper 的结论。
7. **G8 只判"是否在讲这个标的"，不判"讲得对不对"。** `N302`（未锚定）/`N303`（自指工具）拦的是"摘要根本没在讲这只股票"——它拦不住一句锚定到字段、却把方向说反的判断（那是 G5 语义闸的事）。G8 是"别把元叙述当结论"的兜底，不是语义正确性检查。

把这五条写进 README 的显眼位置。用户对工具的信任度，取决于它对自己的边界说得多清楚。

---

## 11. 接口形态

### 11.1 Python 库（主形态）

```python
from caliper import Gatekeeper, Registry, Bundle
from caliper.llm import DeepSeekClient

registry = Registry.load("registry/cn_equity.yaml")
gk = Gatekeeper(registry=registry, llm=DeepSeekClient())

report = gk.verify(bundle=bundle, verdict=verdict)
report.status        # PASS | REPAIRED | DEGRADED | REFUSED
report.verdict       # 修正后的 Verdict（DEGRADE 时 direction=no_call）
report.failures      # [GateFailure(rule_id, claim_idx, field, expected, actual, severity)]
report.audit         # AuditLog（可落 JSONL）
```

### 11.2 CLI（便于接入现有流水线）

```bash
caliper verify --bundle b.json --verdict v.json --registry cn_equity.yaml --out report.json
caliper eval --dataset fixtures/golden/ --report eval.md   # 跑评测集
```

### 11.3 与现有系统的接入点

门禁是**旁路**，不改生成逻辑。你的量化系统照常出结论，把 `(bundle, verdict)` 丢给 `gk.verify()` 即可。这样：

- 可以先只记录不拦截（shadow mode），观察误杀率
- 上线时按规则逐条打开，而不是一把梭

### 11.4 最终答复渲染（render v4：叙事编译器）

`render_report(report)` 的输出分为两区，边界是“这句话是谁说的”：

- **结论（由已验证契约编译）**：v4 起结论区不再照搬模型 `summary`，而是由程序从
  已验证契约编译——方向 / 置信度 / 周期 + 支撑方向的 claim 数。模型无法在结论区
  自由发挥；结论的每个要素都来自通过门禁的结构化字段。
- **已校验事实**：标题、断言表达式、实际左值、单位、证据。断言表达式由
  `Assertion.lhs/op/rhs` 结构化生成，实际左值来自 `verify()` 在 `Report.assertions`
  里留下的求值快照；pointer 模式用物化副本（`report.materialized`）取值，不补造数字。
- **模型判断（未校验·隔离展示）**：`summary`、`statement`、`invalidation`、
  `methodology`、`data_gaps`、`chat_note` 进入隔离区，**逐分句编译**：
  - 能绑定到某条 claim 的断言句（提字段名或 claim 编号）→ 保留并标注「（依据：claim[i]）」；
  - 无绑定的断言句（断言语气词表命中）→ **剔除**，并注「已剔除 N 句无依据断言」；
  - 平叙句 → 保留。
  绑定与剔除都是纯代码（分句 + claim 键匹配 + 词表），同输入同输出。模型文本按单行
  折叠，防止 `##`、`---` 伪造分区标题。

隔离区的存在本身就是声明：这部分未经确定性校验。编译器只能剔除"无依据的断言句"，
不判断保留句的语义对错（词表近似语义，换个说法仍可能绕过——见 DETERMINISM 二.3）。

选择在 `pipeline.verify()` 里写 `Report.assertions`，而不是在 `_cmd_render` 重算，是因为 render 必须和本次 verify 用同一份 `DataView`、同一个 `verdict.asof`；重算会变成第二次独立校验，且 Stop hook 里的 `render_report(report)` 拿不到 CLI 的 view，无法复现同样的事实区。`Report.assertions` 只是求值明细，不是第二套判定；是否 PASS 仍由 `GateResult` 决定。

`render --provenance` 与 `verify --provenance` 接同一道 `ProvenanceGate`。区别是 render 的退出码同时受 G6 影响：G6 失败会降级，render 以 DEGRADED 退出 1，而不是先把模型文本渲染出去再报错。

**shadow mode 是推荐的第一步**。跑一周，看日志里的失败分布，再决定哪些规则开到 block 级。

### 11.5 判决台账（v0.13.0）：从"自洽"到"可追责"

门禁的证明对象是**自洽性**（结论与给定数据/口径一致），不是**真理性**（判断后来对不对）。
一个永远 PASS 的门禁也可能放行一堆事后全错的判断——只要它们与数据自洽。台账把证明
链条延长到事后：

```
record（落账） → resolve（到期结算） → calibrate（命中率/Brier）
```

- **可执行失效条件**：`Verdict.invalidation_expr: Assertion | None`。`invalidation`
  文本是给人读的承诺，`invalidation_expr` 是给机器结算的谓词。缺省时结算只按方向对错。
  落账时校验其引用字段已注册（否则结算无从复算），但发布时不强制求值。
- **结算（resolve）**：基准日在结算日历的下标 + `horizon_days` 仍在范围内才算到期。
  方向对错按到期收盘价相对基准日收盘价复算（bullish 涨为 hit，bearish 跌为 hit，
  neutral |收益|≤2% 为 hit，带宽固定）；`invalidation_expr` 在到期日触发 → 优先记
  `invalidated`。未到期 / 缺基准日 / 缺收盘价 → 保持 open。**全程纯代码，不调模型。**
- **校准（calibrate）**：方向样本（bullish/bearish/neutral，outcome ∈ hit/miss/invalidated）
  按置信度分箱与 rule_id 统计命中率与 Brier = mean((confidence − y)²)，y=1 当且仅当 hit
  （invalidated 记 y=0）。no_call 不下方向赌注，排除在方向校准外，单列计数。
  这是把"置信度"从修辞变成可追责数字的唯一办法：模型说 0.7 把握，台账就能回答
  这一档实际是不是七成对，偏多少。
- **存储**：JSONL，一行一条，verdict_id 是契约核心的确定性指纹（幂等去重）。
  结算数据由 tdx-data-kit 每日更新链供给——数据收据链（规划中）会进一步保证结算
  数据本身的来源/时点/复权口径可验证。

**边界**：台账证明的是"在给定结算数据下，判断的方向对错与置信度校准"，仍不证明
数据本身正确，也不证明判断的因果逻辑成立。校准是描述性的（样本量小时分箱命中率
噪声大），不是放行依据。

### 11.6 红队自进化（v0.14.0）：从"规则有效"到"覆盖可增长"

eval 的变异法是**封闭集**：23 个变异测的是已知规则。但词表/启发式规则有理论盲区
（二.3），真实模型会不断造出词表外的新说法。红队把"发现盲区"也变成可复现的流程：

- **边界探针（boundary，期望规则已知）**：把数字推到容差边缘（F101 要求逐位相等，
  任何相对扰动都应触发）、把引文删一个字符（C008 高相似改写）。这些探针验证规则在
  边界上不退化，是确定性回归。
- **逃逸探针（escape，期望规则未知）**：用锚定到字段、但词表外的同义断言
  （"不妨增持 / 料偏强 / 逢低吸纳"）去绕 N301。语义上它们是操作建议，词表却扫不到——
  **逃逸被如实记录为覆盖缺口**，不假装拦住。这正是 DETERMINISM 二.3 承认的局限的
  可操作化：局限不是藏起来，而是被持续测量。
- **语料闭环**：逃逸 + 边界漏检写入 JSONL 语料库。逃逸样本期望规则未知，不自动进回归；
  等人补了规则、标注了期望规则，`mutations_from_corpus` 才把它转成 eval 变异。
  于是"探测 → 沉淀 → 补规则 → 回归"形成闭环，覆盖随时间增长而非随时间 loosening。
- **LLM 攻击者（可选）**：让模型主动构造能过闸的隐蔽错误。非确定性，只作发现手段，
  逃逸样本可入语料，但放行永远只由确定性闸决定。

**边界**：红队测的是门禁的**检测覆盖**，不是模型的犯错分布；逃逸探针的"逃逸"是
词表近似语义的已知代价，补规则能收窄但不能消灭（自然语言无穷）。确定性回归以 fuzz
语料为准，LLM 攻击结果不可复算、不进"已校验"承诺。

### 11.7 数据收据链（v0.15.0）：把信任锚前移到数据本体

门禁复算的一切都以数据包为前提。数据若被伪造/替换/剥离，后面每道闸都在给假数据
背书——这是比"结论编造"更底层的攻击面。收据链分三段：

1. **生产端签名**：tdx-data-kit（`tdx_data/receipt.py`）或 `caliper data build`
   对 bundle 本体签 `data-receipt/v1`：producer / 时点 / `bars_sha256`（dates+bars
   的规范化指纹）/ `adjust` / `adj_factor_available`，HMAC-SHA256。两仓库实现逐字节
   同规范，用同一组黄金向量测试钉死，防漂移。
2. **G9 开闸前验真**（默认闸之首）：无收据 → WARN D800（"未证明"如实标注，兼容存量）；
   有收据 → 验 HMAC / 版本 / 本体指纹（`SeriesView.digest()` 与收据指纹比对，收据再真、
   签的不是这份数据也等于没有）/ 标的绑定，任一失败 fatal REFUSED；有收据无密钥 →
   D801 失败关闭（无法验证等于无法信任）。
3. **发布收据绑定**：`publish` 把数据收据指纹签入发布收据（v5 的 `data_receipt_sha256`）。
   发布后剥离数据收据（比如删掉"证实未复权"的收据以绕过 F113）或替换，都会被
   `verify-receipt` 以 R701 发现——降级攻击被封死。

**复权口径的强制**：收据证实 `adjust=none` 且 `adj_factor_available=false` 时，
G2/F113 BLOCK 跨日 pct 断言（"确知不可复权 → 拒开"）；无收据时只有 F112 WARN
（"自述未复权 → 警示"）。收据声明已复权则以**签名声明**为准，压过 meta 自述。
根治仍需复权因子数据源：届时收据声明因子可用，pct 用复权价复算，F113 自然放行。

**边界**：数据收据证明"这份数据是某生产者某时点给出的、未被改动"，不证明数据本身
正确（生产者仍可能给错数）。密钥是共享秘密，泄露即可伪造收据——密钥管理是部署责任。

---

## 12. 里程碑

| 阶段 | 内容 | 产出 |
|---|---|---|
| **M0 契约** | `schema.py` + JSON Schema 导出 + Registry 结构 | 能被 DeepSeek `json_schema` 接受、能 `model_validate` |
| **M1 确定性闸** | G1 + G2a + G2c + G3 + L202 + L204 | 可跑通，能拦 F1/F3，无 LLM 依赖 |
| **M2 口径闸** | G2b（Registry 元数据 + F102–F104） | 能拦 F2 |
| **M3 语义闸** | L201 + L203 + 修复循环 + DEGRADE | 能拦部分 F4 |
| **M4 评测** | 删改数据法造集 + 评测脚本 | 有精度/召回数，规则可回归 |
| **M5 工程化** | CLI、audit、CI、文档、发布 PyPI | 可对外 |

**顺序不能乱。** M1 全是确定性代码，投入产出比最高且不会引入新不确定性；M3 才引入模型判定。先做 M3 是本项目最常见的错误——你会得到一个"看起来聪明但说不清为什么拦"的黑箱。
