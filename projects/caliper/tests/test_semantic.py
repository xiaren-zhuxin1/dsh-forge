"""G5 语义闸测试。

用假客户端，重点验证：
1. 方向相反要拦（BLOCK），方向无关只警告（WARN）
2. 反证只警告，不拦截
3. no_call 时不浪费调用
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from caliper.gates.semantic import SemanticGate
from caliper.pipeline import Status, verify
from caliper.registry import Registry
from caliper.schema import Verdict
from caliper.view import SeriesView

GOLDEN = Path(__file__).parent / "fixtures" / "golden"

SUPPORTED_ALL = {
    "judgements": [
        {"index": 0, "label": "supported", "reason": "净流入为正，支持看多"},
        {"index": 1, "label": "supported", "reason": "站上均线，支持看多"},
    ]
}
NO_COUNTER = {"counterargument": "", "basis": ""}


class ScriptedClient:
    model_verify = "fake-model"

    def __init__(self, payloads: list[dict]) -> None:
        self._payloads = list(payloads)
        self.calls: list[dict] = []

    def chat_json(self, **kwargs: object) -> tuple[dict, dict]:
        self.calls.append(kwargs)
        if not self._payloads:
            raise AssertionError("脚本已用完")
        return self._payloads.pop(0), {}


@pytest.fixture(scope="module")
def registry() -> Registry:
    return Registry.load_builtin("cn_equity")


@pytest.fixture(scope="module")
def bundle() -> dict:
    return json.loads((GOLDEN / "data.json").read_text(encoding="utf-8"))


@pytest.fixture
def baseline(bundle) -> Verdict:
    raw = json.loads((GOLDEN / "baseline.json").read_text(encoding="utf-8"))
    return Verdict.model_validate(raw)


def _run(verdict, registry, bundle, client):
    return verify(
        verdict,
        registry=registry,
        view=SeriesView.from_bundle(bundle),
        docs=bundle.get("docs", {}),
        extra_gates=[SemanticGate(client)],
    )


class TestDirectionConsistency:
    def test_supported_passes(self, registry, bundle, baseline):
        client = ScriptedClient([SUPPORTED_ALL, NO_COUNTER])
        report = _run(baseline, registry, bundle, client)
        assert report.status is Status.PASS
        # 夹具数据无数据收据：G9 的 D800 WARN 是预期内的存量状态
        assert [f.rule_id for f in report.failures] == ["D800"]

    def test_contradicted_blocks(self, registry, bundle, baseline):
        judgements = {
            "judgements": [
                {"index": 0, "label": "contradicted", "reason": "净流入为正但股价下跌"},
                {"index": 1, "label": "supported", "reason": "站上均线"},
            ]
        }
        client = ScriptedClient([judgements, NO_COUNTER])
        report = _run(baseline, registry, bundle, client)
        assert report.status is Status.DEGRADED
        hits = [f for f in report.blocked if f.rule_id == "L201"]
        assert len(hits) == 1
        assert hits[0].claim_idx == 0

    def test_irrelevant_only_warns(self, registry, bundle, baseline):
        judgements = {
            "judgements": [
                {"index": 0, "label": "irrelevant", "reason": "与方向无关"},
                {"index": 1, "label": "supported", "reason": "站上均线"},
            ]
        }
        client = ScriptedClient([judgements, NO_COUNTER])
        report = _run(baseline, registry, bundle, client)
        assert report.status is Status.PASS
        warns = [f for f in report.failures if f.rule_id == "L201"]
        assert warns and warns[0].severity.value == "warn"

    def test_bad_index_is_ignored(self, registry, bundle, baseline):
        """模型给越界 index 时不能崩，也不能错配到别的 claim。"""
        judgements = {
            "judgements": [
                {"index": 99, "label": "contradicted", "reason": "越界"},
                {"index": 0, "label": "supported", "reason": "ok"},
                {"index": 1, "label": "supported", "reason": "ok"},
            ]
        }
        client = ScriptedClient([judgements, NO_COUNTER])
        report = _run(baseline, registry, bundle, client)
        assert [f for f in report.blocked if f.rule_id == "L201"] == []


class TestCounterargument:
    def test_counterargument_warns(self, registry, bundle, baseline):
        counter = {
            "counterargument": "主力净流入为正但成交额萎缩，资金推动力不足",
            "basis": "volume 未见放大",
        }
        client = ScriptedClient([SUPPORTED_ALL, counter])
        report = _run(baseline, registry, bundle, client)
        assert report.status is Status.PASS
        warns = [f for f in report.failures if f.rule_id == "L203"]
        assert warns and "反证" in warns[0].hint

    def test_no_counter_passes(self, registry, bundle, baseline):
        client = ScriptedClient([SUPPORTED_ALL, NO_COUNTER])
        report = _run(baseline, registry, bundle, client)
        assert [f for f in report.failures if f.rule_id == "L203"] == []


class TestNoCall:
    def test_no_call_skips_both_checks(self, registry, bundle, baseline):
        """不下结论时没有方向可判，也没有主张可反驳 —— 不该浪费调用。"""
        raw = baseline.model_dump(mode="json")
        raw["direction"] = "no_call"
        raw["confidence"] = 0.0
        verdict = Verdict.model_validate(raw)

        client = ScriptedClient([])  # 一次都不该被调用
        report = _run(verdict, registry, bundle, client)
        assert report.status is Status.PASS
        assert [f for f in report.failures if f.rule_id in ("L201", "L203")] == []
