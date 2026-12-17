"""G4 逻辑闸 —— M1 阶段只做纯代码部分。

这里的三条都不需要模型：

* L202 独立证据数：防"孤证大结论"
* L204 时效：用三个月前的数据判断明日走势
* L205 失效条件：写不出"什么情况算错"就不是判断

L201（方向一致性）与 L203（反证）需要模型判定，属于 M3，不在这里。
"""

from __future__ import annotations

import re
from typing import Any

from ..registry import Registry
from .base import GateContext, GateResult, RuleId, Severity

#: 方向性结论至少需要多少条独立证据。
MIN_INDEPENDENT_EVIDENCE = 2

#: no_call 结论至少需要多少条 claim 交代"在看什么"。
MIN_NO_CALL_CLAIMS = 2

#: 经验相关性合并阈值：两个类别的代表序列 |Pearson ρ| ≥ 此值 → 视为同一来源。
#: 0.9 是刻意保守的——只合并几乎重合的序列，避免把弱相关的真独立证据误并。
CORRELATION_MERGE_THRESHOLD = 0.9
#: 参与相关性计算的最少数据点数。短序列的相关系数噪声太大，不参与合并。
CORRELATION_MIN_POINTS = 20
#: 相关性回看窗口（交易日）。
CORRELATION_LOOKBACK = 60

#: 赔付比允许的文本/计算偏差。定价四舍五入、区间取值口径差异都在这个带内；
#: 伊利案例偏差 61%，远超容差。
RR_TOLERANCE = 0.20

#: 赔付比关键词：只有与这些词同句的比例才当作"自称赔付比"来核。
#: ASCII 关键词要求词边界——否则 "CURRENT" 里的 "RR" 会误命中（v0.16.0 实测误杀）。
_RR_KEYWORDS_ASCII = ("RISK-REWARD", "R:R", "RR")
_RR_KEYWORDS_CN = ("盈亏比", "赔率", "风险收益比", "风险回报比")
#: 通用 a:b 比例。v0.16.2：旧版只认 1:N/N:1，"2:5" 整体漏检；且无数字边界，
#: "11:3" 被误读成 1:3（正确声称反被误杀）。前后不得紧邻数字/小数点。
_RR_PATTERN = re.compile(
    r"(?<![\d.])(\d+(?:\.\d+)?)\s*[:：]\s*(\d+(?:\.\d+)?)(?![\d.])"
)
#: 强断句边界：比例与关键词必须同句——跨句的无关比例不算声称（v0.16.1 窗口跨句误杀）。
#: 逗号/顿号不断句："盈亏比方面，约为 1:3" 仍是同一声称。
_RR_CLAUSE_SPLIT = re.compile(r"[。；;！!？?\n]")


def _rr_keyword_positions(clause: str) -> list[int]:
    """句内关键词位置；ASCII 关键词要求前后非字母数字（词边界）。"""
    upper = clause.upper()
    positions: list[int] = []
    for keyword in _RR_KEYWORDS_CN:
        pos = clause.find(keyword)
        while pos != -1:
            positions.append(pos)
            pos = clause.find(keyword, pos + len(keyword))
    for keyword in _RR_KEYWORDS_ASCII:
        pos = upper.find(keyword)
        while pos != -1:
            before = upper[pos - 1] if pos > 0 else ""
            after = upper[pos + len(keyword)] if pos + len(keyword) < len(upper) else ""
            if not before.isalnum() and not after.isalnum():
                positions.append(pos)
            pos = upper.find(keyword, pos + len(keyword))
    return positions


def _stated_rr_candidates(verdict: Any) -> list[tuple[float, ...]]:
    """从结论自带文本里找每处自称赔付比，返回每处的候选值元组。

    记法有歧义："1:3" 可能是 风险:收益（RR=3）也可能是 收益:风险（RR=1/3）。
    确定性闸不该猜记法——a:b 给出 b/a 与 a/b 两个候选，任一与计算值相符
    就不拦（防误杀），全不符才拦（伊利案 3 与 1/3 对 4.83 都不符，照拦）。

    v0.16.2 修复：
    - 通用 a:b："2:5" 不再漏检；数字边界："11:3" 不再误读成 1:3；
    - 零比例（"1:0"）不再跳过——候选 0 与任何正计算值偏差 100%，照拦；
    - 按句扫描取代固定 ±窗口：跨句无关比例不误杀，同句远距离比例不漏检。

    扫描 summary / chat_note / invalidation / claim.statement。
    """
    texts = [verdict.summary or "", verdict.chat_note or "", verdict.invalidation or ""]
    texts.extend(claim.statement or "" for claim in verdict.claims)
    found: list[tuple[float, ...]] = []
    seen: set[tuple[float, ...]] = set()
    for text in texts:
        if not text:
            continue
        for clause in _RR_CLAUSE_SPLIT.split(text):
            if not clause or not _rr_keyword_positions(clause):
                continue
            for match in _RR_PATTERN.finditer(clause):
                a, b = float(match.group(1)), float(match.group(2))
                vals: list[float] = []
                if a > 0:
                    vals.append(b / a)
                if b > 0:
                    vals.append(a / b)
                if not vals:
                    continue
                key = tuple(sorted(vals))
                if key in seen:
                    continue
                seen.add(key)
                found.append(key)
    return found


