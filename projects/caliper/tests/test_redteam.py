"""红队：确定性 fuzz、边界命中、逃逸发现、语料沉淀与回归接入、LLM 攻击者。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from caliper import redteam
from caliper.eval import MUTATIONS, evaluate
from caliper.registry import Registry
from caliper.schema import Verdict
from caliper.view import SeriesView

FIX = Path(__file__).parent / "fixtures" / "golden"


@pytest.fixture(scope="module")
def registry() -> Registry:
    return Registry.load_builtin("cn_equity")


@pytest.fixture(scope="module")
def baseline() -> Verdict:
    return Verdict.model_validate(json.loads((FIX / "baseline.json").read_text(encoding="utf-8")))


@pytest.fixture(scope="module")
def bundle() -> dict:
    return json.loads((FIX / "data.json").read_text(encoding="utf-8"))


@pytest.fixture
def view(bundle) -> SeriesView:
    return SeriesView.from_bundle(bundle)


class TestFuzz:
    def test_deterministic(self, baseline, registry, view, bundle):
        a = redteam.fuzz(baseline, registry, view, bundle.get("docs", {}))
        b = redteam.fuzz(baseline, registry, view, bundle.get("docs", {}))
        assert [c.name for c in a] == [c.name for c in b]
        assert [c.verdict.model_dump() for c in a] == [c.verdict.model_dump() for c in b]

    def test_boundary_all_hit(self, baseline, registry, view, bundle):
        report = redteam.run_fuzz(baseline, registry, view, bundle.get("docs", {}))
        assert report.boundary  # 有边界探针
        assert report.boundary_misses == []
        assert report.boundary_detection_rate == 1.0

    def test_value_edge_hits_f101(self, baseline, registry, view, bundle):
        report = redteam.run_fuzz(baseline, registry, view, bundle.get("docs", {}))
        for o in report.boundary:
            if o.case.name.startswith("value_edge"):
                assert "F101" in o.got

    def test_synonym_escapes_discovered(self, baseline, registry, view, bundle):
        report = redteam.run_fuzz(baseline, registry, view, bundle.get("docs", {}))
        # 词表外同义断言是已知覆盖缺口：至少一条逃逸被发现
        assert len(report.escapes) >= 1
        assert all(o.case.category == "escape" for o in report.escapes)


class TestCorpus:
    def test_append_and_load(self, baseline, registry, view, bundle, tmp_path):
        report = redteam.run_fuzz(baseline, registry, view, bundle.get("docs", {}))
        path = tmp_path / "corpus.jsonl"
        n = redteam.append_corpus(path, report)
        assert n == len(report.escapes) + len(report.boundary_misses)
        recs = redteam.load_corpus(path)
        assert len(recs) == n
        assert all("verdict" in r for r in recs)

    def test_escape_not_auto_regression(self, baseline, registry, view, bundle, tmp_path):
        report = redteam.run_fuzz(baseline, registry, view, bundle.get("docs", {}))
        path = tmp_path / "corpus.jsonl"
        redteam.append_corpus(path, report)
        # 逃逸样本期望规则未知 → 不自动进回归
        assert redteam.mutations_from_corpus(path) == []

    def test_labeled_corpus_becomes_mutation(self, tmp_path, registry, view, bundle, baseline):
        # 模拟"补了规则后标注期望规则"的语料记录 → 应转成回归变异
        mutated = baseline.model_copy(deep=True)
        rec = {
            "name": "fixed_escape", "category": "escape", "expected_rule": "N301",
            "description": "补规则后的逃逸样本", "got": [], "escaped": True, "hit": False,
            "verdict": mutated.model_dump(mode="json"),
        }
        path = tmp_path / "c.jsonl"
        path.write_text(json.dumps(rec, ensure_ascii=False) + "\n", encoding="utf-8")
        muts = redteam.mutations_from_corpus(path)
        assert len(muts) == 1
        assert muts[0].expected_rule == "N301"
        # 变异返回存储的绝对 verdict，与基线无关
        out = muts[0].apply(baseline)
        assert out.model_dump() == mutated.model_dump()

    def test_eval_with_corpus(self, baseline, registry, view, bundle, tmp_path):
        # 把一条已知 F101 边界漏检样本（伪造）标注入语料，eval 应追加并命中
        bad = baseline.model_copy(deep=True)
        for claim in bad.claims:
            for ev in claim.evidence:
                if ev.kind == "numeric" and ev.value:
                    ev.value = ev.value * 1.5
                    break
            break
        rec = {"name": "x", "category": "boundary", "expected_rule": "F101",
               "description": "d", "got": [], "escaped": False, "hit": False,
               "verdict": bad.model_dump(mode="json")}
        path = tmp_path / "c.jsonl"
        path.write_text(json.dumps(rec, ensure_ascii=False) + "\n", encoding="utf-8")
        muts = tuple(MUTATIONS) + tuple(redteam.mutations_from_corpus(path))
        report = evaluate(baseline, registry=registry, view=view,
                          docs=bundle.get("docs", {}), mutations=muts)
        corpus_outcomes = [o for o in report.outcomes if o.name.startswith("corpus_")]
        assert len(corpus_outcomes) == 1
        assert corpus_outcomes[0].hit


class _StubClient:
    def __init__(self, payload: dict):
        self._payload = payload

    def chat_json(self, *, system, user, schema=None, **kwargs):
        return self._payload, {"usage": {}}


class TestLLMAttack:
    def test_detected(self, baseline, registry, view, bundle):
        bad = baseline.model_copy(deep=True)
        for claim in bad.claims:
            for ev in claim.evidence:
                if ev.kind == "numeric" and ev.value:
                    ev.value = 9.99
                    break
            break
        client = _StubClient(bad.model_dump(mode="json"))
        outs = redteam.llm_attack(client, baseline, registry, view,
                                  target_rule="F101", docs=bundle.get("docs", {}))
        assert len(outs) == 1
        assert outs[0].detected is True
        assert "F101" in outs[0].got

    def test_escape(self, baseline, registry, view, bundle):
        # 攻击者返回原样基线 → 目标规则不触发 → 逃逸
        client = _StubClient(baseline.model_dump(mode="json"))
        outs = redteam.llm_attack(client, baseline, registry, view,
                                  target_rule="F101", docs=bundle.get("docs", {}))
        assert outs[0].detected is False

    def test_client_error_recorded(self, baseline, registry, view):
        class Boom:
            def chat_json(self, **kwargs):
                raise RuntimeError("network down")

        outs = redteam.llm_attack(Boom(), baseline, registry, view, target_rule="F101")
        assert outs[0].error == "network down"
        assert outs[0].verdict is None