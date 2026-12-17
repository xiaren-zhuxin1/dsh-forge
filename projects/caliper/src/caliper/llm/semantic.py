"""语义判定：方向一致性（L201）与反证检索（L203）。

## 为什么必须把问题窄化

问模型"这个结论合理吗"，它几乎总会答合理——开放式评判的通病，模型倾向于附和。
把同一个问题拆成"这条证据在方向上支持 / 反驳 / 无关"，是**三分类**任务，准确率高得多。

## 上下文隔离的边界

不传的东西：``reasoning_content``（模型的思维链）、上一轮的自我解释、原始回答全文。
传的东西：evidence 原文、claim 的陈述、结论方向。

claim 的陈述必须传——否则无法判断它在说什么。隔离的是**推理过程**，不是结论本身。
看着模型自己的思维链让它自评，它只会替自己辩护。

## 检不全，这点要说清

L201 判得了"证据与方向相反"，判不了"证据是否足以推出结论"。
后者是因果充分性，不做承诺。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from ..schema import Claim, Evidence, Verdict
from .client import DeepSeekClient, LLMError

LABELS = ("supported", "contradicted", "irrelevant")

JUDGE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "judgements": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "index": {"type": "integer"},
                    "label": {"type": "string", "enum": list(LABELS)},
                    "reason": {"type": "string"},
                },
                "required": ["index", "label", "reason"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["judgements"],
    "additionalProperties": False,
}

COUNTER_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "counterargument": {"type": "string"},
        "basis": {"type": "string"},
    },
    "required": ["counterargument", "basis"],
    "additionalProperties": False,
}

_DIRECTION_LABEL = {
    "bullish": "看多",
    "bearish": "看空",
    "neutral": "中性",
    "no_call": "不下结论",
}


@dataclass
class Judgement:
    claim_index: int
    label: str
    reason: str


def _describe_evidence(evidence: Evidence, limit: int = 120) -> str:
    if evidence.kind == "numeric":
        return f"{evidence.field} 在 {evidence.asof} = {evidence.value}（来源 {evidence.source}）"
    quote = (evidence.quote or "")[:limit]
    return f'文档 {evidence.doc_id} 原文「{quote}」'


def _direction_claims(verdict: Verdict) -> list[tuple[int, Claim]]:
    return [
        (index, claim)
        for index, claim in enumerate(verdict.claims)
        if claim.supports == "direction"
    ]


def judge_direction(
    client: DeepSeekClient,
    *,
    verdict: Verdict,
    model: str | None = None,
) -> list[Judgement]:
    """逐条判断方向性依据是否支持结论方向。批量一次调用。"""
    targets = _direction_claims(verdict)
    if not targets:
        return []

    system = (
        "你是严格的证据审查员。只判断证据在方向上是否支持给定的结论方向，"
        "不考虑其他因素，不补充外部知识，不推测。证据与结论无关时答 irrelevant。\n"
        "label 只能是 supported / contradicted / irrelevant 三者之一。\n"
        "判断依据是**证据的数值方向**，不要被陈述里的措辞左右。"
        "例如证据是「净流入 2 亿元」时，它支持看多、反驳看空，"
        "无论这条陈述把自己描述成什么。\n"
        "reason 必须写出判断依据，不能为空。"
    )

    lines = [
        f"结论方向：{_DIRECTION_LABEL.get(verdict.direction, verdict.direction)}"
        f"（horizon: {verdict.horizon}）",
        "",
        "逐条判断下列证据在方向上支持、反驳、还是与结论无关：",
        "",
    ]
    for display, (index, claim) in enumerate(targets):
        lines.append(f"[{display}] 陈述：{claim.statement}")
        for evidence in claim.evidence:
            lines.append(f"    依据：{_describe_evidence(evidence)}")
        lines.append("")

    lines.append(f"输出 judgements，index 取值 0..{len(targets) - 1}，与上面的编号对应。")
    lines.append("再次强调：只看依据的数值方向，陈述的措辞不作为判断依据。")

    # 不吞异常：静默返回空列表会被误读成"没有方向冲突"，实际上根本没判过。
    # 失败必须能被上层看见并记成一条明确的警告。
    raw, _ = client.chat_json(
        system=system,
        user="\n".join(lines),
        schema=JUDGE_SCHEMA,
        model=model or client.model_verify,
    )

    judgements: list[Judgement] = []
    seen: set[int] = set()
    for item in raw.get("judgements", []):
        position = item.get("index")
        if not isinstance(position, int) or not (0 <= position < len(targets)):
            continue
        # 模型偶尔会对同一编号重复作答 —— 去重，否则同一问题会被报两次
        if position in seen:
            continue
        seen.add(position)
        label = item.get("label")
        if label not in LABELS:
            continue
        judgements.append(
            Judgement(
                claim_index=targets[position][0],
                label=label,
                reason=str(item.get("reason") or "").strip()[:300] or "（模型未给出理由）",
            )
        )
    return judgements


def find_counterargument(
    client: DeepSeekClient,
    *,
    verdict: Verdict,
    model: str | None = None,
) -> str:
    """让模型扮演反方，给出一条最强反驳。空字符串表示找不到。

    刻意**不给** direction 为 no_call 的结论做反证 —— 它本来就没主张。
    """
    if verdict.direction == "no_call":
        return ""

    system = (
        "你是反方。仅依据给定证据，给出反驳下面这个结论的最强一条理由。"
        "不得引入外部知识。如果证据确实不支持任何反驳，counterargument 留空字符串。"
    )

    lines = [
        f"结论方向：{_DIRECTION_LABEL.get(verdict.direction, verdict.direction)}"
        f"（horizon: {verdict.horizon}）",
        f"结论的失效条件：{verdict.invalidation}",
        "",
        "它依赖的证据：",
    ]
    for index, claim in enumerate(verdict.claims):
        lines.append(f"[{index}] {claim.statement}")
        for evidence in claim.evidence:
            lines.append(f"    依据：{_describe_evidence(evidence)}")

    # 调用失败抛 LLMError，由调用方显式报告"反证未执行"。
    # 这里不能吞异常返回 ""——空字符串的语义是"找过、没有反证"，
    # 把"没找过"伪装成"没有反证"比漏检更误导（与 L201 的失败显式化同一原则）。
    raw, _ = client.chat_json(
        system=system,
        user="\n".join(lines),
        schema=COUNTER_SCHEMA,
        model=model or client.model_verify,
    )

    return str(raw.get("counterargument", "")).strip()