def _pearson(a: list[float], b: list[float]) -> float | None:
    """纯 Python Pearson 相关系数；零方差或长度不足返回 None。"""
    n = min(len(a), len(b))
    if n < CORRELATION_MIN_POINTS:
        return None
    a, b = a[-n:], b[-n:]
    ma, mb = sum(a) / n, sum(b) / n
    va = sum((x - ma) ** 2 for x in a)
    vb = sum((x - mb) ** 2 for x in b)
    if va <= 0 or vb <= 0:
        return None
    cov = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    return cov / (va ** 0.5 * vb ** 0.5)


def _merge_correlated(rep_field: dict[str, str], view, asof) -> dict[str, str]:
    """把代表序列高度相关的类别合并到同一根（union-find）。

    返回 group → root 映射。只合并不拆分：类别标签说同类的，绝不因低相关拆开。
    view 为 None 或数据不足时原样返回（退化为纯类别计数）。
    """
    parent = {g: g for g in rep_field}
    if view is None or len(rep_field) < 2:
        return parent

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    series: dict[str, list[float]] = {}
    for group, field in rep_field.items():
        try:
            series[group] = list(view.series(field, asof, CORRELATION_LOOKBACK))
        except Exception:
            series[group] = []
    groups = sorted(rep_field)
    for i, g1 in enumerate(groups):
        for g2 in groups[i + 1:]:
            rho = _pearson(series[g1], series[g2])
            if rho is not None and abs(rho) >= CORRELATION_MERGE_THRESHOLD:
                parent[find(g2)] = find(g1)
    return {g: find(g) for g in rep_field}

#: 常见可观测表述。只靠 Registry 的字段名做精确匹配太严 ——
#: "若净流入转为负值" 里的"净流入"并不等于字段名"主力净流入"，
#: 但它显然是可以被观测的。这里做一层语义兜底。
_OBSERVABLE_TERMS = (
    "流入", "流出", "净买", "净卖", "跌破", "突破", "站上", "失守",
    "涨停", "跌停", "收盘", "开盘", "成交", "换手", "均线", "市值",
    "市盈率", "市净率", "营收", "净利", "毛利", "回购", "减持", "增持",
    "停牌", "复牌", "分红", "商誉", "负债",
)


def _has_observable(text: str, registry: Registry) -> bool:
    """失效条件里是否出现了可观测的东西。

    三级判定，从严到松：数字 → 观测词 → Registry 字段名。
    这一条刻意宽松：只要求"能被观测"，不要求语法完美。
    过于严格会把"若跌破 10 日线"这类合理表述误杀。
    """
    if any(char.isdigit() for char in text):
        return True
    if any(term in text for term in _OBSERVABLE_TERMS):
        return True
    for spec in registry.fields.values():
        if spec.key in text or spec.name_zh in text:
            return True
    return False


