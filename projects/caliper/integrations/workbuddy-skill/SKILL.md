---
name: caliper-verify
description: 对金融/股票分析结论做事实核查与口径校验，防止编造数字、错用口径、孤证大结论。当用户要求「核查这个结论」「这些数字对不对」「别编数据」「验证一下」「口径有没有错」「能不能信这个分析」，或要求先校验再展示任何 A 股方向性判断时使用。产出 PASS / DEGRADED / REFUSED 三档状态，DEGRADED 时只能给事实、不能给方向。
agent_created: true
---

# Caliper 结论校验

把一段金融分析拆成「可求值的断言 + 依据」，用确定性代码逐条核对，不过就拦。

**这不是提示词技巧，是代码执行。** 数字复算、口径比对、文档定位全部由 Python 完成，
模型不参与判定 —— 否则等于让考生自己判卷。

> **边界**：本 Skill 只是操作手册，不能保证模型一定调用 `caliper verify`。真正的硬门禁是
> `integrations/workbuddy-stop-hook/`（WorkBuddy `Stop` hook）：回合结束时重跑校验，
> 不通过会 `deny` 并把失败项交回 agent 重修。门禁项目默认要求 `answer_path`，最终答复必须与
> `caliper render` 产物一致，否则会以 `ANSWER_MISSING` / `ANSWER_MISMATCH` 阻断。

## 何时使用

- 用户要求核查一段分析结论、验证数字、检查口径
- 用户明确担心「AI 编数据」
- 准备向用户展示任何 A 股方向性判断之前（这是硬性前置）
- 用户要求「先校验再给结论」

**不适用**：纯文本润色、不需要数值依据的宏观讨论、事后回测归因。

## 前置

Caliper 是一个 Python 包。两种用法，选一种：

```bash
# A. 装进环境（推荐，之后直接用 caliper 命令）
pip install -e /path/to/caliper

# B. 不安装，在仓库根目录直接跑
cd /path/to/caliper && PYTHONPATH=src python -m caliper.cli --help
```

Windows PowerShell 下方式 B：

```powershell
cd C:\path\to\caliper
$env:PYTHONPATH="$PWD\src"
python -m caliper.cli --help
```

**本文档后面写的 `caliper xxx`，在方式 B 下等价于
`PYTHONPATH=src python -m caliper.cli xxx`（Windows 用上面的 `$env:PYTHONPATH` 写法）。**

`draft` 需要模型凭证，缺了会报「缺少 DEEPSEEK_API_KEY」：

```bash
export DEEPSEEK_API_KEY=...
export DEEPSEEK_BASE_URL=<你的网关地址>
export CALIPER_MODEL_GENERATE=<模型名>
```

Windows PowerShell：

```powershell
$env:DEEPSEEK_API_KEY="..."
$env:DEEPSEEK_BASE_URL="<你的网关地址>"
$env:CALIPER_MODEL_GENERATE="<模型名>"
```

> 首次使用先跑一次 `caliper smoke`，确认网关接受本项目导出的 JSON Schema。
> 有服务商在这一点上并不严格 —— 它只保证「输出是合法 JSON」，不保证「符合给定 schema」，
> 所以 `draft` 内置了结构重试，不要把它当可选项绕过。

## 工作流

### 1. 准备数据包

一个 JSON，三部分。**`dates` 不能省** —— 没有日期轴，`asof` 无法校验，门禁会把正确引用
误判成编造。

```json
{
  "dates": ["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02"],
  "bars": {
    "close":           [10.0, 10.2, 10.1, 10.4, 10.6],
    "net_inflow_main": [1e8, -5e7, 2e8]
  },
  "docs": { "ann_20261201": "公司公告全文……" }
}
```

约定：

- `bars` 里每个字段是**数值序列**。短序列当前按日期轴**末尾对齐**；这是实现限制，不是可以随便塞季频数据的约定——季频 4 个季度值会被当成最近 4 个交易日，请改用日频数据或显式写 `data_gaps`
- 字段名必须在口径表里注册过（`close` / `ma20` / `net_inflow_main` / `revenue` / `pe_ttm` …）；未注册字段现在会被 `F107` 直接拦
- `docs` 里的文本用于抽查引用是否真实存在

