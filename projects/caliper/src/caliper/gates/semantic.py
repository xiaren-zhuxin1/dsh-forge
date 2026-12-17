"""G5 语义闸 —— 需要模型的唯一一道。

守住 DESIGN 里明确的边界：它只判"方向是否被证据支持"，不判"证据是否足以推出结论"。

* ``L201`` 方向一致性：三分类。``contradicted`` 拦截，``irrelevant`` 警告。
* ``L203`` 反证存在性：只警告。反证成立不等于结论错，但要求模型在
  ``invalidation`` 里回应它——否则这个结论无法被事后追责。

这一道刻意不放进 ``DEFAULT_GATES``：它依赖外部模型调用，会让纯本地校验变慢且可能失败。
需要时由调用方显式注入（``verify(..., extra_gates=[SemanticGate(client)])``）。
"""

from __future__ import annotations

from ..llm.client import DeepSeekClient, LLMError
from ..llm.semantic import find_counterargument, judge_direction
from .base import GateContext, GateResult, RuleId, Severity


class SemanticGate:
    name = "G5"

    def __init__(self, client: DeepSeekClient) -> None:
        self._client = client

    def check(self, ctx: GateContext) -> GateResult:
        result = GateResult(self.name)
        verdict = ctx.verdict

        if verdict.direction != "no_call":
            try:
                judgements = judge_direction(self._client, verdict=verdict)
            except LLMError as exc:
                judgements = []
                # 判定失败必须显式暴露。静默跳过会让报告显示"无方向冲突"，
                # 而实际上根本没判过 —— 这比漏检更误导。
                result.fail(
                    rule_id=RuleId.DIRECTION_CONFLICT,
                    claim_idx=None,
                    field="g5",
                    expected="完成方向一致性判定",
                    actual="调用失败",
                    hint=f"语义闸未执行：{str(exc)[:200]}；本结论的方向一致性未经检查",
                    severity=Severity.WARN,
                )

            for judgement in judgements:
                result.checked += 1
                if judgement.label == "contradicted":
                    result.fail(
                        rule_id=RuleId.DIRECTION_CONFLICT,
                        claim_idx=judgement.claim_index,
                        field="supports",
                        expected=f"依据在方向上支持 {verdict.direction}",
                        actual="判定为反驳",
                        hint=(
                            f"这条依据的指向与结论方向相反：{judgement.reason}；"
                            f"请改写该 claim，或移除它并重新评估方向"
                        ),
                    )
                elif judgement.label == "irrelevant":
                    result.fail(
                        rule_id=RuleId.DIRECTION_CONFLICT,
                        claim_idx=judgement.claim_index,
                        field="supports",
                        expected="依据与结论方向相关",
                        actual="判定为无关",
                        hint=(
                            f"这条依据与结论方向无关，等于没有支撑：{judgement.reason}；"
                            f"请要么换成真正相关的依据，要么把 supports 改为 context"
                        ),
                        severity=Severity.WARN,
                    )

        result.checked += 1
        try:
            counter = find_counterargument(self._client, verdict=verdict)  # type: ignore[arg-type]
        except LLMError as exc:
            counter = ""
            # 与 L201 同一原则：失败必须显式。"没找过反证"≠"没有反证"。
            result.fail(
                rule_id=RuleId.COUNTERARGUMENT,
                claim_idx=None,
                field="g5",
                expected="完成反证检查",
                actual="调用失败",
                hint=f"反证检查未执行：{str(exc)[:200]}；本结论未经反方视角检验",
                severity=Severity.WARN,
            )
        if counter:
            result.fail(
                rule_id=RuleId.COUNTERARGUMENT,
                claim_idx=None,
                field="invalidation",
                expected="失效条件覆盖最强反证",
                actual=counter[:200],
                hint=(
                    f"存在一条尚未回应的反证：{counter[:120]}。"
                    f"请在 invalidation 中回应它，或下调 confidence"
                ),
                severity=Severity.WARN,
            )

        return result
