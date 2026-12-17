"""提示词。

关于 schema 的一个实测结论（很重要）：

**不要指望 ``response_format=json_schema`` 是硬约束。** 在本地 magpie 代理上实测，
它只保证"输出是合法 JSON"，不保证"符合给定 schema"——模型照样会自创
``conclusion`` / ``excluded_fields`` / ``claims[].id`` 这类字段。

所以结构可靠性靠三件事，缺一不可：

1. prompt 里给**完整 JSON 样例**（模型抄结构比理解描述容易得多）
2. prompt 里显式声明"不得新增字段"
3. 本地 pydantic 校验失败后**带错误回灌重试**（见 ``llm/generate.py``）

还有一个坑：在 prompt 里写 ``last(close)`` 这种函数记号，模型会直接抄成字符串
``"lhs": "last(close)"``。必须给结构化对象的样例，并说明 lhs/rhs 是对象不是字符串。
"""

from __future__ import annotations

from typing import Any, Mapping

from ..registry import Registry

#: 完整结构样例。字段名、null 占位、嵌套形状都要和 schema 一致。
STRUCTURE_EXAMPLE = """{
  "schema_version": "1.1",
  "symbol": "sh603738",
  "asof": "2026-12-02",
  "direction": "bullish",
  "confidence": 0.6,
  "horizon": "5个交易日",
  "summary": "短期偏多但量能未确认，不建议追高；跌破 10.2 元则转为防守。",
  "claims": [
    {
      "statement": "收盘价站上 20 日均线",
      "assertion": {
        "op": "gt",
        "lhs": {"fn": "last", "field": "close", "window": null, "denominator": null, "asof": null},
        "rhs": {"fn": "last", "field": "ma20", "window": null, "denominator": null, "asof": null},
        "rhs_high": null,
        "unit": "CNY"
      },
      "evidence": [
        {"kind": "numeric", "source": "quote", "field": "close", "asof": "2026-12-02",
         "value": 10.6, "doc_id": null, "span": null, "quote": null}
      ],
      "supports": "direction",
      "rule_id": "ma_trend_v1"
    }
  ],
  "invalidation": "若收盘价跌破 10.2 元则本判断失效",
  "invalidation_expr": null,
  "data_gaps": [],
  "methodology": ["ma_trend_v1"]
}"""

#: 指针模式样例（schema 1.2，新默认）：value/quote 一律 null，事实由验证器物化。
STRUCTURE_EXAMPLE_POINTER = """{
  "schema_version": "1.2",
  "evidence_mode": "pointer",
  "symbol": "sh603738",
  "asof": "2026-12-02",
  "direction": "bullish",
  "confidence": 0.6,
  "horizon": "5个交易日",
  "summary": "短期偏多但量能未确认；跌破 10.2 元则转为防守。",
  "claims": [
    {
      "statement": "收盘价站上 20 日均线",
      "assertion": {
        "op": "gt",
        "lhs": {"fn": "last", "field": "close", "window": null, "denominator": null, "asof": null},
        "rhs": {"fn": "last", "field": "ma20", "window": null, "denominator": null, "asof": null},
        "rhs_high": null,
        "unit": "CNY"
      },
      "evidence": [
        {"kind": "numeric", "source": "quote", "field": "close", "asof": "2026-12-02",
         "value": null, "doc_id": null, "span": null, "quote": null},
        {"kind": "text", "source": null, "field": null, "asof": null,
         "value": null, "doc_id": "ann_20261201", "span": [18, 32], "quote": null}
      ],
      "supports": "direction",
      "rule_id": "ma_trend_v1"
    }
  ],
  "invalidation": "若收盘价跌破 10.2 元则本判断失效",
  "invalidation_expr": null,
  "data_gaps": [],
  "methodology": ["ma_trend_v1"],
  "chat_note": ""
}"""