### 2. 让模型产出结构化结论

```bash
PYTHONPATH=src python -m caliper.cli draft \
  --data data.json --asof 2026-12-02 --horizon 5个交易日 \
  -o verdict.json --verify
```

Windows PowerShell：

```powershell
$env:PYTHONPATH="$PWD\src"
python -m caliper.cli draft `
  --data data.json --asof 2026-12-02 --horizon 5个交易日 `
  -o verdict.json --verify
```

`--verify` 会生成后立即校验，**退出码就是校验结果**。

### 3. 按退出码处置（关键，不许绕过）

| 退出码 | 状态 | 怎么处理 |
|---|---|---|
| 0 | PASS | 可以展示，事实与方向都可用 |
| 1 | DEGRADED | **只能展示事实，不许给方向**。direction 已被置为 `no_call` |
| 2 | REFUSED | 数据不足或核心崩塌，**不输出分析**，只说明缺什么 |
| 3 | 错误 | 调用失败、配置缺失、数据格式错 |

**DEGRADED 时不要自己补一个方向回来。** 那是门禁刚刚否掉的东西。

单独校验已有结论：

```bash
PYTHONPATH=src python -m caliper.cli verify --verdict verdict.json --data data.json
# 加 --shadow 只记录不拦截；加 --audit log.jsonl 落盘
```

Windows PowerShell：

```powershell
$env:PYTHONPATH="$PWD\src"
python -m caliper.cli verify --verdict verdict.json --data data.json
```

需要交给用户最终答复时，不要自己复述，直接从已验证结论渲染：

```powershell
python -m caliper.cli render --verdict verdict.json --data data.json --provenance -o .caliper\final_answer.md
```

把 `final_answer.md` 全文作为最终答复，并在 handoff 里写 `answer_path`。Stop hook 会做逐字绑定。
`render v2` 的输出分为「已校验事实」和「模型陈述（未经校验）」两区；不要把两区合并、改写或摘要，否则会触发 `ANSWER_MISMATCH`。

## 输出怎么读

```
DEGRADED · horizon=5 交易日 · 自愈 1 处
  BLOCK F101 claim[1] evidence[net_inflow_main].value
        真实值 2e+08，不是你写的 1.2e+08；请按真实值重写
  WARN  L204 claim[0] evidence[close].asof
        取值已过期 335 天（上限 30 天）
```

规则 ID 前缀：`S` 结构、`F` 事实与口径、`C` 引用、`L` 逻辑与语义。

常见几条：

| ID | 含义 | 通常是模型错还是契约问题 |
|---|---|---|
| F101 | 数值与数据源不符 | 模型编造 |
| F101X | 引用了无数据的字段 | 模型编造，或数据没给全 |
| F102 | 字段频率撑不起该周期 | 用季频财报判断短期 |
| F103 | 单位不一致 | 万元当亿元 |
| F105 | 断言算出来不成立 | 结论与数据相反 |
| F106 | 断言无法计算 | 常是 `pct` 的 window 超期（见下） |
| C003 | 引用在文档里找不到 | 模型编造引用 |
| L202 | 方向结论只有一条依据 | 孤证大结论 |

## 三个容易踩的点

**`pct` 的 window 是间隔数，不是点数。** `pct(close, 5)` 需要 6 期数据。
只有 5 期时 window 最大写 4。报 F106 时先看这个。

**财报是年内累计。** `revenue` / `net_profit` 都是 1 月至报告期的累计值，
直接拿三季报做同比会失真。用季频字段判断短期走势会被 F102 拦。

**验收条件必须有可观测变量。** `invalidation` 写「若市场变化则失效」会被 L205 警告，
要写成「若净流入转为负值」或「若跌破 10.2 元」。

## 能拦截什么、不能拦截什么

能：编造数字、单位/频率/复权/累计口径错配、断言与数据相反、引用不存在、
孤证大结论、证据过期、方向与证据相反。

不能：判断方法论本身对不对、判断预测是否成真、判断因果是否充分、
区分「数据全对但结论平庸」。

**PASS 只意味着没有可检出的硬错误，不意味着可以照做。**
涉及大额决策时仍需人工复核，这一点要跟用户讲明。
