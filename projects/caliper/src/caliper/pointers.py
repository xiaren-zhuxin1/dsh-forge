"""指针物化：pointer 模式下，数值与引文由程序从数据生成，模型只给坐标。

这是 v0.12.0 的表示法革命核心：

* literal（旧）：模型写 ``value=4.2e8`` / ``quote="..."``，闸门事后抓编造。
* pointer（新）：模型只写 ``field+asof`` / ``doc_id+span``，value/quote 必须 null。
  验证器在这里把事实**物化**出来——"编造一个数字"这个动作在契约上不存在。

物化后的副本交给全部闸门照常复算（防御纵深：物化器自己可能有 bug，
G2/G3 仍然独立核对）。报告与收据保留**原始指针形态**（value/quote 为 null），
渲染与断言快照用物化副本——发布出去的 verdict.json 永远可以通过契约复验。

物化失败不是异常，是闸门失败：
* 字段在该日无数据 → F101X（BLOCK）
* 文档不存在 → C002（BLOCK）
* span 越界 → C003（BLOCK）
"""
from __future__ import annotations

from typing import Mapping

from .expr import DataView
from .gates.base import GateFailure, GateResult, RuleId, Severity
from .schema import Verdict


def materialize_pointers(
    verdict: Verdict,
    view: DataView,
    docs: Mapping[str, str],
) -> tuple[Verdict, list[str], GateResult]:
    """把 pointer 形态的 verdict 物化成可复算副本。

    返回 (物化副本, 物化记录, G0 结果)。G0 的失败都是 BLOCK：
    指不到数据的依据不能进入"已校验"集合。
    """
    if verdict.evidence_mode != "pointer":
        return verdict, [], GateResult("G0")

    patched = verdict.model_copy(deep=True)
    patches: list[str] = []
    result = GateResult("G0")

    for ci, claim in enumerate(patched.claims):
        for ei, evidence in enumerate(claim.evidence):
            result.checked += 1
            where = f"claims[{ci}].evidence[{ei}]"
            if evidence.kind == "numeric":
                values = list(view.series(evidence.field, evidence.asof, 1))
                if not values:
                    result.fail(
                        rule_id=RuleId.VALUE_MISSING,
                        claim_idx=ci,
                        field=f"evidence[{evidence.field}]",
                        expected=f"{evidence.asof} 存在取值",
                        actual="无数据",
                        hint=(
                            f"指针 {evidence.field}@{evidence.asof} 指不到数据："
                            f"该字段在该日及之前没有记录。请改坐标，或列入 data_gaps"
                        ),
                    )
                    continue
                evidence.value = float(values[-1])
                patches.append(
                    f"{where}.value ← {evidence.field}@{evidence.asof} = {evidence.value:g}（指针物化）"
                )
            else:
                text = docs.get(evidence.doc_id)
                if text is None:
                    result.fail(
                        rule_id=RuleId.DOC_MISSING,
                        claim_idx=ci,
                        field=f"evidence[{evidence.doc_id}]",
                        expected="输入中存在该文档",
                        actual="未找到",
                        hint=f"文档 {evidence.doc_id!r} 不在本次输入中，指针无法物化",
                    )
                    continue
                start, end = evidence.span
                if not (0 <= start < end <= len(text)):
                    result.fail(
                        rule_id=RuleId.SPAN_MISMATCH,
                        claim_idx=ci,
                        field=f"evidence[{evidence.doc_id}].span",
                        expected=f"[0, {len(text)}] 内的合法区间",
                        actual=f"[{start}, {end}]",
                        hint=(
                            f"span 越界：文档 {evidence.doc_id!r} 长 {len(text)} 字符。"
                            f"span 是字符下标（中文按字符计），不是字节偏移"
                        ),
                    )
                    continue
                evidence.quote = text[start:end]
                patches.append(
                    f"{where}.quote ← {evidence.doc_id}[{start}:{end}]（指针物化，逐字来自原文）"
                )

    return patched, patches, result