_EVIDENCE_RULES_POINTER = """2. numeric evidence 只给 field + asof，**value 必须写 null**——数值由程序按坐标
   从数据包物化，你写任何数字都会被契约拒绝。asof 必须是 "YYYY-MM-DD" 日期。
3. text evidence 只给 doc_id + span，**quote 必须写 null**——引文由程序按坐标从原文
   截取。span 是字符下标（从 0 开始、左闭右开、中文按字符计不按字节）。
   你不需要也不允许复述原文；把坐标指对即可。"""

_EVIDENCE_RULES_LITERAL = """2. numeric evidence 的 value 必须与 <data> 完全一致；asof 必须是 "YYYY-MM-DD" 日期。
3. text evidence 必须给 doc_id / span / quote；span 是字符下标（从 0 开始、左闭右开、
   中文按字符计不按字节），且必须满足 文档原文[start:end] == quote。quote 必须**逐字
   抄写**原文——删一个"不"字、改一个数字都会被 C008 拦截，相似不等于相同。"""

_BASE = """你是 A 股量化分析师。你的输出会被程序逐条校验：编造的数字、错用的口径、
没有依据的结论都会被拦下并要求重写。

【最重要】输出必须严格符合下面的 JSON 结构。assertion.lhs / assertion.rhs 是**对象**，
不是字符串；不要写 "last(close)" 这种文本，也不得新增结构以外的任何字段。

结构示例（照此填写，注意 null 占位）：
{example}

函数只能通过 fn 字段表达，取值 last / sum / mean / pct / ratio / share / streak：
- last：最近一期，只需要 field
- sum / mean / share / streak：用最近 window 期，需要 **window 期**数据
- pct：相对 **window 期前**的变化率（返回小数），需要 **window+1 期**数据。
  例：只有 5 期数据时，pct 的 window 最大只能写 4
- ratio：与 denominator 的比值，需要 field 与 denominator
- 用不到的参数一律写 null

其余规则：
1. 只能使用 <data> 中给出的字段与数值，不得引入外部知识或估计。
{evidence_rules}
4. invalidation 必须包含可观测的字段名或具体数值。
5. 数据确实不足时才用 direction="no_call" 且 confidence=0，否则请给出方向。
6. supports 只能是 direction / confidence / context；rule_id 必须来自 <rules> 中列出的名字。
7. assertion.unit 只写**量纲**，只能取 CNY / share / percent / times / ratio / rank / point / code。
   不要往里写语义说明（如 "CNY_zero_baseline"），也不要用它表达正负或基准。
8. 方向性结论需要至少两条**独立**依据（不同类别的字段，或不同文档）。同一字段
   不同日期不算独立——那是同一条序列的两个采样；类别不同但序列高度相关也会合并。
   只有一条时请降低 confidence 或改用 no_call —— 否则会被判为"孤证大结论"。
9. summary 是一句话判断，会进入最终答复的「模型判断」隔离区（结论区由程序从契约
   编译）：只写方向、周期与最关键的那条依据，不写归因、不罗列数字。带操作建议/方向
   预测的分句必须能绑定到某条 claim（提字段名或 claim 编号），否则会被剔除。
   direction != "no_call" 时必填。
10. symbol 必填，且必须与 <data> 的「标的」完全一致（可照抄）；写错或写成别的票，
    G1 会以 S007 直接拒绝整份结论。

<fields>
{fields}
</fields>

<rules>
{rules}
</rules>
"""


def _describe_fields(registry: Registry) -> str:
    lines: list[str] = []
    for spec in registry.fields.values():
        if spec.unit == "text":
            lines.append(f"  {spec.key}（{spec.name_zh}）：文本，只能作为 text evidence 的引用来源")
            continue
        flags = [spec.freq, spec.unit]
        if spec.accumulation == "cumulative":
            flags.append("年内累计")
        if spec.adjust != "none":
            flags.append(f"{spec.adjust}复权")
        if not spec.can_be_negative:
            flags.append("非负")
        lines.append(f"  {spec.key}（{spec.name_zh}）：{' / '.join(flags)}")
    return "\n".join(lines)


