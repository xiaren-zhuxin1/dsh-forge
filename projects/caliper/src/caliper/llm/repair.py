"""定向修复。

## 为什么不整篇重写

整篇重生会引入新幻觉，而且你无法知道改了什么。修复必须携带
``(规则 ID, claim 下标, 字段, 期望值, 实际值)``，只重写违规的那一条。

## 越权修改检测

这是本模块最重要的一条保护。

模型在修复时很自然地会"顺手优化"其他 claim —— 把 statement 改得更顺、把 evidence 换一个。
一旦允许，它就能绕过门禁：原结论里通过校验的部分被替换成没校验过的新内容，
报告却显示全绿。

所以修复后要对**未被标记的 claim** 做核心指纹比对（assertion / evidence / supports / rule_id）。
只要有一条对不上，本次修复整体作废，不采纳。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping

from pydantic import ValidationError

from ..gates.base import GateFailure
from ..pipeline import Report, Status, verify
from ..registry import Registry
from ..schema import Claim, Verdict, json_schema_strict
from ..view import SeriesView
from .client import DeepSeekClient, LLMError
from .prompts import build_system, render_data

#: 指纹只覆盖结构性内容，不含 statement —— 允许模型微调措辞，不允许改断言与依据。
_FINGERPRINT_FIELDS = {"assertion", "evidence", "supports", "rule_id"}


@dataclass
class RepairRound:
    round: int
    rewritten: list[int]
    rules: list[str]
    status: str
    error: str | None = None


@dataclass
class RepairResult:
    verdict: Verdict
    report: Report
    rounds: int = 0
    history: list[RepairRound] = field(default_factory=list)
    rejected: str | None = None

    @property
    def improved(self) -> bool:
        return self.rounds > 0 and self.rejected is None


def _fingerprint(claim: Claim) -> str:
    return claim.model_dump_json(include=_FINGERPRINT_FIELDS)


def _check_kept(candidate: Verdict, original: Verdict, kept: list[int]) -> str | None:
    """确认未被标记的 claim 原样保留。返回错误说明，None 表示通过。"""
    if not kept:
        return None
    expected = {_fingerprint(original.claims[index]): index for index in kept}
    present = {_fingerprint(claim) for claim in candidate.claims}
    missing = [expected[mark] for mark in set(expected) - present]
    if missing:
        return (
            f"模型改动了本应原样保留的 claim {sorted(missing)}，"
            f"本次修复作废（否则未校验的内容会被当成已通过）"
        )
    return None


_STATUS_RANK = {
    Status.PASS: 3,
    Status.DEGRADED: 2,
    Status.REFUSED: 1,
}


def _failure_key(failure: GateFailure) -> tuple[str, int, str, bool]:
    """给失败项一个可比较的身份。

    ``claim_idx=None`` 是整体失败；用 -1 排在最前，避免 None 与 int 比较。
    """
    return (
        failure.rule_id,
        -1 if failure.claim_idx is None else failure.claim_idx,
        failure.field,
        failure.fatal,
    )


def _format_failure_key(key: tuple[str, int, str, bool]) -> str:
    rule_id, index, field, fatal = key
    where = "全局" if index < 0 else f"claim[{index}]"
    return f"{rule_id} {where} {field}" + ("（fatal）" if fatal else "")


def _regression_reason(candidate: Report, current: Report) -> str | None:
    """修复后是否比修复前更差。

    只看失败数量不够：修好一条 F101、同时引入一条 L202，数量不变但
    结论仍然不可用。这里要求候选不能出现上一轮没有的 BLOCK 失败项，
    也不允许状态从 DEGRADED 退到 REFUSED。
    """
    if candidate.status is Status.PASS:
        return None

    current_keys = {_failure_key(failure) for failure in current.blocked}
    candidate_keys = {_failure_key(failure) for failure in candidate.blocked}
    new_keys = sorted(candidate_keys - current_keys)
    if new_keys:
        shown = "；".join(_format_failure_key(key) for key in new_keys[:5])
        more = f" 等 {len(new_keys)} 项" if len(new_keys) > 5 else ""
        return f"修复新增了上一轮没有的失败项：{shown}{more}，已回退到上一轮结果"

    if _STATUS_RANK[candidate.status] < _STATUS_RANK[current.status]:
        return (
            f"修复后状态从 {current.status.value} 退化为 "
            f"{candidate.status.value}，已回退到上一轮结果"
        )
    return None


def _build_prompt(
    current: Verdict,
    groups: Mapping[int, list[GateFailure]],
    globals_: list[GateFailure],
    kept: list[int],
    bundle: Mapping[str, Any],
    asof: str,
    horizon: str,
) -> str:
    parts = [f"基准日：{asof}", f"标的：{current.symbol}", f"判断周期：{horizon}", ""]
    parts.append("你上一轮的结论未通过校验。请按下面的说明修改。")
    parts.append("")

    if groups:
        parts.append("<需要重写>")
        for index in sorted(groups):
            parts.append(f"  #{index} 原内容：{current.claims[index].model_dump_json()}")
            parts.append("      失败原因：")
            for failure in groups[index]:
                parts.append(f"        [{failure.rule_id}] {failure.hint}")
        parts.append("</需要重写>")
        parts.append("")

    if globals_:
        parts.append("<整体问题（不针对某一条 claim）>")
        for failure in globals_:
            parts.append(f"  [{failure.rule_id}] {failure.hint}")
        parts.append("</整体问题>")
        parts.append("")

    if kept:
        parts.append("<必须原样保留（assertion / evidence / supports / rule_id 不得改动）>")
        for index in kept:
            parts.append(f"  #{index} {current.claims[index].model_dump_json()}")
        parts.append("</必须原样保留>")
        parts.append("")

    parts.append(render_data(bundle))
    parts.append("")
    parts.append("要求：")
    parts.append("1. 标记为需要重写的 claim 可以改；标记为必须保留的 claim 一个字都不能动。")
    parts.append("2. 整体问题若指向「依据不足」，请**新增**一条独立 claim（不同类别的字段或不同文档），")
    parts.append("   不要通过改 source 标签、同一类别换字段、或同一字段换日期来伪造独立性。")
    parts.append("3. 修不了的 claim 直接删掉，并把原因写进 data_gaps。")
    parts.append(f"4. 输出完整结论 JSON，包含所有保留的 claim；symbol 必须原样写 {current.symbol}。")
    parts.append("5. 若修完后支撑方向的独立证据不足两条，把 direction 改为 no_call、confidence 改为 0。")
    return "\n".join(parts)


def repair(
    client: DeepSeekClient,
    *,
    verdict: Verdict,
    report: Report,
    registry: Registry,
    bundle: Mapping[str, Any],
    asof: str,
    horizon: str,
    max_rounds: int = 2,
) -> RepairResult:
    """定向修复。最多 ``max_rounds`` 轮，每轮只重写被标记的 claim。"""
    current = verdict
    current_report = report
    history: list[RepairRound] = []

    for round_index in range(1, max_rounds + 1):
        blocked = current_report.blocked
        if not blocked:
            break

        claim_failures = [f for f in blocked if f.claim_idx is not None]
        global_failures = [f for f in blocked if f.claim_idx is None]

        # 只有"整份结论都不可用"（fatal）才拒绝修复；"依据不足"这类整体问题
        # 是可以修的——锁死已有 claim，让模型新增一条独立依据，或把方向降为 no_call。
        if any(f.fatal for f in blocked):
            return RepairResult(
                verdict=current,
                report=current_report,
                rounds=len(history),
                history=history,
                rejected="存在致命失败（整份结论不可用），应当重新生成而不是修复",
            )

        groups: dict[int, list[GateFailure]] = {}
        for failure in claim_failures:
            assert failure.claim_idx is not None
            groups.setdefault(failure.claim_idx, []).append(failure)

        kept = [index for index in range(len(current.claims)) if index not in groups]
        prompt = _build_prompt(current, groups, global_failures, kept, bundle, asof, horizon)
        rules = sorted({failure.rule_id for failure in blocked})

        try:
            raw, _ = client.chat_json(
                system=build_system(registry, evidence_mode=current.evidence_mode),
                user=prompt,
                schema=json_schema_strict(Verdict),
            )
            candidate = Verdict.model_validate(raw)
        except (LLMError, ValidationError) as exc:
            history.append(
                RepairRound(
                    round_index,
                    sorted(groups),
                    rules,
                    "call_failed",
                    error=f"{type(exc).__name__}: {exc}"[:500],
                )
            )
            continue

        violation = _check_kept(candidate, current, kept)
        if violation:
            return RepairResult(
                verdict=current,
                report=current_report,
                rounds=len(history) + 1,
                history=history,
                rejected=violation,
            )

        candidate_report = verify(
            candidate,
            registry=registry,
            view=SeriesView.from_bundle(bundle),
            docs=bundle.get("docs", {}),
        )

        # 不可更差保证：不只看失败数量，还要求不出现新的失败项/更差状态。
        # 模型完全可能修好一条、又引入一条新问题 —— 那不叫修复。
        regression = _regression_reason(candidate_report, current_report)
        if regression:
            history.append(
                RepairRound(
                    round_index,
                    sorted(groups),
                    rules,
                    "regressed",
                    error=regression,
                )
            )
            break

        history.append(
            RepairRound(round_index, sorted(groups), rules, candidate_report.status.value)
        )
        current, current_report = candidate, candidate_report

        if candidate_report.status is Status.PASS:
            break

    return RepairResult(
        verdict=current,
        report=current_report,
        rounds=len(history),
        history=history,
    )
