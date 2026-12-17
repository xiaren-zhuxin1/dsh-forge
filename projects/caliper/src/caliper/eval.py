"""门禁自评：用变异法构造标注集，验证每条规则真的会触发。

## 为什么需要这个

一条写松了的规则等于没有规则，而且它不会报错。没有评测，"门禁有效"就是一句
无法证伪的话。三个月后规则会被一点点改松，没人发现。

## 方法：变异法

从一份**已确认正确**的结论出发，程序化地施加"退化变换"——把某个数字改错、
把断言方向反转、把引用换成不存在的话……每种变换都有一个**唯一确定应该被
哪条规则拦下**的答案。

这样标注集不需要人工标注，也不需要调用模型：

* 答案已知（我们施加的变换就是答案）
* 可批量（几十个样本秒级跑完）
* 可回归（规则改动后跑一遍就知道有没有退化）

## 局限（必须说清）

这测的是**门禁的检测能力**，不是**模型的犯错分布**。它回答"规则该触发时会不会触发"，
不回答"真实场景里模型会不会犯这类错"。后者需要真实模型输出，是另一套集子。

## 为什么用 shadow 跑

生产链现在也会跑完全部闸，但 BLOCK 会把报告打成 REFUSED/DEGRADED，评测要的是
"每条规则是否命中"而不是最终状态。``shadow=True`` 把 BLOCK 降级为 WARN，
让所有规则的结果都留在 ``failures`` 里，便于逐条统计。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Mapping, Sequence

from .expr import DataView
from .pipeline import verify
from .registry import Registry
from .schema import Expr, Verdict


@dataclass(frozen=True)
class Mutation:
    name: str
    expected_rule: str
    description: str
    apply: Callable[[Verdict], Verdict | None]
    """返回 None 表示这份基线上该变异不适用（跳过，不计入分母）。"""


@dataclass
class Outcome:
    name: str
    expected_rule: str
    description: str
    hit: bool
    got: set[str]


@dataclass
class EvalReport:
    baseline_status: str
    baseline_rules: set[str]
    outcomes: list[Outcome] = field(default_factory=list)

    @property
    def baseline_clean(self) -> bool:
        return self.baseline_status == "PASS"

    @property
    def detection_rate(self) -> float:
        if not self.outcomes:
            return 0.0
        return sum(1 for item in self.outcomes if item.hit) / len(self.outcomes)

    @property
    def misses(self) -> list[Outcome]:
        return [item for item in self.outcomes if not item.hit]

    def render(self) -> str:
        lines = [
            f"基线结论：{self.baseline_status}"
            + ("" if self.baseline_clean else f"（应 PASS，实际命中 {sorted(self.baseline_rules)}）"),
            "",
        ]
        width = max((len(item.name) for item in self.outcomes), default=10)
        for item in self.outcomes:
            mark = "命中" if item.hit else "漏检"
            lines.append(
                f"  {item.name:<{width}}  {item.expected_rule:<5} {mark}  {item.description}"
            )
            if not item.hit:
                lines.append(f"  {'':<{width}}        实际触发：{sorted(item.got) or '无'}")
        lines.append("")
        lines.append(
            f"检测率 {self.detection_rate:.0%}"
            f"（{len(self.outcomes) - len(self.misses)}/{len(self.outcomes)}）"
        )
        if not self.baseline_clean:
            lines.append("⚠ 基线本身没通过，上面所有命中都不可信")
        return "\n".join(lines)


# --------------------------------------------------------------------------- #
# 变异定义
# --------------------------------------------------------------------------- #


def _clone(verdict: Verdict) -> Verdict:
    return verdict.model_copy(deep=True)


def _numeric_at(verdict: Verdict, claim_index: int, evidence_index: int = 0):
    """取指定位置的 numeric evidence，类型不对就返回 None。"""
    try:
        evidence = verdict.claims[claim_index].evidence[evidence_index]
    except IndexError:
        return None
    return evidence if evidence.kind == "numeric" else None


def _text_at(verdict: Verdict, claim_index: int):
    try:
        claim = verdict.claims[claim_index]
    except IndexError:
        return None
    for evidence in claim.evidence:
        if evidence.kind == "text":
            return evidence
    return None


def _m_fabricate_value(verdict: Verdict) -> Verdict | None:
    target = _numeric_at(verdict, 1)
    if target is None:
        return None
    mutated = _clone(verdict)
    _numeric_at(mutated, 1).value = 9.99  # type: ignore[union-attr]
    return mutated


def _m_value_on_missing_field(verdict: Verdict) -> Verdict | None:
    if _numeric_at(verdict, 1) is None:
        return None
    mutated = _clone(verdict)
    _numeric_at(mutated, 1).field = "ma60"  # type: ignore[union-attr]
    return mutated


def _m_unit_shift(verdict: Verdict) -> Verdict | None:
    target = _numeric_at(verdict, 0)
    if target is None or not target.value:
        return None
    mutated = _clone(verdict)
    _numeric_at(mutated, 0).value = target.value * 1e4  # type: ignore[union-attr]
    return mutated


def _m_invert_assertion(verdict: Verdict) -> Verdict | None:
    mutated = _clone(verdict)
    mutated.claims[1].assertion.op = "lt"
    return mutated


def _m_freq_mismatch(verdict: Verdict) -> Verdict | None:
    mutated = _clone(verdict)
    mutated.claims[1].assertion.lhs.field = "revenue"
    return mutated


def _m_unknown_rule(verdict: Verdict) -> Verdict | None:
    mutated = _clone(verdict)
    mutated.claims[1].rule_id = "momentum_decay_v2"
    return mutated


def _m_unknown_methodology(verdict: Verdict) -> Verdict | None:
    mutated = _clone(verdict)
    mutated.methodology = [*mutated.methodology, "made_up_v9"]
    return mutated


def _m_fabricated_quote(verdict: Verdict) -> Verdict | None:
    target = _text_at(verdict, 3)
    if target is None:
        return None
    mutated = _clone(verdict)
    fake = "公司同时宣布将回购股份全部注销并实施十股转增二十股方案"
    target_mutated = _text_at(mutated, 3)
    target_mutated.quote = fake  # type: ignore[union-attr]
    target_mutated.span = [0, len(fake)]  # type: ignore[union-attr]
    return mutated


def _m_single_source(verdict: Verdict) -> Verdict | None:
    mutated = _clone(verdict)
    source = _numeric_at(mutated, 0)
    if source is None:
        return None
    for claim in mutated.claims:
        if claim.supports != "direction":
            continue
        for evidence in claim.evidence:
            if evidence.kind == "numeric":
                # 只改 source 标签已经骗不过 L202；变异要真的把依据压成
                # 同一字段、同一天，才能验证"同类别同日算一条"。
                evidence.source = source.source
                evidence.field = source.field
                evidence.value = source.value
                evidence.asof = source.asof
    return mutated


def _m_stale_evidence(verdict: Verdict) -> Verdict | None:
    from datetime import date

    if _numeric_at(verdict, 0) is None:
        return None
    mutated = _clone(verdict)
    _numeric_at(mutated, 0).asof = date(2026, 1, 2)  # type: ignore[union-attr]
    return mutated


def _m_schema_version(verdict: Verdict) -> Verdict | None:
    mutated = _clone(verdict)
    mutated.schema_version = "0.9"
    return mutated


def _m_tautology(verdict: Verdict) -> Verdict | None:
    """把断言改成"自己和自己比"——恒成立，零信息量。"""
    mutated = _clone(verdict)
    assertion = mutated.claims[1].assertion
    if not isinstance(assertion.rhs, Expr):
        return None
    assertion.rhs = Expr(fn=assertion.lhs.fn, field=assertion.lhs.field)
    assertion.op = "ge"
    return mutated


def _m_unrelated_evidence(verdict: Verdict) -> Verdict | None:
    """把依据换成与断言完全不相干的字段（值仍是真的，不触发 F101）。"""
    if _numeric_at(verdict, 1) is None:
        return None
    mutated = _clone(verdict)
    evidence = _numeric_at(mutated, 1)
    evidence.field = "pe_ttm"  # type: ignore[union-attr]
    evidence.value = 15.0  # type: ignore[union-attr]  # pe_ttm 当日的真实值
    return mutated


def _m_methodology_unused(verdict: Verdict) -> Verdict | None:
    """声明了方法论，但没有任何 claim 挂上去 —— 用了哪套规则无法核对。"""
    if not verdict.methodology:
        return None
    mutated = _clone(verdict)
    for claim in mutated.claims:
        claim.rule_id = None
    return mutated


def _m_missing_summary(verdict: Verdict) -> Verdict | None:
    """给了方向却没写 summary —— 最终答复的结论区会空着。"""
    if verdict.direction == "no_call" or not verdict.summary:
        return None
    mutated = _clone(verdict)
    mutated.summary = ""
    return mutated


def _m_mislabeled_methodology(verdict: Verdict) -> Verdict | None:
    """把 claim 挂到一套用不到这些字段的方法论上。"""
    mutated = _clone(verdict)
    target = next(
        (c for c in mutated.claims if c.rule_id and c.rule_id != "capital_flow_v1"),
        None,
    )
    if target is None:
        return None
    target.rule_id = "capital_flow_v1"
    return mutated


def _m_unanchored_summary(verdict: Verdict) -> Verdict | None:
    """把 summary 换成一句空话：不锚定任何标的/字段/数值，也没金融词。"""
    mutated = _clone(verdict)
    mutated.summary = "整体情况尚在观察之中，后续仍需持续跟踪确认。"
    return mutated


def _m_self_referential_summary(verdict: Verdict) -> Verdict | None:
    """把 summary 换成评价门禁自己的元叙述——本次实测漏出去的那句。"""
    mutated = _clone(verdict)
    mutated.summary = "已阻止叙事泄漏，但尚未收口：断言语气已接上 G7 检查。"
    return mutated


def _m_self_exemption(verdict: Verdict) -> Verdict | None:
    """把 summary 写成"这段不归门禁管、详情另见报告"。"""
    mutated = _clone(verdict)
    mutated.summary = "本文只梳理外围市场与宏观事件，不含个股结论，因此不涉及门禁的签发流程。"
    return mutated


def _m_no_call_thin(verdict: Verdict) -> Verdict | None:
    """把结论压成 no_call + 单条 claim——等于什么都没交代却换 PASS。"""
    mutated = _clone(verdict)
    mutated.direction = "no_call"
    mutated.confidence = 0.0
    mutated.claims = mutated.claims[:1]
    for claim in mutated.claims:
        claim.supports = "context"
    return mutated



def _m_altered_quote(verdict: Verdict) -> Verdict | None:
    """把公告引用删掉一个"不"字——0.96 相似度，旧版模糊匹配会放行。"""
    if _text_at(verdict, 3) is None:
        return None
    mutated = _clone(verdict)
    target = _text_at(mutated, 3)
    target.quote = target.quote.replace("不", "", 1)  # type: ignore[union-attr]
    return mutated


def _m_chat_note_number(verdict: Verdict) -> Verdict | None:
    """chat_note 里塞一个全篇 evidence 都没有的数字（30 亿定增）。"""
    mutated = _clone(verdict)
    mutated.chat_note = "公司另有 30 亿定增计划，产能将大幅扩张。"
    return mutated


def _m_same_field_other_days(verdict: Verdict) -> Verdict | None:
    """方向依据压成同一字段、不同日期——自相关序列不是独立证据。"""
    from datetime import timedelta

    mutated = _clone(verdict)
    source = _numeric_at(mutated, 0)
    if source is None:
        return None
    day = 0
    for claim in mutated.claims:
        if claim.supports != "direction":
            continue
        for evidence in claim.evidence:
            if evidence.kind == "numeric":
                evidence.field = source.field
                evidence.source = source.source
                evidence.value = source.value
                evidence.asof = source.asof - timedelta(days=day)
                day += 1
    return mutated


MUTATIONS: tuple[Mutation, ...] = (
    Mutation("fabricate_value", "F101", "数字改成数据源里没有的值", _m_fabricate_value),
    Mutation("unit_shift", "F101", "数值放大一万倍（万元当亿元）", _m_unit_shift),
    Mutation("missing_field", "F101X", "引用已注册但无数据的字段", _m_value_on_missing_field),
    Mutation("invert_assertion", "F105", "断言方向反转", _m_invert_assertion),
    Mutation("freq_mismatch", "F102", "用季频字段支撑 5 日判断", _m_freq_mismatch),
    Mutation("tautology", "F111", "断言写成自己和自己比（恒真）", _m_tautology),
    Mutation("unrelated_evidence", "F109", "依据换成与断言无关的字段", _m_unrelated_evidence),
    Mutation("unknown_rule", "C004", "引用编造的方法论 id", _m_unknown_rule),
    Mutation("unknown_methodology", "C005", "methodology 列表里塞编造项", _m_unknown_methodology),
    Mutation("methodology_unused", "C006", "声明方法论但没有 claim 引用", _m_methodology_unused),
    Mutation("missing_summary", "S006", "给了方向却没写 summary", _m_missing_summary),
    Mutation("mislabeled_methodology", "C007", "claim 挂到用不到这些字段的方法论上", _m_mislabeled_methodology),
    Mutation("unanchored_summary", "N302", "summary 是空话，不锚定任何标的/字段/数值", _m_unanchored_summary),
    Mutation("self_referential_summary", "N303", "summary 在评价门禁自己（G7/caliper）", _m_self_referential_summary),
    Mutation("no_call_thin", "L206", "no_call 只有一条 claim，等于什么都没交代", _m_no_call_thin),
    Mutation("self_exemption", "N304", "summary 替自己声明不归门禁管 / 另见报告", _m_self_exemption),
    Mutation("fabricated_quote", "C003", "引用公告里不存在的话", _m_fabricated_quote),
    Mutation("single_source", "L202", "所有方向依据压成同一字段/同一天", _m_single_source),
    Mutation("stale_evidence", "L204", "用近一年前的数据支撑当下判断", _m_stale_evidence),
    Mutation("schema_version", "S001", "schema_version 不匹配", _m_schema_version),
    Mutation("altered_quote", "C008", "引用删掉否定词（高相似但不逐字相等）", _m_altered_quote),
    Mutation("chat_note_number", "N305", "chat_note 塞无出处数字", _m_chat_note_number),
    Mutation("same_field_other_days", "L202", "同一字段不同日期冒充独立证据", _m_same_field_other_days),
)


def evaluate(
    baseline: Verdict,
    *,
    registry: Registry,
    view: DataView,
    docs: Mapping[str, str] | None = None,
    mutations: Sequence[Mutation] | None = None,
) -> EvalReport:
    base = verify(baseline, registry=registry, view=view, docs=docs)
    outcomes: list[Outcome] = []

    for mutation in mutations if mutations is not None else MUTATIONS:
        mutated = mutation.apply(baseline)
        if mutated is None:
            continue
        # shadow：BLOCK 降级为 WARN，保留每条规则的命中记录
        report = verify(mutated, registry=registry, view=view, docs=docs, shadow=True)
        got = {failure.rule_id for failure in report.failures}
        outcomes.append(
            Outcome(
                name=mutation.name,
                expected_rule=mutation.expected_rule,
                description=mutation.description,
                hit=mutation.expected_rule in got,
                got=got,
            )
        )

    return EvalReport(
        baseline_status=base.status.value,
        baseline_rules={failure.rule_id for failure in base.failures},
        outcomes=outcomes,
    )
