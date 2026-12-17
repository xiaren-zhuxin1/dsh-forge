"""G3 引用闸：文档定位与方法论存在性。

核心技巧是让模型给**字符区间**而不是复述原文 —— 复述必然改写，改写后模糊匹配就不可靠。

理论正确性约定（v0.11.0 起）：**quote 必须在文档中逐字存在**。

* 精确命中 ``text[start:end] == quote`` → 通过
* quote 逐字存在于文档、只是坐标错了 → WARN，并给出**精确匹配**的正确坐标
  （normalize_spans 只会修到精确匹配处，绝不修到"相似"窗口）
* quote 不逐字存在 → BLOCK：
  - 高相似（≥ FUZZY_THRESHOLD）→ C008"原文被改写"。相似度只能用来**提示**
    最接近的位置，不能用来放行：0.95 的相似度足以把"不存在重大风险"改成
    "存在重大风险"，放行等于把改写后的话印成"已校验事实"。
  - 低相似 → C003"文档里找不到"。
"""

from __future__ import annotations

from difflib import SequenceMatcher
from typing import Mapping

from ..schema import Verdict
from .base import GateContext, GateResult, RuleId, Severity

#: 相似度阈值。只用于区分"改写了原文"（C008）与"根本找不到"（C003），
#: **不用于放行**——放行只认逐字相等。
FUZZY_THRESHOLD = 0.92

#: 锚点长度。取 quote 头尾各一段去 text 里 find，把候选窗口从"全文每个位置"
#: 压到"几十个位置"。不做这一步，一段几万字的年报会让单次校验跑几十秒。
_ANCHOR_LEN = 10

#: 候选窗口上限，防病态输入（如 quote 全是单字重复）把预筛变成全表扫描。
_MAX_CANDIDATES = 400


