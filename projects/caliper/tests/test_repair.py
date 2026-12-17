"""定向修复测试。

用假客户端，不调 API。重点验证三件事：

1. claim 级失败能被定向修好
2. 整体性失败（依据不足）能靠**新增** claim 修好
3. 模型顺手改动保留内容时，修复必须作废 —— 否则等于绕开门禁
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from caliper.llm.repair import repair
from caliper.pipeline import Status, verify
from caliper.registry import Registry
from caliper.schema import Claim, Verdict
from caliper.view import SeriesView

GOLDEN = Path(__file__).parent / "fixtures" / "golden"
ASOF = "2026-12-02"
HORIZON = "5个交易日"


class ScriptedClient:
    """按脚本依次返回 payload 的假客户端。"""

    def __init__(self, payloads: list[dict]) -> None:
        self._payloads = list(payloads)
        self.calls = 0

    def chat_json(self, **_: object) -> tuple[dict, dict]:
        self.calls += 1
        if not self._payloads:
            raise AssertionError("脚本已用完，说明发生了预期外的调用")
        return self._payloads.pop(0), {}


@pytest.fixture(scope="module")
def registry() -> Registry:
    return Registry.load_builtin("cn_equity")


@pytest.fixture(scope="module")
def bundle() -> dict:
    return json.loads((GOLDEN / "data.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def baseline_dict() -> dict:
    return json.loads((GOLDEN / "baseline.json").read_text(encoding="utf-8"))


@pytest.fixture
def baseline(baseline_dict) -> Verdict:
    return Verdict.model_validate(baseline_dict)


def _run(verdict, registry, bundle):
    return verify(
        verdict,
        registry=registry,
        view=SeriesView.from_bundle(bundle),
        docs=bundle.get("docs", {}),
    )


def _compress_direction_evidence(verdict: Verdict) -> Verdict:
    """把所有方向依据压成同一字段、同一天 —— 真正的 L202 触发条件。"""
    mutated = verdict.model_copy(deep=True)
    flow = next(
        evidence
        for claim in mutated.claims
        if claim.supports == "direction"
        for evidence in claim.evidence
        if evidence.kind == "numeric"
    )
    for claim in mutated.claims:
        if claim.supports != "direction":
            continue
        for evidence in claim.evidence:
            if evidence.kind == "numeric":
                evidence.source = flow.source
                evidence.field = flow.field
                evidence.value = flow.value
                evidence.asof = flow.asof
    return mutated


class TestTargetedRepair:
    def test_claim_level_failure_gets_fixed(self, registry, bundle, baseline):
        broken = baseline.model_copy(deep=True)
        broken.claims[1].evidence[0].value = 9.99  # 编造，F101

        report = _run(broken, registry, bundle)
        assert report.status is not Status.PASS
        assert any(f.rule_id == "F101" for f in report.blocked)

        client = ScriptedClient([baseline.model_dump(mode="json")])
        outcome = repair(
            client,
            verdict=broken,
            report=report,
            registry=registry,
            bundle=bundle,
            asof=ASOF,
            horizon=HORIZON,
        )

        assert outcome.rejected is None
        assert outcome.report.status is Status.PASS
        assert outcome.rounds == 1
        assert outcome.history[0].rules == ["F101"]


class TestGlobalRepair:
    def _mutate_single_source(self, baseline: Verdict) -> Verdict:
        """把所有方向依据压成同一字段、同一天 —— 触发 L202。"""
        return _compress_direction_evidence(baseline)

    def test_insufficient_evidence_fixed_by_adding_claim(
        self, registry, bundle, baseline
    ):
        broken = self._mutate_single_source(baseline)
        report = _run(broken, registry, bundle)
        assert any(f.rule_id == "L202" for f in report.blocked)

        # 新增一条真正独立的**价格**依据（不同类别），而不是把资金流
        # 换个 source 标签再写一遍 —— 后者正是 P1-2 要拦的伪造独立性。
        price = baseline.claims[1]
        extra = Claim(
            statement="收盘价站上 20 日均线（补充独立价格依据）",
            assertion=price.assertion.model_copy(deep=True),
            evidence=[price.evidence[0].model_copy(deep=True)],
            supports="direction",
            rule_id="ma_trend_v1",
        )
        fixed = broken.model_copy(deep=True)
        fixed.claims.append(extra)

        client = ScriptedClient([fixed.model_dump(mode="json")])
        outcome = repair(
            client,
            verdict=broken,
            report=report,
            registry=registry,
            bundle=bundle,
            asof=ASOF,
            horizon=HORIZON,
        )

        assert outcome.rejected is None
        assert outcome.report.status is Status.PASS
        assert len(outcome.verdict.claims) == len(broken.claims) + 1


class TestNoWorse:
    def test_replacing_one_block_with_another_is_rejected(
        self, registry, bundle, baseline
    ):
        """修好 F101、却引入 L202：失败数不变，但并没有变好。"""
        broken = baseline.model_copy(deep=True)
        broken.claims[1].evidence[0].value = 9.99
        report = _run(broken, registry, bundle)
        assert any(f.rule_id == "F101" for f in report.blocked)

        candidate = baseline.model_copy(deep=True)
        candidate.claims[1].evidence[0].field = "net_inflow_main"
        candidate.claims[1].evidence[0].value = 2.0e8
        candidate.claims[1].evidence[0].source = "capital_flow"
        candidate.claims[1].evidence[0].asof = baseline.claims[0].evidence[0].asof

        client = ScriptedClient([candidate.model_dump(mode="json")])
        outcome = repair(
            client,
            verdict=broken,
            report=report,
            registry=registry,
            bundle=bundle,
            asof=ASOF,
            horizon=HORIZON,
            max_rounds=1,
        )

        assert outcome.verdict == broken
        assert outcome.rounds == 1
        assert outcome.history[-1].status == "regressed"
        assert "新增" in (outcome.history[-1].error or "")


class TestTamperDetection:
    def test_rewriting_kept_claim_is_rejected(self, registry, bundle, baseline):
        """模型把被压成同源的依据改回来 —— 那是伪造独立性，必须拒绝。"""
        broken = _compress_direction_evidence(baseline)

        report = _run(broken, registry, bundle)

        # 假客户端"聪明地"把依据改回不同类别，而不是新增证据
        client = ScriptedClient([baseline.model_dump(mode="json")])
        outcome = repair(
            client,
            verdict=broken,
            report=report,
            registry=registry,
            bundle=bundle,
            asof=ASOF,
            horizon=HORIZON,
        )

        assert outcome.rejected is not None
        assert "越权" in outcome.rejected or "本应原样保留" in outcome.rejected
        # 结论退回修复前的状态，没有被污染
        assert outcome.verdict is broken

    def test_statement_tweak_is_allowed(self, registry, bundle, baseline):
        """允许微调措辞，不允许改断言与依据。"""
        broken = baseline.model_copy(deep=True)
        broken.claims[1].evidence[0].value = 9.99
        report = _run(broken, registry, bundle)

        fixed = baseline.model_copy(deep=True)
        fixed.claims[1].statement = "收盘价高于 20 日均线（改写措辞）"

        client = ScriptedClient([fixed.model_dump(mode="json")])
        outcome = repair(
            client,
            verdict=broken,
            report=report,
            registry=registry,
            bundle=bundle,
            asof=ASOF,
            horizon=HORIZON,
        )
        assert outcome.rejected is None
        assert outcome.report.status is Status.PASS


class TestFatal:
    def test_fatal_failure_refuses_repair(self, registry, bundle, baseline):
        """horizon 解析不出来属于致命，应当重新生成而不是修。"""
        broken = baseline.model_copy(deep=True)
        broken.horizon = "看情况"
        report = _run(broken, registry, bundle)

        client = ScriptedClient([])
        outcome = repair(
            client,
            verdict=broken,
            report=report,
            registry=registry,
            bundle=bundle,
            asof=ASOF,
            horizon=HORIZON,
        )
        assert outcome.rejected is not None
        assert "致命" in outcome.rejected
        assert client.calls == 0
