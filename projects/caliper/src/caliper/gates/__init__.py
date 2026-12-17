"""四道闸。

每个 gate 是一个类，实现 :class:`caliper.gates.base.Gate` 协议：

    class XxxGate:
        name = "G2"
        def check(self, ctx: GateContext) -> GateResult: ...

``ctx`` 里带齐了 verdict / registry / view / docs / horizon_days / shadow，
不读全局状态，方便单测时直接构造。

GateResult 里的每条失败必须带：

    rule_id   规则 ID（见下）
    claim_idx 定位到第几条 claim，便于定向修复；None 表示作用于整份结论
    field     字段路径，如 "assertion.lhs.window"
    expected  期望值 / 期望口径
    actual    实际值
    severity  BLOCK | WARN
    fatal     整份结论不可用（只有 S002 用）
    hint      回灌给模型的修复指引

规则 ID 分配：

    S0xx  structure   结构
    F1xx  numeric     事实（取值 / 口径 / 求值 / 符号）
    C0xx  citation    引用
    L2xx  logic       逻辑

severity=BLOCK 会中断后续闸 —— 后面的闸依赖前面的结论成立。
"""

from .base import (
    Gate,
    GateContext,
    GateFailure,
    GateResult,
    RuleId,
    Severity,
    downgrade_if_shadow,
)
from .citation import CitationGate
from .data_receipt import DataReceiptGate
from .logic import LogicGate
from .numeric import NumericGate
from .provenance import ProvenanceGate
from .structure import StructureGate

__all__ = [
    "CitationGate",
    "DataReceiptGate",
    "Gate",
    "GateContext",
    "GateFailure",
    "GateResult",
    "LogicGate",
    "NumericGate",
    "ProvenanceGate",
    "RuleId",
    "Severity",
    "StructureGate",
    "downgrade_if_shadow",
]
