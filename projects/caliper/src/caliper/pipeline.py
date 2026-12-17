"""闸门编排。

线性串联，但不是短路：默认闸之间没有数据依赖，任何一道出现 ``BLOCK`` 都要继续跑完
其余闸。早期版本"首个 BLOCK 即 break"会让后面的 claim 完全没过引用/逻辑/叙事闸，
却仍以 ``surviving`` 身份进入 DEGRADED 和"已校验事实"——等于给未检查的 claim 盖了章。

三种出口：

* ``PASS``      全部通过
* ``DEGRADED``  部分 claim 不可信 → 保留事实，方向归零，不输出方向性结论
* ``REFUSED``   核心崩塌（全局性失败或没有一条 claim 幸存）→ 不输出分析
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Mapping, Sequence

from .expr import DataView, check_assertion
from .gates.anchor import AnchorGate
from .gates.base import Gate, GateContext, GateFailure, GateResult, RuleId, downgrade_if_shadow
from .gates.citation import CitationGate, normalize_spans
from .gates.data_receipt import DataReceiptGate
from .gates.logic import LogicGate
from .gates.narrative import NarrativeGate
from .gates.numeric import NumericGate
from .gates.structure import StructureGate
from .pointers import materialize_pointers
from .registry import Registry, parse_horizon
from .schema import Verdict


class Status(str, Enum):
    PASS = "PASS"
    DEGRADED = "DEGRADED"
    REFUSED = "REFUSED"


DEFAULT_GATES: tuple[Gate, ...] = (
    DataReceiptGate(),
    StructureGate(),
    NumericGate(),
    CitationGate(),
    LogicGate(),
    NarrativeGate(),
    AnchorGate(),
)


@dataclass
class Report:
    status: Status
    verdict: Verdict
    results: list[GateResult]
    horizon_days: int
    #: 自愈记录（目前只有引用坐标修正）
    patches: list[str] = field(default_factory=list)
    #: 每条 claim 断言的求值快照，供 render 生成「已校验事实」
    assertions: list[dict] = field(default_factory=list)
    #: 是否是 shadow 运行；shadow 报告不能用于发布/签收据
    shadow: bool = False
    #: 有效 verdict 的 claim 在原始 verdict 里的下标；DEGRADED 裁剪后用它回溯失败项
    claim_map: list[int] = field(default_factory=list)
    #: 原始 claim 总数（DEGRADED 会丢掉部分 claim）
    original_claim_count: int = 0
    #: pointer 模式的物化副本（value/quote 由数据生成）。报告正文与收据保留
    #: 原始指针形态；渲染依据数值时用这份副本。literal 模式为 None。
    materialized: Verdict | None = None

    @property
    def failures(self) -> list[GateFailure]:
        """所有失败，含 WARN。"""
        return [failure for result in self.results for failure in result.failures]

    @property
    def blocked(self) -> list[GateFailure]:
        """只有 BLOCK 级的失败。"""
        return [failure for result in self.results for failure in result.blocked]

    def summary(self) -> str:
        head = f"{self.status.value} · horizon={self.horizon_days} 交易日"
        if self.patches:
            head += f" · 自愈 {len(self.patches)} 处"
        if not self.failures:
            return head + " · 无问题"
        lines = [head]
        for failure in self.failures:
            marker = "BLOCK" if failure.severity.value == "block" else "WARN "
            where = f"claim[{failure.claim_idx}]" if failure.claim_idx is not None else "全局"
            lines.append(f"  {marker} {failure.rule_id} {where} {failure.field}")
            lines.append(f"        {failure.hint}")
        return "\n".join(lines)


def _assertion_snapshots(verdict: Verdict, view: DataView | None) -> list[dict]:
    if view is None:
        return []
    snapshots: list[dict] = []
    for index, claim in enumerate(verdict.claims):
        try:
            ok, detail = check_assertion(claim.assertion, view, verdict.asof)
        except Exception:
            continue
        snapshots.append({"claim_idx": index, "ok": ok, **detail})
    return snapshots


def verify(
    verdict: Verdict,
    *,
    registry: Registry,
    view: DataView | None = None,
    docs: Mapping[str, str] | None = None,
    meta: Mapping[str, object] | None = None,
    shadow: bool = False,
    gates: Sequence[Gate] | None = None,
    extra_gates: Sequence[Gate] | None = None,
    normalize: bool = True,
) -> Report:
    """跑完所有闸门，返回报告。

    ``shadow=True`` 时所有 BLOCK 降级为 WARN，用于上线前观察误杀率。
    ``meta`` 是数据包的 ``meta``（symbol/asof/source 等）；G1 用它做标的一致性校验。

    ``extra_gates`` 用于注入需要外部依赖的闸（如 ``SemanticGate``），
    它们排在默认四道之后 —— 前面的确定性校验不过，语义判定没有意义。

    ``normalize=True`` 时会先把"坐标错位但内容存在"的引用修正到位。
    只改 span 不改内容；找不到的内容原样保留，交给 G3 拦截。
    """
    docs_map = dict(docs or {})
    patches: list[str] = []
    if normalize:
        verdict, patches = normalize_spans(verdict, docs_map)

    # pointer 模式：数值/引文由程序物化，模型只给了坐标。
    # 物化副本交给全部闸门照常复算（防御纵深）；报告正文保留原始指针形态。
    materialized: Verdict | None = None
    g0: GateResult | None = None
    gating_verdict = verdict
    if verdict.evidence_mode == "pointer":
        if view is None:
            raise ValueError(
                "pointer 模式必须提供 view：数值要按 field+asof 从数据包物化，"
                "没有数据源就没有事实"
            )
        materialized, mat_patches, g0 = materialize_pointers(verdict, view, docs_map)
        patches.extend(mat_patches)
        gating_verdict = materialized

    try:
        horizon_days = parse_horizon(verdict.horizon)
    except ValueError:
        # G1 会据此报 S002；这里给个占位值以免下游崩溃
        horizon_days = 5

    ctx = GateContext(
        verdict=gating_verdict,
        registry=registry,
        view=view,
        docs=docs_map,
        meta=dict(meta or {}),
        horizon_days=horizon_days,
        shadow=shadow,
    )

    # 注意不能用 `gates or DEFAULT_GATES` —— 空列表是 falsy，
    # 想表达"不用任何默认闸"时反而会把四道全启用。
    chain: list[Gate] = list(DEFAULT_GATES if gates is None else gates)
    if extra_gates:
        chain.extend(extra_gates)

    # 空链不是"宽松模式"，是"没有门禁"。静默跑零个闸得到 PASS，比误杀更危险：
    # 误杀会被投诉，静默失效不会。
    if not chain:
        raise ValueError(
            "闸门链为空：verify(gates=[]) 会让所有校验被跳过并直接返回 PASS。"
            "要跳过校验，请根本不要调用 verify —— 不要用空链伪装成已校验。"
        )

    results: list[GateResult] = []
    if g0 is not None:
        results.append(downgrade_if_shadow(g0, ctx))
    for gate in chain:
        # 不短路：每条 claim 必须在**所有**闸上留下判定记录，才能进入"已校验"集合。
        # 闸与闸之间没有数据依赖；BLOCK 只影响最终状态，不影响后续闸的输入。
        results.append(downgrade_if_shadow(gate.check(ctx), ctx))

    blocked = [failure for result in results for failure in result.blocked]
    if not blocked:
        return Report(
            Status.PASS,
            verdict,
            results,
            horizon_days,
            patches,
            _assertion_snapshots(gating_verdict, view),
            shadow=shadow,
            claim_map=list(range(len(verdict.claims))),
            original_claim_count=len(verdict.claims),
            materialized=materialized,
        )

    failed_indices = {f.claim_idx for f in blocked if f.claim_idx is not None}
    # 只有 fatal 失败才拒绝整份结论。"证据不足"这类整体性问题应当降级而非拒答。
    fatal = any(f.fatal for f in blocked)
    surviving_indices = [i for i in range(len(verdict.claims)) if i not in failed_indices]
    surviving = [verdict.claims[i] for i in surviving_indices]

    if fatal or not surviving:
        return Report(
            Status.REFUSED,
            verdict,
            results,
            horizon_days,
            patches,
            shadow=shadow,
            claim_map=list(range(len(verdict.claims))),
            original_claim_count=len(verdict.claims),
            materialized=materialized,
        )

    degraded_update = {
        "direction": "no_call",
        "confidence": 0.0,
        "claims": surviving,
        # 降级产物不能再携带方向性叙事：direction=no_call 但 summary 看多，
        # publish 出去的 verdict.json 会自相矛盾，读者只会记住 summary。
        "summary": "",
        # 交易计划是方向性执行内容（买入区间/止损/目标）。方向已归零却保留
        # plan，等于借"不给方向"的章交付做多指令——必须一并剔除。
        "plan": None,
        # chat_note 因无出处数字被拦（N305）时，降级产物必须剔除它——
        # 否则编造的数字仍会随「本回合实际回答」原样交付。
        **({"chat_note": ""} if any(
            f.rule_id == RuleId.CHAT_NOTE_NUMBER for f in blocked) else {}),
    }
    degraded = verdict.model_copy(update=degraded_update)
    degraded_mat = None
    if materialized is not None:
        degraded_mat = materialized.model_copy(
            update={**degraded_update,
                    "claims": [materialized.claims[i] for i in surviving_indices]}
        )
    return Report(
        Status.DEGRADED,
        degraded,
        results,
        horizon_days,
        patches,
        _assertion_snapshots(degraded_mat or degraded, view),
        shadow=shadow,
        claim_map=surviving_indices,
        original_claim_count=len(verdict.claims),
        materialized=degraded_mat,
    )
