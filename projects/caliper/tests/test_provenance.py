import json
from pathlib import Path

from caliper.gates import ProvenanceGate
from caliper.gates.provenance import _covered, _numbers
from caliper.pipeline import verify
from caliper.registry import Registry
from caliper.schema import Verdict
from caliper.view import SeriesView

ROOT = Path(__file__).parent / "fixtures" / "golden"


def _run(verdict_dict):
    reg = Registry.load_builtin("cn_equity")
    bundle = json.loads((ROOT / "data.json").read_text(encoding="utf-8"))
    verdict = Verdict.model_validate(verdict_dict)
    return verify(verdict, registry=reg, view=SeriesView.from_bundle(bundle),
                  docs=bundle.get("docs", {}), extra_gates=[ProvenanceGate()])


def test_baseline_passes_provenance():
    verdict = json.loads((ROOT / "baseline.json").read_text(encoding="utf-8"))
    assert _run(verdict).status.value == "PASS"


def test_fabricated_number_in_statement_fails():
    verdict = json.loads((ROOT / "baseline.json").read_text(encoding="utf-8"))
    verdict["claims"][1]["statement"] += "，毛利率 35%"
    report = _run(verdict)
    assert any(f.rule_id == "P101" for f in report.blocked)


def test_number_from_text_quote_is_allowed():
    # claim[3] 的 2 亿元来自公告原文，不应被误杀
    verdict = json.loads((ROOT / "baseline.json").read_text(encoding="utf-8"))
    report = _run(verdict)
    assert not any(f.rule_id == "P101" and f.claim_idx == 3 for f in report.failures)


def test_field_names_with_digits_are_not_numbers():
    """ma20 / atr14 里的数字是字段标识，不是数值主张。

    实测：invalidation 写「若 close 高于 ma20」会被旧实现判成「数字 20 没有依据」，
    把一份本来能过的结论降级 —— 小写字段名当时没被清理。
    """
    verdict = json.loads((ROOT / "baseline.json").read_text(encoding="utf-8"))
    verdict["invalidation"] = "若 close 重新高于 ma20 且 ma20 高于 ma60，则本判断失效"
    verdict["summary"] = "短期偏多，收盘站在 ma20 上方。"
    report = _run(verdict)
    assert not any(f.rule_id == "P101" for f in report.failures), report.summary()


def test_fabricated_number_in_summary_fails():
    verdict = json.loads((ROOT / "baseline.json").read_text(encoding="utf-8"))
    verdict["summary"] = "模型补充：目标价 999 元。"
    report = _run(verdict)
    assert any(f.rule_id == "P101" and f.field == "summary" for f in report.blocked)


def test_fabricated_number_in_invalidation_and_data_gaps_fails():
    verdict = json.loads((ROOT / "baseline.json").read_text(encoding="utf-8"))
    verdict["invalidation"] = "跌破 888 元则失效"
    verdict["data_gaps"].append("缺少 777 亿元订单数据")
    report = _run(verdict)
    fields = {f.field for f in report.blocked if f.rule_id == "P101"}
    assert {"invalidation", "data_gaps[0]"} <= fields


def test_negative_numbers_keep_their_sign():
    assert list(_numbers("主力净流出 -2.5 亿元"))[0][1] == -2.5e8
    assert _covered(-2.5e8, 1, [-2.5e8])
    # 四舍五入不能把 -1.2% 与 +1.2% 变成同一个值
    assert not _covered(0.012, 1, [-0.012])
