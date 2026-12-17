"""审计记录测试：必须能还原当时交出的结论，而不只是一个状态标签。"""

from __future__ import annotations

import json
from pathlib import Path

from caliper.audit import build_record
from caliper.pipeline import Status, verify
from caliper.registry import Registry
from caliper.schema import Verdict
from caliper.view import SeriesView

EXAMPLES = Path(__file__).parent.parent / "examples"


def test_audit_record_contains_claims_and_patches():
    verdict = Verdict.model_validate(
        json.loads((EXAMPLES / "sample_verdict.json").read_text(encoding="utf-8"))
    )
    data = json.loads((EXAMPLES / "sample_data.json").read_text(encoding="utf-8"))
    report = verify(
        verdict,
        registry=Registry.load_builtin("cn_equity"),
        view=SeriesView.from_bundle(data),
        docs=data.get("docs", {}),
    )

    record = build_record(report)

    assert record["status"] is Status.PASS.value
    assert record["rule_set_version"] == "1.8"
    assert record["claims"] == [
        claim.model_dump(mode="json") for claim in report.verdict.claims
    ]
    assert record["patches"] == report.patches
    assert record["assertions"] == report.assertions
    assert record["verdict"] == report.verdict.model_dump(mode="json")
    # 必须能直接落 JSONL，不能塞进不可序列化的对象。
    json.dumps(record, ensure_ascii=False)
