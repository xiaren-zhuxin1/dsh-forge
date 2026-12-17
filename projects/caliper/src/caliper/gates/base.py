"""闸门基元：结果、失败、上下文、severity。

设计约定：

* 每个 :class:`GateFailure` 必须能定位到 **(claim 下标, 字段路径)**，
  否则修复阶段没法只重写那一条。
* ``hint`` 是给模型看的修复指引，会被原样回灌进 repair prompt。
  写"不通过"没有用，要写"字段 X 声明为万元，实际以亿元存储，请统一"。
* ``BLOCK`` 会中断后续闸 —— 后面的闸依赖前面的结论成立。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Mapping, Protocol

from ..expr import DataView
from ..registry import Registry
from ..schema import Verdict


class Severity(str, Enum):
    BLOCK = "block"
    WARN = "warn"


class RuleId:
    """规则 ID 常量。

    编码约定：``S`` 结构、``F`` 事实、``C`` 引用、``L`` 逻辑。
    改动规则语义时必须同时改 ID 后缀，否则历史日志无法区分。
    """

    # G1 结构
    SCHEMA_VERSION = "S001"
    HORIZON = "S002"
    CLAIMS = "S003"
    EVIDENCE = "S004"
    CONFIDENCE_DENSITY = "S005"
    SUMMARY = "S006"
    #: 标的缺失/非法，或与数据包 meta.symbol 不一致。
    SYMBOL = "S007"

    # G2 事实
    VALUE = "F101"
    VALUE_MISSING = "F101X"
    FREQUENCY = "F102"
    UNIT = "F103"
    ACCUMULATION = "F104"
    ASSERTION = "F105"
    EVAL_ERROR = "F106"
    FIELD_UNKNOWN = "F107"
    SIGN = "F108"
    EVIDENCE_MISMATCH = "F109"
    ASOF_NOT_TRADING = "F110"
    TAUTOLOGY = "F111"
    #: 数据包声明未复权（meta.adjust="none"）却做跨日变化率比较。
    #: 除权日附近 pct 会失真；无复权因子时无法定位除权日，只能警示。
    UNADJUSTED_PCT = "F112"
    #: **已验证的数据收据**证实未复权且无复权因子，仍做跨日 pct → BLOCK。
    #: 与 F112 的区别：F112 是"未声明复权口径"的警示（怀疑），
    #: F113 是"收据证实无法复权"的拒绝（确知）。缺 adj_factor 拒开 pct 断言。
    UNADJUSTED_PCT_BLOCK = "F113"

    # G9 数据收据（开闸前先验数据来源/时点/本体指纹/复权口径）
    #: 数据包没有数据收据：来源与时点未被独立证明。WARN（兼容存量数据）。
    DATA_RECEIPT_MISSING = "D800"
    #: 有收据但没有密钥可验——无法验证等于无法信任。fatal。
    DATA_RECEIPT_NO_KEY = "D801"
    #: 收据 HMAC 无效（被改动或密钥不对）。fatal。
    DATA_RECEIPT_HMAC = "D802"
    #: 收据版本不支持。fatal。
    DATA_RECEIPT_VERSION = "D803"
    #: 收据签的本体指纹与眼前数据不符——签的不是这份数据。fatal。
    DATA_RECEIPT_DIGEST = "D804"
    #: 收据标的与结论/数据包标的不一致。fatal。
    DATA_RECEIPT_SYMBOL = "D805"

    # G3 引用
    DOC_MISSING = "C002"
    SPAN_MISMATCH = "C003"
    RULE_UNKNOWN = "C004"
    METHOD_UNKNOWN = "C005"
    METHOD_UNUSED = "C006"
    METHOD_INPUT_MISMATCH = "C007"
    #: quote 与原文不逐字相等（高相似但被增删改字，如删掉否定词）。
    #: 与 C003"找不到"分开：这是"改写了原文"，性质更严重，必须 BLOCK。
    QUOTE_ALTERED = "C008"

    # G4 逻辑
    INDEPENDENCE = "L202"
    STALENESS = "L204"
    INVALIDATION = "L205"
    #: no_call 结论只有孤零零一条 context claim——等于什么都没交代。
    NO_CALL_THIN = "L206"
    #: 交易计划价位排序不自洽（止损 ≥ 买区 或 目标 ≤ 买区 或 买区高低倒挂）。
    #: 价位写反会直接变成错误下单指令，必须 BLOCK。
    PLAN_ORDER = "L207"
    #: 文本里自称的赔付比（如"盈亏比 1:3"）与 plan 三个价位算出的实际值不符。
    #: 模型口算错误会把真实赔率说高或说低，属事实错误 → BLOCK。
    PLAN_RR_MISMATCH = "L208"
    #: 交易计划与结论方向矛盾：no_call（不给方向）或 bearish 却带多头买入计划。
    #: 买入计划本身就是方向性内容，不能借"不给方向"的章交付 → fatal。
    PLAN_DIRECTION = "L209"
    #: 文本自称赔付比但没有提供 plan，门禁无法复算 → WARN，推动结构化。
    RR_UNVERIFIABLE = "L210"

    # G6 数字溯源（来自 financial-gate）
    PROVENANCE = "P101"

    # G7 叙事闸（无需模型，纯词表 + 依据检查）
    #: summary / invalidation 里出现断言语气，却拿不到任何依据。
    UNSUPPORTED_NARRATIVE = "N301"

    # G8 标的锚定闸（无需模型，纯确定性检查）
    #: summary 没有锚定到任何标的/字段/数值——在讲工具自己或纯空话。
    UNANCHORED_SUMMARY = "N302"
    #: summary 命中自指词（caliper/门禁/收据/verdict……），在评价工具而非市场。
    SELF_REFERENTIAL_SUMMARY = "N303"
    #: summary 替自己声明"这段不归门禁管 / 另有报告"，把分析搬出门禁视野。
    SELF_EXEMPTION = "N304"
    #: chat_note 里的数字在全篇 evidence / 断言结果里找不到出处。
    #: chat_note 会进入最终答复的隔离区，编造数字是事实错误而非修辞 → BLOCK。
    CHAT_NOTE_NUMBER = "N305"

    # G5 语义（需要模型）
    DIRECTION_CONFLICT = "L201"
    COUNTERARGUMENT = "L203"


@dataclass(frozen=True)
class GateFailure:
    rule_id: str
    gate: str
    claim_idx: int | None
    field: str
    expected: str
    actual: str
    hint: str
    severity: Severity = Severity.BLOCK
    #: 致命失败：整份结论不可用，直接 REFUSED，而不是降级。
    #: 只有"无法判定结论是否可用"的情况才设 True（如 horizon 无法解析）。
    #: "证据不足"不是致命 —— 那该降级并保留事实，不是拒绝回答。
    fatal: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "rule_id": self.rule_id,
            "gate": self.gate,
            "claim_idx": self.claim_idx,
            "field": self.field,
            "expected": self.expected,
            "actual": self.actual,
            "hint": self.hint,
            "severity": self.severity.value,
            "fatal": self.fatal,
        }


@dataclass
class GateResult:
    gate: str
    failures: list[GateFailure] = field(default_factory=list)
    checked: int = 0

    @property
    def blocked(self) -> list[GateFailure]:
        return [f for f in self.failures if f.severity is Severity.BLOCK]

    @property
    def passed(self) -> bool:
        return not self.blocked

    def fail(self, **kwargs: Any) -> GateFailure:
        failure = GateFailure(gate=self.gate, **kwargs)
        self.failures.append(failure)
        return failure


@dataclass
class GateContext:
    """闸门运行所需的一切外部输入。显式传入，不用全局状态。"""

    verdict: Verdict
    registry: Registry
    view: DataView | None = None
    docs: Mapping[str, str] = field(default_factory=dict)
    #: 数据包 meta（symbol/asof/source/adjust 等），用于标的与口径的一致性校验
    meta: Mapping[str, object] = field(default_factory=dict)
    horizon_days: int = 5
    #: shadow 模式下所有 BLOCK 降级为 WARN，只记录不拦截
    shadow: bool = False


class Gate(Protocol):
    name: str

    def check(self, ctx: GateContext) -> GateResult: ...


def downgrade_if_shadow(
    result: GateResult, ctx: GateContext
) -> GateResult:
    """shadow 模式：把 BLOCK 改成 WARN，让链路继续跑通但留下记录。"""
    if not ctx.shadow:
        return result
    result.failures = [
        GateFailure(
            rule_id=f.rule_id,
            gate=f.gate,
            claim_idx=f.claim_idx,
            field=f.field,
            expected=f.expected,
            actual=f.actual,
            hint=f.hint,
            severity=Severity.WARN,
            fatal=f.fatal,
        )
        for f in result.failures
    ]
    return result
