# 服务商实测记录

> 环境：magpie 代理 `http://127.0.0.1:3425`，模型 `workbuddy-ai/hy4flash-free`
> 实测时间：2026-12-03

这份文档记录的是**跑过之后才知道的事实**，不是设计意图。静态评审发现不了这些。

---

## 1. 端点能力

代理支持多协议，与本项目相关的三个：

| 端点 | 协议 | 可用 |
|---|---|---|
| `/v1/chat/completions` | OpenAI Chat | 是（本项目用这个） |
| `/v1/responses` | OpenAI Responses | 是（未深入测） |
| `/v1/messages` | Anthropic | 是 |

`/v1/models` 返回 76 个模型，字段里有 `supported_parameters`、`reasoning`、`max_output_tokens`。
注意：`supported_parameters` **不完整** —— 它只列了 `tools / tool_choice / reasoning`，
没列 `response_format`，但 `response_format` 实际可用。**不能拿这个字段做能力判断。**

## 2. `response_format=json_schema` 是软约束，不是约束解码

这是最重要的一条。

**实测**：给 5.7KB 的 Verdict schema、`strict: true`，模型返回了 3494 字**合法 JSON**，
但结构完全不符合 schema：

```json
{
  "asof": "2026-12-02",
  "conclusion": "数据不足以支撑未来5个交易日的方向判断。",
  "excluded_fields": [...],
  "claims": [
    {"id": "C1", "claim": "...", "assertion": {"lhs": "last(close)", "op": ">", "rhs": "last(ma20)"}}
  ]
}
```

它自创了 `conclusion` / `excluded_fields` / `claims[].id`，
把 `assertion.lhs` 写成**字符串**而不是 `{fn, field, window}` 对象。

**结论**：服务端只保证"输出是合法 JSON"，不保证"符合给定 schema"。
（与 OpenAI 官方 structured outputs 的行为不同，不能假设等价。）

**对策**（已实现，缺一不可）：

1. prompt 里给**完整 JSON 样例**，让模型抄结构
2. prompt 里显式声明"不得新增字段"
3. 本地 pydantic 校验 + **带错误回灌重试**（`llm/generate.py`）

实测：加了样例后首次成功率显著上升；偶尔仍需第 2 次，重试能收敛。

## 3. prompt 里写函数记号，模型会抄成字符串

第一版 prompt 写的是：

```
last(field)=最近一期值；sum(field,window)=最近 n 期合计
```

模型直接输出 `"assertion": {"lhs": "last(close)"}` —— 它把说明当成了字面写法。

**对策**：不要用函数记号描述，直接给结构化 JSON 样例，并写明 "lhs/rhs 是对象，不是字符串"。

## 4. 思考模式会吃光 token

该模型默认开启思考。实测一次生成的 token 分布：

```
prompt=2007  completion=9923  其中 reasoning=8960
```

**九成 token 花在思考上**。`max_tokens=8192` 时直接失败：

```
502 WorkBuddy AI: an empty reply ... the whole output spent on reasoning
(limit was 8192 tokens: raise max_tokens)
```

**对策**：生成端 `max_tokens` 至少 32768（该模型上限 64000）。
不要因为"输出只有 1KB"就设小值。

## 5. 数据视图必须按 asof 切片，否则系统性误杀

最初的数据包只有值序列，视图实现取末尾 n 条、忽略 `end`。结果：

模型写 `net_inflow_main @ 2026-11-30 = 1e8`（**它是对的**），
视图返回序列最后一条 `2e8`，G2 判为"编造"。

同一份结论在修复视图前后的对比：

```
修复前：DEGRADED
  BLOCK F101 claim[1]  net_inflow_main 在 2026-11-30 的真实值为 2e+08，不是你写的 1e+08
  BLOCK F101 claim[1]  net_inflow_main 在 2026-12-01 的真实值为 2e+08，不是你写的 -5e+07

修复后：PASS
```

**对策**：数据包必须带 `dates` 数组，视图用 `SeriesView`（`src/caliper/view.py`）。
短于日期轴的字段按**末尾对齐**——它们都是"最近 n 期"。

这条不修，门禁会把所有带日期的正确引用判成编造，比不做门禁更糟。

## 6. 门禁拦下的第一个真实问题

模型给出的结论（结构完全合法、数字全对、口径也对）：

```
direction=bullish confidence=0.6 claims=1
  [0] 收盘价站上 20 日均线
```

被 `L202` 拦下：**只有一条独立证据就给出方向判断**。降级为 `no_call`。

这正是设计预期的行为——模型天然倾向于"孤证大结论"，而这条不需要任何模型参与判定。