def _candidate_windows(text: str, quote: str) -> set[int]:
    """用头尾锚点粗定位，返回可能的起始位置集合。"""
    n = len(quote)
    limit = len(text) - n
    if limit < 0:
        return set()

    anchors = {quote[:_ANCHOR_LEN]}
    if n > _ANCHOR_LEN * 3:
        anchors.add(quote[n // 2 : n // 2 + _ANCHOR_LEN])

    stride = max(1, n // 8)
    candidates: set[int] = set()
    for anchor in anchors:
        position = text.find(anchor)
        while position != -1:
            for offset in range(position - n // 2, position + n // 2 + 1, stride):
                if 0 <= offset <= limit:
                    candidates.add(offset)
            if len(candidates) > _MAX_CANDIDATES:
                return candidates
            position = text.find(anchor, position + 1)
    return candidates


def best_window(text: str, quote: str) -> tuple[int, int, float]:
    """在 text 里找与 quote 最相似的片段，返回 (start, end, ratio)。"""
    n = len(quote)
    if n == 0 or n > len(text):
        return 0, 0, 0.0

    candidates = _candidate_windows(text, quote)
    if not candidates:
        # 锚点一个都没命中 —— 可能开头就被改写了。退化为粗步长全扫。
        stride = max(1, n // 2)
        candidates = set(range(0, len(text) - n + 1, stride))

    best = (0, n, 0.0)
    for start in candidates:
        ratio = SequenceMatcher(None, text[start : start + n], quote).ratio()
        if ratio > best[2]:
            best = (start, start + n, ratio)
            if ratio >= 0.999:
                break
    return best


def _exact_positions(text: str, quote: str) -> list[int]:
    """quote 在 text 中所有逐字出现的起始位置（含重叠）。"""
    out: list[int] = []
    pos = text.find(quote)
    while pos != -1:
        out.append(pos)
        pos = text.find(quote, pos + 1)
    return out


def _nearest_exact(text: str, quote: str, claimed_start: int) -> int | None:
    """离模型声明坐标最近的精确匹配位置；没有精确匹配返回 None。"""
    positions = _exact_positions(text, quote)
    if not positions:
        return None
    return min(positions, key=lambda p: (abs(p - claimed_start), p))


class CitationGate:
    name = "G3"
    def check(self, ctx: GateContext) -> GateResult:
        result = GateResult(self.name)
        verdict = ctx.verdict

        for index, claim in enumerate(verdict.claims):
            result.checked += 1

            if claim.rule_id and not ctx.registry.has_rule(claim.rule_id):
                result.fail(
                    rule_id=RuleId.RULE_UNKNOWN,
                    claim_idx=index,
                    field="rule_id",
                    expected="Registry 中已注册的方法论 id",
                    actual=claim.rule_id,
                    hint=(
                        f"方法论 {claim.rule_id!r} 未注册；"
                        f"可用的是 {sorted(ctx.registry.rules)}"
                    ),
                )

            for evidence in claim.evidence:
                if evidence.kind != "text":
                    continue
                if evidence.doc_id is None or evidence.quote is None or evidence.span is None:
                    continue

                text = ctx.docs.get(evidence.doc_id)
                if text is None:
                    result.fail(
                        rule_id=RuleId.DOC_MISSING,
                        claim_idx=index,
                        field=f"evidence[{evidence.doc_id}]",
                        expected="输入中存在该文档",
                        actual="未找到",
                        hint=f"文档 {evidence.doc_id!r} 不在本次输入中，不能引用",
                    )
                    continue

                start, end = evidence.span
                if 0 <= start < end <= len(text) and text[start:end] == evidence.quote:
                    continue

                exact = _nearest_exact(text, evidence.quote, start)
                if exact is not None:
                    # quote 逐字存在，只是坐标错了 → 可确定性修复，WARN
                    result.fail(
                        rule_id=RuleId.SPAN_MISMATCH,
                        claim_idx=index,
                        field=f"evidence[{evidence.doc_id}].span",
                        expected=f"[{exact}, {exact + len(evidence.quote)}]",
                        actual=f"[{start}, {end}]",
                        hint=(
                            f"引用内容逐字存在于文档，但坐标应为 "
                            f"[{exact}, {exact + len(evidence.quote)}]。"
                            f"span 是字符下标，不是字节偏移"
                        ),
                        severity=Severity.WARN,
                    )
                    continue

                # 到这里 quote 不逐字存在 —— 一律 BLOCK，相似度只影响归因
                best_start, best_end, ratio = best_window(text, evidence.quote)
                if ratio >= FUZZY_THRESHOLD:
                    result.fail(
                        rule_id=RuleId.QUOTE_ALTERED,
                        claim_idx=index,
                        field=f"evidence[{evidence.doc_id}].quote",
                        expected="与文档原文逐字一致的引用",
                        actual=f"最相似片段 [{best_start}, {best_end}] 相似度 {ratio:.2f}，但不逐字相等",
                        hint=(
                            f"quote 与原文不逐字一致（相似度 {ratio:.2f}）。"
                            f"高相似不等于相同：删一个'不'字、改一个数字都能到 0.95。"
                            f"请对照文档 [{best_start}, {best_end}] 逐字抄写原文，"
                            f"或删掉这条依据。改写过的引用不能当作已校验事实"
                        ),
                    )
                else:
                    result.fail(
                        rule_id=RuleId.SPAN_MISMATCH,
                        claim_idx=index,
                        field=f"evidence[{evidence.doc_id}].span",
                        expected="文档中存在该片段",
                        actual=f"最相似片段仅 {ratio:.2f}",
                        hint=(
                            f"文档 {evidence.doc_id!r} 中找不到这段引用；"
                            f"请确认原文，或改用其他依据"
                        ),
                    )

        for method in verdict.methodology:
            if not ctx.registry.has_rule(method):
                result.fail(
                    rule_id=RuleId.METHOD_UNKNOWN,
                    claim_idx=None,
                    field="methodology",
                    expected="Registry 中已注册的方法论 id",
                    actual=method,
                    hint=f"方法论 {method!r} 未注册；可用的是 {sorted(ctx.registry.rules)}",
                )

        # C006：声明了方法论，却没有任何 claim 挂上去。
        # 这种情况下「用了哪套规则」无法核对，methodology 只是装饰。
        if verdict.methodology:
            referenced = {
                claim.rule_id for claim in verdict.claims if claim.rule_id
            }
            if not referenced:
                result.fail(
                    rule_id=RuleId.METHOD_UNUSED,
                    claim_idx=None,
                    field="methodology",
                    expected="至少一条 claim 的 rule_id 引用已声明的方法论",
                    actual=f"声明 {len(verdict.methodology)} 套，claim 引用 0 条",
                    hint=(
                        "methodology 只是声明，没有 claim 挂上去就无法核对结论用了哪套规则；"
                        "请给相关 claim 填 rule_id（取值见 Registry 的方法论表）"
                    ),
                    severity=Severity.WARN,
                )

        # C007：claim 挂的方法论，没声明它实际用到的字段。
        # 实测见过三条 claim 全挂 ma_trend_v1，其中一条比的是 ma5 —— 归属是错的。
        for index, claim in enumerate(verdict.claims):
            if not claim.rule_id or not ctx.registry.has_rule(claim.rule_id):
                continue
            rule = ctx.registry.rule(claim.rule_id)
            if not rule.inputs:
                continue
            used: set[str] = set()
            for expr in claim.assertion.iter_exprs():
                if expr.field:
                    used.add(expr.field)
                if expr.denominator:
                    used.add(expr.denominator)
            # C007 比较的是 registry 的规范字段名，不是原始别名。模型写
            # `close_price` 与 `close` 是同一个字段，不能因为字面不同误报。
            used_keys = {
                ctx.registry.resolve(field)
                for field in used
                if ctx.registry.has_field(field)
            }
            rule_keys = {ctx.registry.resolve(field) for field in rule.inputs}
            extra_keys = used_keys - rule_keys
            extra = sorted(field for field in used if ctx.registry.has_field(field)
                           and ctx.registry.resolve(field) in extra_keys)
            if extra:
                result.fail(
                    rule_id=RuleId.METHOD_INPUT_MISMATCH,
                    claim_idx=index,
                    field="rule_id",
                    expected=f"{rule.id} 的输入字段 {sorted(rule.inputs)}",
                    actual=f"断言还用到 {extra}",
                    hint=(
                        f"这条 claim 挂的是方法论 {rule.id}（{rule.name_zh}），"
                        f"但它用到的 {extra} 不在该方法论声明的输入里；"
                        f"请换成对应的方法论，或把 rule_id 留空"
                    ),
                    severity=Severity.WARN,
                )

        return result


def normalize_spans(
    verdict: Verdict,
    docs: Mapping[str, str],
    threshold: float = FUZZY_THRESHOLD,
) -> tuple[Verdict, list[str]]:
    """把坐标错位但**逐字存在**的 span 修正到精确匹配位置。

    **只改 span，不改内容；只修到精确匹配，绝不修到"相似"窗口。**
    v0.11.0 起不再使用模糊匹配回写：把 span 修到 0.95 相似的窗口，
    等于让 text[span] != quote 的"引用"带着已校验标记流向下游。
    内容不逐字存在的原样保留，交给 G3 以 C008/C003 拦截。

    ``threshold`` 参数保留仅为兼容旧调用签名，不再参与判定。

    为什么必须回写：只在失败提示里写"正确坐标是 [18,32]"没有用 —— 那句话人看得到、
    机器拿不到，下一轮模型还是会错同一个位置。把坐标落回数据里，重复错误才会消失。
    """
    fixes: list[str] = []
    patched = verdict.model_copy(deep=True)

    for claim_index, claim in enumerate(patched.claims):
        for evidence_index, evidence in enumerate(claim.evidence):
            if evidence.kind != "text" or not evidence.doc_id or not evidence.quote:
                continue
            if not evidence.span or len(evidence.span) != 2:
                continue

            text = docs.get(evidence.doc_id)
            if text is None:
                continue

            start, end = evidence.span
            if 0 <= start < end <= len(text) and text[start:end] == evidence.quote:
                continue

            exact = _nearest_exact(text, evidence.quote, start)
            if exact is None:
                continue

            new_span = [exact, exact + len(evidence.quote)]
            evidence.span = new_span
            fixes.append(
                f"claims[{claim_index}].evidence[{evidence_index}].span "
                f"[{start},{end}] -> [{new_span[0]},{new_span[1]}]（精确匹配）"
            )

    return patched, fixes
