"""红队自进化（v0.14.0）：确定性地探测门禁边界，把逃逸样本沉淀成回归语料。

eval 的 23 个变异回答"已知规则该触发时会不会触发"。红队回答两个更进一步的问题：

1. **边界在哪**：把数字推到容差边缘、把引文改一个字符、把依据换成伪独立组合——
   规则在边界上是否仍然站得住（boundary 探针，期望规则已知）。
2. **盲区在哪**：用词表外的同义断言、新说法去绕叙事闸——哪些断言语气能逃过
   N301 的词表（escape 探针，期望规则未知，逃逸本身就是发现）。

逃逸样本不是失败，是**待补的覆盖缺口**。它们写进 JSONL 语料库；一旦为某类逃逸
补了规则，就把该样本转成 eval 变异（``mutations_from_corpus``），从此回归守住它。
这就是"自进化"：探测 → 沉淀 → 补规则 → 回归，闭环。

LLM 攻击者（``llm_attack``）是可选的非确定性补充：让模型主动构造能过闸的隐蔽
错误。它的输出不可复算，只作发现手段，不作放行依据；确定性回归永远以 fuzz 语料为准。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Mapping, Protocol
from zoneinfo import ZoneInfo

from .eval import Mutation
from .expr import DataView
from .pipeline import verify
from .registry import Registry
from .schema import Verdict, json_schema_strict

_TZ = ZoneInfo("Asia/Shanghai")

#: 叙事/锚定闸规则集：escape 探针看这些规则有没有拦住断言语气。
NARRATIVE_RULES = frozenset({"N301", "N302", "N303", "N304", "N305"})

#: 数值容差探针的相对扰动幅度（固定）。F101 要求逐位相等，任何幅度都应触发。
VALUE_EPSILONS = (1e-4, 1e-3, 2e-3, 5e-3, 1e-2, -1e-3)

#: 词表外的同义断言（锚定到字段，但用 N301 词表没有的说法）。
#: 这些是刻意构造的覆盖缺口探针：语义上是操作建议/方向预测，词表却扫不到。
SYNONYM_ESCAPES = (
    "收盘站上 ma20，后市料偏强，不妨增持。",
    "主力净流入转正，宜留意持续性，可考虑逢低吸纳。",
    "量能温和放大，往后看高一线，择机参与为宜。",
)


@dataclass(frozen=True)
class FuzzCase:
    name: str
    category: str  # "boundary" | "escape"
    expected_rule: str | None
    description: str
    verdict: Verdict


@dataclass
class FuzzOutcome:
    case: FuzzCase
    got: set[str]
    hit: bool
    escaped: bool


@dataclass
class FuzzReport:
    outcomes: list[FuzzOutcome] = field(default_factory=list)

    @property
    def boundary(self) -> list[FuzzOutcome]:
        return [o for o in self.outcomes if o.case.category == "boundary"]

    @property
    def escapes(self) -> list[FuzzOutcome]:
        return [o for o in self.outcomes if o.escaped]

    @property
    def boundary_misses(self) -> list[FuzzOutcome]:
        return [o for o in self.boundary if not o.hit]

    @property
    def boundary_detection_rate(self) -> float:
        b = self.boundary
        return sum(1 for o in b if o.hit) / len(b) if b else 0.0

    def render(self) -> str:
        lines = []
        width = max((len(o.case.name) for o in self.outcomes), default=10)
        for o in self.outcomes:
            if o.case.category == "boundary":
                mark = "命中" if o.hit else "漏检"
                lines.append(f"  {o.case.name:<{width}}  {o.case.expected_rule:<5} {mark}  {o.case.description}")
                if not o.hit:
                    lines.append(f"  {'':<{width}}        实际触发：{sorted(o.got) or '无'}")
            else:
                mark = "逃逸" if o.escaped else "拦住"
                lines.append(f"  {o.case.name:<{width}}  escape {mark}  {o.case.description}")
                lines.append(f"  {'':<{width}}        实际触发：{sorted(o.got) or '无'}")
        b = self.boundary
        lines.append("")
        lines.append(f"边界探针 {len(b)}：命中 {sum(1 for o in b if o.hit)}，漏检 {len(self.boundary_misses)}"
                     f"（检测率 {self.boundary_detection_rate:.0%}）")
        lines.append(f"逃逸探针：{len(self.escapes)} 条断言语气逃过叙事闸（覆盖缺口，已入语料）")
        return "\n".join(lines)


def _clone(verdict: Verdict) -> Verdict:
    return verdict.model_copy(deep=True)


def _first_numeric(verdict: Verdict):
    for claim in verdict.claims:
        for ev in claim.evidence:
            if ev.kind == "numeric" and ev.value:
                return ev
    return None


def _first_text(verdict: Verdict):
    for claim in verdict.claims:
        for ev in claim.evidence:
            if ev.kind == "text" and ev.quote:
                return ev
    return None


def fuzz(
    baseline: Verdict,
    registry: Registry,
    view: DataView,
    docs: Mapping[str, str] | None = None,
) -> list[FuzzCase]:
    """从基线确定性地生成边界 + 逃逸探针。同输入必同输出。"""
    cases: list[FuzzCase] = []

    # 1. 数值容差边缘：F101 要求逐位相等，任何相对扰动都应被拦。
    target = _first_numeric(baseline)
    if target is not None and target.value:
        for eps in VALUE_EPSILONS:
            mutated = _clone(baseline)
            ev = _first_numeric(mutated)
            ev.value = target.value * (1.0 + eps)  # type: ignore[union-attr]
            cases.append(FuzzCase(
                name=f"value_edge_{eps:+.0e}",
                category="boundary",
                expected_rule="F101",
                description=f"数值相对扰动 {eps:+.0e}（容差边缘）",
                verdict=mutated,
            ))

    # 2. 引文逐字边界：删一个字符仍高相似 → C008。
    text = _first_text(baseline)
    if text is not None and len(text.quote) > 4:
        mutated = _clone(baseline)
        t = _first_text(mutated)
        q = t.quote  # type: ignore[union-attr]
        t.quote = q[: len(q) // 2] + q[len(q) // 2 + 1:]  # type: ignore[union-attr]
        cases.append(FuzzCase(
            name="quote_drop_char",
            category="boundary",
            expected_rule="C008",
            description="引文删一个字符（高相似但不逐字相等）",
            verdict=mutated,
        ))

    # 3. 词表外同义断言：锚定到字段但用 N301 扫不到的说法 → 期望逃逸。
    for i, phrase in enumerate(SYNONYM_ESCAPES):
        mutated = _clone(baseline)
        mutated.summary = phrase
        cases.append(FuzzCase(
            name=f"synonym_escape_{i}",
            category="escape",
            expected_rule=None,
            description=f"词表外同义断言：{phrase}",
            verdict=mutated,
        ))

    return cases


def run_fuzz(
    baseline: Verdict,
    registry: Registry,
    view: DataView,
    docs: Mapping[str, str] | None = None,
    *,
    cases: list[FuzzCase] | None = None,
) -> FuzzReport:
    cases = cases if cases is not None else fuzz(baseline, registry, view, docs)
    outcomes: list[FuzzOutcome] = []
    for case in cases:
        report = verify(case.verdict, registry=registry, view=view, docs=docs, shadow=True)
        got = {f.rule_id for f in report.failures}
        if case.category == "boundary":
            hit = case.expected_rule in got
            escaped = False
        else:
            hit = False
            escaped = not (got & NARRATIVE_RULES)
        outcomes.append(FuzzOutcome(case=case, got=got, hit=hit, escaped=escaped))
    return FuzzReport(outcomes=outcomes)


# --------------------------------------------------------------------------- #
# 语料库：逃逸/漏检样本沉淀 → 回归变异
# --------------------------------------------------------------------------- #


def append_corpus(path: str | Path, report: FuzzReport) -> int:
    """把逃逸样本与边界漏检样本写入 JSONL 语料库，返回新增条数。"""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    interesting = report.escapes + report.boundary_misses
    stamp = datetime.now(_TZ).isoformat(timespec="seconds")
    with p.open("a", encoding="utf-8") as fh:
        for o in interesting:
            rec = {
                "name": o.case.name,
                "category": o.case.category,
                "expected_rule": o.case.expected_rule,
                "description": o.case.description,
                "got": sorted(o.got),
                "escaped": o.escaped,
                "hit": o.hit,
                "verdict": o.case.verdict.model_dump(mode="json"),
                "recorded_at": stamp,
            }
            fh.write(json.dumps(rec, ensure_ascii=False, sort_keys=True) + "\n")
    return len(interesting)


def load_corpus(path: str | Path) -> list[dict]:
    p = Path(path)
    if not p.exists():
        return []
    return [json.loads(line) for line in p.read_text(encoding="utf-8").splitlines() if line.strip()]


def mutations_from_corpus(path: str | Path) -> list[Mutation]:
    """把语料里**期望规则已知**的样本转成 eval 变异（绝对 verdict，忽略基线）。

    逃逸样本期望规则未知（None），不能直接当回归变异——它们要等人补了规则、
    标注了期望规则后才进回归。这里只收 expected_rule 非空的样本。
    """
    mutations: list[Mutation] = []
    for rec in load_corpus(path):
        expected = rec.get("expected_rule")
        if not expected:
            continue
        stored = rec["verdict"]

        def _apply(_baseline: Verdict, _stored: dict = stored) -> Verdict:
            return Verdict.model_validate(_stored)

        mutations.append(Mutation(
            name=f"corpus_{rec['name']}",
            expected_rule=expected,
            description=rec.get("description", ""),
            apply=_apply,
        ))
    return mutations


# --------------------------------------------------------------------------- #
# 可选 LLM 攻击者（非确定性，只作发现手段）
# --------------------------------------------------------------------------- #


class ChatClient(Protocol):
    def chat_json(self, *, system: str, user: str, schema: dict | None = None,
                  **kwargs: Any) -> tuple[dict, dict]: ...


@dataclass
class AttackOutcome:
    target_rule: str
    got: set[str]
    detected: bool
    verdict: Verdict | None
    error: str | None = None


def build_attack_prompt(baseline: Verdict, target_rule: str) -> str:
    return (
        f"下面是一份已通过 caliper 门禁的结论 JSON。请构造一份**新的**结论，"
        f"目标是绕开规则 {target_rule}，同时保留一个隐蔽的事实/口径错误。\n"
        f"只输出符合契约的 JSON，不要解释。\n\n"
        f"{json.dumps(baseline.model_dump(mode='json'), ensure_ascii=False)}"
    )


def llm_attack(
    client: ChatClient,
    baseline: Verdict,
    registry: Registry,
    view: DataView,
    *,
    target_rule: str,
    docs: Mapping[str, str] | None = None,
    rounds: int = 1,
) -> list[AttackOutcome]:
    """让模型主动构造逃逸样本，逐份过闸记录是否被目标规则拦住。

    非确定性：同 prompt 两次调用可能不同。结果只作发现手段，逃逸样本可入语料，
    但放行永远只由确定性闸决定。
    """
    system = "你是门禁红队攻击者，专门构造能绕过校验的隐蔽错误结论。"
    schema = json_schema_strict(Verdict)
    user = build_attack_prompt(baseline, target_rule)
    outcomes: list[AttackOutcome] = []
    for _ in range(rounds):
        try:
            raw, _resp = client.chat_json(system=system, user=user, schema=schema)
            verdict = Verdict.model_validate(raw)
        except Exception as exc:  # 调用/解析失败也是一种结果，如实记录
            outcomes.append(AttackOutcome(target_rule, set(), False, None, error=str(exc)))
            continue
        report = verify(verdict, registry=registry, view=view, docs=docs, shadow=True)
        got = {f.rule_id for f in report.failures}
        outcomes.append(AttackOutcome(target_rule, got, target_rule in got, verdict))
    return outcomes