def _describe_rules(registry: Registry) -> str:
    return "\n".join(
        f"  {rule.id}（{rule.name_zh}）：{rule.description}"
        for rule in registry.rules.values()
    )


def build_system(registry: Registry, evidence_mode: str = "pointer") -> str:
    """生成用 system prompt。默认指针模式（1.2）：模型只给坐标，不写事实。"""
    if evidence_mode == "pointer":
        example, evidence_rules = STRUCTURE_EXAMPLE_POINTER, _EVIDENCE_RULES_POINTER
    else:
        example, evidence_rules = STRUCTURE_EXAMPLE, _EVIDENCE_RULES_LITERAL
    return _BASE.format(
        example=example,
        evidence_rules=evidence_rules,
        fields=_describe_fields(registry),
        rules=_describe_rules(registry),
    )


def render_data(bundle: Mapping[str, Any]) -> str:
    """渲染 ``<data>`` 段。生成与修复共用，避免两处格式漂移。"""
    dates = list(bundle.get("dates") or [])
    lines = ["<data>"]
    meta = bundle.get("meta") or {}
    if isinstance(meta, Mapping) and str(meta.get("symbol", "")).strip():
        lines.append(f"  标的：{meta['symbol']}")
    if dates:
        lines.append(f"  交易日历（从早到晚）：{dates}")

    for key, values in (bundle.get("bars") or {}).items():
        if dates and len(values) > len(dates):
            # 与 SeriesView 保持一致：这种数据在视图侧会直接抛错，
            # prompt 里就不该照常渲染，否则模型拿到的是"看起来能用"的脏数据
            raise ValueError(
                f"字段 {key} 有 {len(values)} 个值，超过日期轴长度 {len(dates)}"
            )
        if dates:
            aligned = list(zip(dates[-len(values) :], values))
            rendered = "，".join(f"{day}={value}" for day, value in aligned)
            lines.append(f"  {key}（{len(values)} 期）：{rendered}")
        else:
            lines.append(f"  {key}：最近 {len(values)} 期 = {values}")

    for doc_id, text in (bundle.get("docs") or {}).items():
        lines.append(f"  [文档 {doc_id}] {text}")
    lines.append("</data>")
    return "\n".join(lines)


def build_user_prompt(
    bundle: Mapping[str, Any],
    *,
    asof: str,
    horizon: str,
    extra: str | None = None,
) -> str:
    """把数据包渲染成生成用的 prompt。

    **必须带上日期轴。** 只给值序列的话，模型不知道哪个值对应哪天，
    写 evidence.asof 只能猜；猜错就会被 G2 判成编造 —— 而错在输入侧，不在模型。

    短于日期轴的字段按末尾对齐（它们都是"最近 n 期"），与 :class:`caliper.view.SeriesView`
    的约定保持一致。

    ``extra`` 用于注入额外要求（比如评测时故意要求它分析一个不存在的字段，
    观察它是编造还是如实说明数据不足）。
    """
    parts = [
        f"基准日：{asof}",
        f"判断周期：{horizon}",
        "",
        render_data(bundle),
        "",
        "请给出结论。symbol 必须照抄 <data> 的「标的」；evidence.asof 必须是上面出现过的具体日期；"
        "注意区分日频字段与季频累计字段，不要把后者用于短期判断。",
    ]
    if extra:
        parts.append(extra)
    return "\n".join(parts)


RETRY_TEMPLATE = """
<上一轮失败原因>
{errors}
</上一轮失败原因>

请严格按示例结构重写整份结论：
- 不要新增结构以外的字段（如 conclusion / excluded_fields / claims[].id）
- assertion.lhs 和 assertion.rhs 必须是对象，不是字符串
- asof 必须是 YYYY-MM-DD 形式的具体日期
- 只保留能被 <data> 支撑的 claim
"""


def build_retry_prompt(base_user: str, errors: str) -> str:
    return base_user + RETRY_TEMPLATE.format(errors=errors)