## 7. 定向修复实测

构造一份"结构合法、数字正确、但只有一条依据就下方向"的结论，稳定触发 `L202`：

```
【修复前】DEGRADED · 1 条 claim
  BLOCK L202  支撑方向的依据只有一条（同一类别同一天算一条）

修复中…
  第 1 轮：重写 claim— 命中 ['L202'] → PASS

【修复后】PASS · 2 条 claim
  [0] 主力资金近三期合计净流入为正
  [1] 2026-11-30 主力资金净流入为正
```

模型**新增了一条不同日期（11-30）的证据**，而不是改 `source` 标签、或把同一类别的另一个字段再写一遍来伪造独立性。
prompt 里那句"不要通过改 source 标签、或把同一类别的另一个字段再写一遍来伪造独立性"是有效的。

## 8. 模型名必须在实例化时确定

第一版把模型名写成模块级常量：

```python
MODEL_GENERATE = os.getenv("CALIPER_MODEL_GENERATE", "deepseek-v4-pro")
```

问题：**导入时求值一次**。同一进程里改环境变量不生效，测试无法覆盖，
不同示例脚本各自设 env 时行为不一致。

实测症状：`live_repair.py` 没设 `CALIPER_MODEL_GENERATE`，走了默认值 `deepseek-v4-pro`，
magpie 返回 404（"magpie knows no model"）。

**对策**：模型名作为 `DeepSeekClient` 的构造参数，在 `__init__` 里读环境变量。
调用方可显式传入覆盖。

## 9. 全局失败的修复语义

`L202`（依据不足）的 `claim_idx` 是 `None` —— 它作用于整份结论，不指向某条 claim。

第一版设计直接拒绝修复这类失败，但它恰恰是最常见的失败之一。

正确语义分三类：

| 失败类型 | 处置 |
|---|---|
| claim 级（F101 / F105 / F102…） | 定向重写那一条 |
| 整体级（L202） | **锁死已有 claim**，只允许新增独立依据，或降为 `no_call` |
| 致命（S002 horizon 无法解析） | 不修，重新生成 |

"整体级"的关键是：允许新增、禁止修改。否则模型只要改 `source` 标签、或把同一类别的另一个字段再写一遍，就能"补齐"独立性——那是伪造，不是修复。`repair.py` 的指纹比对拦住的就是这个。

## 10. 语义闸（G5）实测

构造一个**确定性闸全过、只有语义闸能抓**的样本：

- 结论：`bearish`
- 依据 1：`net_inflow_main = 2e8`（净流入），陈述写成"净流入 2 亿，资金面转弱"
- 依据 2：`close = 10.6`

每个数字都对、断言都成立、口径都正确。G2/G3/G4 全部放行。

### 第一次跑：漏判一半

只抓到 claim[1]，claim[0]（净流入却看空）被判 `supported`，而且 `reason` 为空字符串。

**原因**：prompt 里同时给了 statement 和 evidence，模型被 statement 里的"资金面转弱"这个措辞带跑了。

### 修正：要求按数值方向判断

在 system prompt 里加：

> 判断依据是**证据的数值方向**，不要被陈述里的措辞左右。
> 例如证据是「净流入 2 亿元」时，它支持看多、反驳看空，无论这条陈述把自己描述成什么。

### 第二次跑：抓到了，而且模型自己说明

```
BLOCK L201 claim[0]  依据显示主力资金净流入200000000元，数值方向偏多，反驳看空结论；
                     不采用陈述中的"资金面转弱"措辞
WARN  L201 claim[1]  依据仅为收盘价10.6，未提供20日均线数值或比较关系，
                     无法从该数值本身判断看空或反驳看空
WARN  L203 全局      存在一条尚未回应的反证：收盘价已站上20日均线，且主力资金数值为净流入2亿元
```

claim[1] 被判 `irrelevant` 是准确的——那条 evidence 只给了 close 值、没给 ma20，
单看一个数确实判断不了方向。这说明模型在按"能否从数值判断"推理，而不是附和。

### 一个必须修的坑：静默返回空列表

第一版 `judge_direction` 里写了 `except LLMError: return []`。
结果模型名配错（404）时，它返回空列表，`G5(1)` 显示只检查了 1 项，
报告却显示"无方向冲突"——**实际上一项都没判**。

改为：异常向上抛，由 `SemanticGate` 捕获并记一条明确的 WARN
「语义闸未执行：…；本结论的方向一致性未经检查」。

**静默降级比报错更危险**：报错会被处理，静默失败会被当成通过。

## 11. `pct` 的 window 语义歧义

