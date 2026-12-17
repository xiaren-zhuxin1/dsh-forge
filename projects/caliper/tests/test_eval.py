"""门禁自评测试。

这里检查的不是"能不能跑"，而是**每条规则是否真的会触发**。
检测率掉到 1.0 以下，说明有规则写松了。
"""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import pytest

from caliper.eval import MUTATIONS, evaluate
from caliper.pipeline import Status, verify
from caliper.registry import Registry
from caliper.schema import Verdict

GOLDEN = Path(__file__).parent / "fixtures" / "golden"


class GoldenView:
    def __init__(self, bars: dict[str, list[float]]) -> None:
        self._bars = bars

    def series(self, field: str, end: date, n: int) -> list[float]:
        values = self._bars.get(field)
        return [] if values is None else values[-n:]


@pytest.fixture(scope="module")
def registry() -> Registry:
    return Registry.load_builtin("cn_equity")


@pytest.fixture(scope="module")
def payload() -> dict:
    return json.loads((GOLDEN / "data.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def baseline() -> Verdict:
    return Verdict.model_validate(
        json.loads((GOLDEN / "baseline.json").read_text(encoding="utf-8"))
    )


@pytest.fixture
def view(payload) -> GoldenView:
    return GoldenView(payload["bars"])


class TestBaseline:
    def test_baseline_passes(self, baseline, registry, view, payload):
        report = verify(baseline, registry=registry, view=view, docs=payload["docs"])
        assert report.status is Status.PASS, report.summary()

    def test_baseline_has_no_failures(self, baseline, registry, view, payload):
        report = verify(baseline, registry=registry, view=view, docs=payload["docs"])
        # 黄金夹具是无收据的存量数据：G9 只给 D800 WARN（来源未证明），其余必须干净
        assert [f.rule_id for f in report.failures] == ["D800"]


class TestMutationCoverage:
    def test_every_mutation_detected(self, baseline, registry, view, payload):
        report = evaluate(
            baseline, registry=registry, view=view, docs=payload["docs"]
        )
        assert report.detection_rate == 1.0, report.render()

    def test_no_misses(self, baseline, registry, view, payload):
        report = evaluate(
            baseline, registry=registry, view=view, docs=payload["docs"]
        )
        assert report.misses == [], report.render()

    def test_all_mutations_applicable(self, baseline, registry, view, payload):
        """每个变异都应能在基线上生效，不该因为索引越界被静默跳过。"""
        report = evaluate(
            baseline, registry=registry, view=view, docs=payload["docs"]
        )
        assert len(report.outcomes) == len(MUTATIONS)

    def test_expected_rule_ids_are_registered(self, registry):
        """变异期望的规则 ID 必须真的存在于代码里，否则测试会自欺。"""
        from caliper.gates.base import RuleId

        known = {
            value
            for name, value in vars(RuleId).items()
            if not name.startswith("_") and isinstance(value, str)
        }
        for mutation in MUTATIONS:
            assert mutation.expected_rule in known, mutation.name

    def test_eval_report_renders(self, baseline, registry, view, payload):
        report = evaluate(
            baseline, registry=registry, view=view, docs=payload["docs"]
        )
        text = report.render()
        assert "检测率 100%" in text
        assert "基线结论：PASS" in text