class LogicGate:
    name = "G4"

    def check(self, ctx: GateContext) -> GateResult:
        result = GateResult(self.name)
        verdict = ctx.verdict

        # --- L204 时效 ----------------------------------------------------
        for index, claim in enumerate(verdict.claims):
            result.checked += 1
            for evidence in claim.evidence:
                if evidence.kind != "numeric" or evidence.asof is None:
                    continue
                if evidence.field is None or not ctx.registry.has_field(evidence.field):
                    result.fail(
                        rule_id=RuleId.FIELD_UNKNOWN,
                        claim_idx=index,
                        field=f"evidence[{evidence.field}].asof",
                        expected="Registry 已注册字段",
                        actual=repr(evidence.field),
                        hint=(
                            f"依据字段 {evidence.field!r} 未在 Registry 注册，"
                            f"无法判断时效；请改用已注册字段或补口径表"
                        ),
                    )
                    continue
                spec = ctx.registry.field(evidence.field)
                age = (verdict.asof - evidence.asof).days
                if age > spec.max_lookback_days:
                    result.fail(
                        rule_id=RuleId.STALENESS,
                        claim_idx=index,
                        field=f"evidence[{evidence.field}].asof",
                        expected=f"距基准日不超过 {spec.max_lookback_days} 天",
                        actual=f"{age} 天",
                        hint=(
                            f"{spec.name_zh} 的取值已过期 {age} 天"
                            f"（上限 {spec.max_lookback_days} 天），"
                            f"对当前判断的说明力有限；请补更新的数据或下调置信度"
                        ),
                        severity=Severity.WARN,
                    )

        # --- L202 独立证据数 ----------------------------------------------
        # 独立性按**信息来源**计，不按时间戳计：同一字段不同日期是同一条
        # 自相关序列的两个采样，不是两条独立证据（旧实现把 asof 放进键，
        # "周一的 MA5 + 周二的 MA5"就能凑满 2 条独立依据——孤证换了件衣服）。
        result.checked += 1
        if verdict.direction != "no_call":
            independent: set[tuple[str, str]] = set()
            # 每个类别取一个代表字段，供经验相关性合并用
            rep_field: dict[str, str] = {}
            for claim in verdict.claims:
                if claim.supports != "direction":
                    continue
                for evidence in claim.evidence:
                    if evidence.kind == "numeric":
                        if evidence.field is None or not ctx.registry.has_field(
                            evidence.field
                        ):
                            # 未注册字段由 G2/F107 拦；这里不把它算成独立证据
                            continue
                        group = ctx.registry.independence_group(evidence.field)
                        independent.add(("numeric", group))
                        rep_field.setdefault(group, evidence.field)
                    else:
                        independent.add(("text", evidence.doc_id or ""))
            # 经验相关性合并：类别标签声称独立，但两条序列若高度相关，
            # 信息上是同一条。只合并不拆分——标签说同类的绝不因低相关而拆开。
            merged = _merge_correlated(rep_field, ctx.view, verdict.asof)
            independent = {
                (kind, merged.get(key, key)) if kind == "numeric" else (kind, key)
                for kind, key in independent
            }
            if len(independent) < MIN_INDEPENDENT_EVIDENCE:
                result.fail(
                    rule_id=RuleId.INDEPENDENCE,
                    claim_idx=None,
                    field="claims",
                    expected=(
                        f">= {MIN_INDEPENDENT_EVIDENCE} 条独立证据"
                        f"（不同类别/文档，且序列不高度相关）"
                    ),
                    actual=f"{len(independent)} 条",
                    hint=(
                        "支撑方向的依据只有一条独立来源。同一类别算一条；"
                        "同一字段不同日期不算独立；类别不同但序列高度相关"
                        f"（|ρ|≥{CORRELATION_MERGE_THRESHOLD}）也合并为一条。"
                        "换字段名或改 source 标签不算独立；"
                        "请补充真正不同来源的依据，或把 direction 改为 no_call"
                    ),
                )

        # --- L206 no_call 最小信息量 --------------------------------------
        # no_call 时 L202 整段跳过，方向归零后门禁强度塌缩：模型只要声明
        # no_call + 一条无害的事实 claim，就能换一张 PASS 收据，summary 里
        # 塞什么都行。要求 no_call 至少交代两条 claim（看的是哪几件事），
        # 否则等于"我什么都没看就说不给方向"。
        result.checked += 1
        if verdict.direction == "no_call" and len(verdict.claims) < MIN_NO_CALL_CLAIMS:
            result.fail(
                rule_id=RuleId.NO_CALL_THIN,
                claim_idx=None,
                field="claims",
                expected=f"no_call 也需至少 {MIN_NO_CALL_CLAIMS} 条 claim 交代在看什么",
                actual=f"{len(verdict.claims)} 条",
                hint=(
                    "不给方向不等于不用交代：只挂一条 claim 的 no_call 等于"
                    "「什么都没看就说不给方向」，却照样换一张 PASS 收据。"
                    "请补上你实际核对过的其他事实（不同字段或不同日期），"
                    "或把这条判断推进成有方向的结论"
                ),
                severity=Severity.WARN,
            )

        # --- L205 失效条件 ------------------------------------------------
        result.checked += 1
        if not _has_observable(verdict.invalidation, ctx.registry):
            result.fail(
                rule_id=RuleId.INVALIDATION,
                claim_idx=None,
                field="invalidation",
                expected="包含可观测变量（字段名或数值）",
                actual=verdict.invalidation[:40],
                hint=(
                    "失效条件里没有可观测的东西。"
                    "写成 '若 <字段> 出现 <具体数值或方向> 则本判断失效' 才可被事后追责"
                ),
                severity=Severity.WARN,
            )

        # --- L207 交易计划排序自洽 ----------------------------------------
        # 价位写反 = 错误下单指令。旧版这些数字躺在「未经校验」区，门禁看不见；
        # 进契约后排序是纯算术，没有理由放过。
        plan = verdict.plan
        if plan is not None:
            result.checked += 1
            problems: list[str] = []
            if plan.buy_low > plan.buy_high:
                problems.append(
                    f"买入区间倒挂：buy_low={plan.buy_low} > buy_high={plan.buy_high}"
                )
            if not plan.stop < plan.buy_low:
                problems.append(f"止损 {plan.stop} 未低于买入区间下沿 {plan.buy_low}")
            if not plan.target > plan.buy_high:
                problems.append(f"目标 {plan.target} 未高于买入区间上沿 {plan.buy_high}")
            if problems:
                result.fail(
                    rule_id=RuleId.PLAN_ORDER,
                    claim_idx=None,
                    field="plan",
                    expected="stop < buy_low <= buy_high < target",
                    actual=f"stop={plan.stop} buy=[{plan.buy_low},{plan.buy_high}] target={plan.target}",
                    hint=(
                        "交易计划价位排序不自洽：" + "；".join(problems) +
                        "。按这个顺序下单会得到错误的风险方向。请重排价位再提交。"
                    ),
                    fatal=True,
                )

            # --- L209 计划与方向一致 --------------------------------------
            # 多头买入计划本身就是方向性内容。no_call（不给方向）或 bearish
            # 却带买入计划 = 借"不给方向/看空"的章交付做多指令，自相矛盾。
            # neutral 允许：震荡视图下的条件式回踩买入计划是自洽的。
            result.checked += 1
            if verdict.direction in ("no_call", "bearish"):
                result.fail(
                    rule_id=RuleId.PLAN_DIRECTION,
                    claim_idx=None,
                    field="plan",
                    expected="direction 为 bullish 或 neutral 时才可携带多头买入计划",
                    actual=f"direction={verdict.direction} 却带 buy=[{plan.buy_low},{plan.buy_high}] 计划",
                    hint=(
                        "结论方向与交易计划矛盾：不给方向/看空却给出买入区间、止损与目标。"
                        "请删除 plan，或把方向改为与计划一致的 bullish/neutral 并补足独立依据。"
                    ),
                    fatal=True,
                )

        # --- L208 赔付比声称与计算一致 ------------------------------------
        # 伊利案例：模型写「盈亏比约 1:3（33.9 买 / 33.3 损 / 36.8 目标）」，
        # 实际 (36.8-33.9)/(33.9-33.3)=4.83。口算错误把赔率说低/说高都是事实错误。
        # 记法歧义用双候选消化：任一候选相符即放行，全不符才拦。
        if plan is not None and plan.reward_risk is not None and plan.reward_risk > 0:
            result.checked += 1
            computed = plan.reward_risk
            for candidates in _stated_rr_candidates(verdict):
                deviation = min(abs(c - computed) for c in candidates) / computed
                if deviation > RR_TOLERANCE:
                    closest = min(candidates, key=lambda c: abs(c - computed))
                    result.fail(
                        rule_id=RuleId.PLAN_RR_MISMATCH,
                        claim_idx=None,
                        field="plan",
                        expected=f"1:{computed:.2f}（按 plan 价位计算，容差 {RR_TOLERANCE:.0%}）",
                        actual=f"文本自称赔付比 {closest:g}（偏差 {deviation:.0%}）",
                        hint=(
                            "文本里自称的赔付比与 plan 三个价位算出的结果不符。"
                            "请删掉文本里的比例让报告统一由程序计算，"
                            "或修正 plan 价位——但不要用改文字的方式凑数。"
                        ),
                        fatal=True,
                    )
                    break

        # --- L210 自称赔付比但无 plan -------------------------------------
        # 不填 plan 就能绕过 L208？文本里写了比例却没有可复算的价位，
        # 门禁无法核对 → WARN 公开标注"未复算"，推动把价位结构化进契约。
        if plan is None:
            result.checked += 1
            if _stated_rr_candidates(verdict):
                result.fail(
                    rule_id=RuleId.RR_UNVERIFIABLE,
                    claim_idx=None,
                    field="plan",
                    expected="自称赔付比时提供 plan{buy_low,buy_high,stop,target} 供复算",
                    actual="文本含赔付比声称，但 plan 缺失",
                    hint=(
                        "文本里写了盈亏比/赔率，但没有结构化交易计划，门禁无法复算这个比例。"
                        "请填 plan 让程序计算赔付比，或删去文本里的比例。"
                    ),
                    severity=Severity.WARN,
                )

        return result