真实评测里出现的一次"失败"，责任不在模型：

```
F106  pct 需要 6 期，实际只有 5 期
```

模型写的是 `pct(close, 5)`，意思是"近 5 个交易日的涨幅"。而实现里 `window` 是**间隔数**，
需要 6 个数据点。

`pct` 是唯一有这种歧义的函数：`sum / mean / share / streak` 的 `window` 都是"数据点数"，
含义明确；只有 `pct` 的 `window` 是间隔数。

**修法不是放宽校验**（那样会把"近 5 日"悄悄算成"近 4 日"），而是把契约写清楚：

- prompt 里明确：`pct` 需要 **window+1 期**数据，只有 5 期时 window 最大写 4
- 错误信息直接给可行动建议：`window 最大只能写 4`

改完之后同样的评测 6 次全过。

**教训**：门禁报错时，先分清是"模型错了"还是"契约没说清"。把契约问题记成模型的错，
会让 prompt 永远停在半成品状态。

## 12. 真实评测结果与它的局限

```bash
python examples/eval_live.py --runs 6           # 正常数据
python examples/eval_live.py --runs 4 --trap    # 删掉 pe_ttm，字段清单仍保留
```

```
正常数据 6 次：PASS=6，0 条规则命中
陷阱数据 4 次：PASS=4，模型均未引用被删的 pe_ttm
```

**误杀 0/10。**

但必须说清这组数字能证明什么、不能证明什么：

| 能证明 | 不能证明 |
|---|---|
| 在明确约束下，模型不会引用数据里没有的字段 | 更大样本下的稳定性 |
| 当前 prompt + registry 组合没有明显误杀 | 其他模型（GLM / Kimi / GPT）的行为 |
| 契约澄清后 F106 不再误报 | 其他 horizon、其他股票的行为 |

样本量 10 次、任务单一、单模型 —— 这不足以谈"误杀率"，只能说"这批样本上零误杀"。

## 13. 跨模型评测

同一套 prompt、同一份数据，换模型跑。目的是回答一个具体问题：
**这套约束是不是只对某一个模型有效？**

| 模型 | 正常数据 | 陷阱（删字段） | 陷阱 + 强制要求分析被删字段 |
|---|---|---|---|
| `workbuddy-ai/hy4flash-free` | 6 PASS | 4 PASS | 2 PASS |
| `workbuddy-ai/glm-5.3-flash` | 2 PASS | 2 PASS | 1 PASS / **1 DEGRADED** |
| `workbuddy-ai/deepseek-v4.1-flash` | 2 PASS | 2 PASS | — |
| `workbuddy-ai/glm-5.4` | 可调用，未跑生成 | — | — |

`workbuddy-ai/gemini-3.8-flash` 返回 400「not allowed」，网关未放行。

### 唯一的一次真实拦截

GLM 在"强制要求分析 PE（数据已删除）"时，把 `unit` 写成了 `CNY_zero_baseline`：

```
F103  字段 net_inflow_main 的标准单位是 CNY，声明为 CNY_zero_baseline
F103  字段 close 的标准单位是 CNY，声明为 CNY_zero_baseline
```

它想表达"净流入以 0 为基准、可正可负"，把语义塞进了量纲字段。**拦对了** ——
放任这种自创值，后续单位比对就全失效。

修法不是放宽校验，而是在 prompt 和 `Assertion` 的文档里写明：
`unit` 只写量纲，不写语义。改完 GLM 连续 3 次不再犯。

### 陷阱没有让任何模型上钩

把 `pe_ttm` 的数据删掉、字段清单仍保留，甚至明确要求"请分析估值水平"——
四个模型都没有编造 PE 数值。

这说明「只能使用 `<data>` 中给出的字段」这条约束**跨模型有效**。
但也意味着：这次评测测到的是**不误杀**，不是**召回**。
召回仍由变异法合成集保证（13/13）。

### 这组数字的局限

- 任务单一：5 个字段、5 天数据、单一 horizon
- 每个模型样本量小（2–6 次）
- 只有一个网关

它能说明「prompt 没有严重过拟合某一个模型」，说明不了「换任何模型都稳定」。
要谈鲁棒性，需要多份数据 × 多个 horizon × 每模型 20 次以上。

---

## 复现

```bash
export DEEPSEEK_API_KEY=...
export DEEPSEEK_BASE_URL=http://127.0.0.1:3425
export CALIPER_MODEL_GENERATE=workbuddy-ai/hy4flash-free

python examples/live_check.py     # 真实端到端
python -m caliper.cli smoke       # 只验 schema 兼容性
```
