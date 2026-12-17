import json
from pathlib import Path

import pytest

from caliper.pipeline import verify
from caliper.receipt import publish, sign, verify_dir
from caliper.registry import Registry
from caliper.schema import Verdict
from caliper.view import SeriesView

ROOT = Path(__file__).parent / "fixtures" / "golden"
KEY = b"test-key-not-for-production"


@pytest.fixture
def registry():
    return Registry.load_builtin("cn_equity")


@pytest.fixture
def bundle():
    return json.loads((ROOT / "data.json").read_text(encoding="utf-8"))


@pytest.fixture
def verdict():
    return Verdict.model_validate(json.loads((ROOT / "baseline.json").read_text(encoding="utf-8")))


def _report(verdict, registry, bundle):
    return verify(verdict, registry=registry, view=SeriesView.from_bundle(bundle),
                  docs=bundle.get("docs", {}), meta=bundle.get("meta", {}))


def test_publish_and_verify(tmp_path, registry, bundle, verdict):
    report = _report(verdict, registry, bundle)
    assert report.status.value == "PASS"
    issues, receipt = publish(report, bundle, tmp_path, KEY)
    assert issues == [] and receipt["status"] == "PASS"
    assert (tmp_path / "verdict.json").exists()
    assert verify_dir(tmp_path, KEY) == []


def test_shadow_report_is_not_publishable(tmp_path, registry, bundle, verdict):
    data = json.loads((ROOT / "baseline.json").read_text(encoding="utf-8"))
    data["claims"][0]["evidence"][0]["value"] = 9.99
    shadow_verdict = Verdict.model_validate(data)
    report = verify(shadow_verdict, registry=registry,
                    view=SeriesView.from_bundle(bundle),
                    docs=bundle.get("docs", {}), shadow=True)
    assert report.status.value == "PASS"
    issues, receipt = publish(report, bundle, tmp_path, KEY)
    assert receipt is None and issues
    assert not (tmp_path / "verdict.json").exists()


def test_degraded_publish_uses_effective_verdict(tmp_path, registry, bundle, verdict):
    data = json.loads((ROOT / "baseline.json").read_text(encoding="utf-8"))
    data["claims"][0]["evidence"][0]["value"] = 9.99
    broken = Verdict.model_validate(data)
    report = _report(broken, registry, bundle)
    assert report.status.value == "DEGRADED"
    issues, receipt = publish(report, bundle, tmp_path, KEY, allow_degraded=True)
    assert issues == [] and receipt["status"] == "DEGRADED"
    published = json.loads((tmp_path / "verdict.json").read_text(encoding="utf-8"))
    assert published["direction"] == "no_call"
    assert published["confidence"] == 0.0
    assert receipt["direction"] == "no_call"
    assert receipt["confidence"] == 0.0
    assert receipt["original_claims"] == 4
    assert receipt["claim_map"] == [1, 2, 3]     # 失败的 claim[0] 被裁掉
    assert verify_dir(tmp_path, KEY) == []


def test_tampered_verdict_fails(tmp_path, registry, bundle, verdict):
    report = _report(verdict, registry, bundle)
    publish(report, bundle, tmp_path, KEY)
    p = tmp_path / "verdict.json"
    data = json.loads(p.read_text(encoding="utf-8"))
    data["claims"][0]["statement"] += "（改）"
    p.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    codes = [i["code"] for i in verify_dir(tmp_path, KEY)]
    assert "R701" in codes


def test_tampered_receipt_fails(tmp_path, registry, bundle, verdict):
    report = _report(verdict, registry, bundle)
    publish(report, bundle, tmp_path, KEY)
    p = tmp_path / "receipt.json"
    receipt = json.loads(p.read_text(encoding="utf-8"))
    receipt["hmac"] = "0" * 64
    p.write_text(json.dumps(receipt, ensure_ascii=False), encoding="utf-8")
    assert any(i["code"] == "R702" for i in verify_dir(tmp_path, KEY))


def test_version_mismatch_fails(tmp_path, registry, bundle, verdict):
    report = _report(verdict, registry, bundle)
    publish(report, bundle, tmp_path, KEY)
    p = tmp_path / "receipt.json"
    receipt = json.loads(p.read_text(encoding="utf-8"))
    payload = {k: v for k, v in receipt.items() if k != "hmac"}
    payload["caliper_version"] = "0.0.0"
    receipt["caliper_version"] = "0.0.0"
    receipt["hmac"] = sign(payload, KEY)
    p.write_text(json.dumps(receipt, ensure_ascii=False), encoding="utf-8")
    assert any(i["code"] == "R703" for i in verify_dir(tmp_path, KEY))


def test_refused_is_not_published(tmp_path, registry, bundle):
    data = json.loads((ROOT / "baseline.json").read_text(encoding="utf-8"))
    data["claims"][0]["evidence"][0]["value"] = 9.99
    verdict = Verdict.model_validate(data)
    report = _report(verdict, registry, bundle)
    assert report.status.value != "PASS"
    issues, receipt = publish(report, bundle, tmp_path, KEY)
    assert receipt is None and issues
    assert not (tmp_path / "verdict.json").exists()

def test_receipt_binds_symbol_and_gates(tmp_path, registry, bundle, verdict):
    report = _report(verdict, registry, bundle)
    issues, receipt = publish(report, bundle, tmp_path, KEY)
    assert issues == []
    assert receipt["receipt_version"] == 5
    assert receipt["symbol"] == verdict.symbol
    assert {"G9", "G1", "G2", "G3", "G4", "G7", "G8"} <= set(receipt["gates_run"])
    assert receipt["verified_claims"] == len(verdict.claims)


def test_publish_requires_bundle_symbol(tmp_path, registry, bundle, verdict):
    bundle_without_symbol = {k: v for k, v in bundle.items() if k != "meta"}
    issues, receipt = publish(_report(verdict, registry, bundle), bundle_without_symbol,
                              tmp_path, KEY)
    assert receipt is None and issues and "meta.symbol" in issues[0]
    assert not (tmp_path / "verdict.json").exists()


def test_tampered_data_symbol_fails(tmp_path, registry, bundle, verdict):
    report = _report(verdict, registry, bundle)
    publish(report, bundle, tmp_path, KEY)
    p = tmp_path / "data.json"
    data = json.loads(p.read_text(encoding="utf-8"))
    data["meta"]["symbol"] = "sz000001"
    p.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    codes = [i["code"] for i in verify_dir(tmp_path, KEY)]
    assert "R706" in codes


def test_partial_gate_chain_cannot_publish(tmp_path, registry, bundle, verdict):
    from caliper.gates.structure import StructureGate
    report = verify(verdict, registry=registry, view=SeriesView.from_bundle(bundle),
                    docs=bundle.get("docs", {}), meta=bundle.get("meta", {}),
                    gates=[StructureGate()])
    issues, receipt = publish(report, bundle, tmp_path, KEY)
    assert receipt is None and issues and "未跑全默认闸" in issues[0]
