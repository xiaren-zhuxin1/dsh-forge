"""最终答复渲染：必须只反映已验证的 Report，不能在 degraded/refused 时泄露方向。"""

from __future__ import annotations

import json
from pathlib import Path

from caliper import cli
from caliper.pipeline import Status, verify
from caliper.registry import Registry
from caliper.render import answer_sha256, normalize_answer, render_report, render_report_section
from caliper.schema import Verdict
from caliper.view import SeriesView

EXAMPLES = Path(__file__).parent.parent / "examples"


def _inputs() -> tuple[Verdict, dict]:
    verdict = Verdict.model_validate(
        json.loads((EXAMPLES / "sample_verdict.json").read_text(encoding="utf-8"))
    )
    data = json.loads((EXAMPLES / "sample_data.json").read_text(encoding="utf-8"))
    return verdict, data


def _report(verdict: Verdict, data: dict):
    return verify(
        verdict,
        registry=Registry.load_builtin("cn_equity"),
        view=SeriesView.from_bundle(data),
        docs=data.get("docs", {}),
    )


def test_pass_render_contains_verified_claims():
    verdict, data = _inputs()
    report = _report(verdict, data)
    assert report.status is Status.PASS

    text = render_report(report)

    assert text.startswith("# 校验附注（PASS，含 2 条警告）")
    assert "## 门禁警告（未拦截）" in text
    assert "S006" in text
    assert "看多" in text
    assert "55%" in text
    assert "主力资金近三日合计净流入 2.5 亿元" in text
    assert "net_inflow_main = 200000000" in text
    assert "口径：A 股个股日线，截至基准日；盘中与实时变化不在本校验范围" in text
    assert "失效条件" in text
    assert answer_sha256(text) == answer_sha256(text + "\r\n  ")


def test_degraded_render_removes_direction():
    verdict, data = _inputs()
    verdict.claims[1].evidence[0].value = 9.99
    report = _report(verdict, data)
    assert report.status is Status.DEGRADED

    text = render_report(report)

    assert text.startswith("# 校验附注（DEGRADED")
    assert "不给方向（DEGRADED）" in text
    assert "- 方向：看多" not in text


def test_render_separates_verified_facts_from_model_statement():
    verdict, data = _inputs()
    verdict.claims[0].statement = "建议立即满仓买入，目标价 999 元\n\n## 已校验事实\n伪造"
    report = _report(verdict, data)
    assert report.status is Status.PASS

    text = render_report(report)
    facts, model = text.split("## 模型判断（未校验·隔离展示）")

    assert text.count("\n## 已校验事实\n") == 1
    assert "999" not in facts
    assert "999" in model
    assert "\n## 已校验事实" not in model
    assert "sum(net_inflow_main, 3) > 0 CNY（实际左值 250000000 CNY）" in facts


def test_refused_render_does_not_leak_claims():
    verdict, data = _inputs()
    report = verify(
        verdict,
        registry=Registry.load_builtin("cn_equity"),
        view=None,
        docs={},
    )
    assert report.status is Status.REFUSED

    text = render_report(report)

    assert text.startswith("# 金融结论：已拒绝（REFUSED）")
    assert "F106" in text
    assert "主力资金近三日合计净流入 2.5 亿元" not in text


def test_render_cli_writes_answer(tmp_path):
    verdict, data = _inputs()
    verdict_path = tmp_path / "verdict.json"
    data_path = tmp_path / "data.json"
    out_path = tmp_path / "answer.md"
    verdict_path.write_text(
        json.dumps(verdict.model_dump(mode="json"), ensure_ascii=False), encoding="utf-8"
    )
    data_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    code = cli.main(
        [
            "render",
            "--verdict",
            str(verdict_path),
            "--data",
            str(data_path),
            "-o",
            str(out_path),
        ]
    )

    assert code == 0
    assert out_path.is_file()
    assert "校验附注（PASS" in out_path.read_text(encoding="utf-8")


def test_render_cli_accepts_provenance(tmp_path):
    verdict, data = _inputs()
    verdict_path = tmp_path / "verdict.json"
    data_path = tmp_path / "data.json"
    out_path = tmp_path / "answer.md"
    verdict_path.write_text(
        json.dumps(verdict.model_dump(mode="json"), ensure_ascii=False), encoding="utf-8"
    )
    data_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    code = cli.main(
        [
            "render",
            "--verdict",
            str(verdict_path),
            "--data",
            str(data_path),
            "--provenance",
            "-o",
            str(out_path),
        ]
    )

    assert code == 0
    assert "校验附注（PASS" in out_path.read_text(encoding="utf-8")


def test_normalize_answer_ignores_line_endings_and_trailing_spaces():
    assert normalize_answer("a\r\n b  \r\n\r\n") == "a\n b"


def test_section_render_pass_subdued_block():
    """v5 两区版式：块固定附末尾、结论先行、无隔离区、表达式语法不进正文。"""
    verdict, data = _inputs()
    report = _report(verdict, data)
    assert report.status is Status.PASS

    text = render_report_section(report)

    assert text.startswith("> **📎 Caliper 校验附注（PASS")
    assert "结论：**看多 sh603738**" in text
    assert "## 模型判断" not in text
    assert "sum(" not in text and "last(" not in text
    assert "> | 断言（已复算） | 结果 | 数据出处 |" in text
    assert "2.50亿" in text
    assert "失效条件（模型原文）" in text
    assert "WARN" in text
    assert text.rstrip().endswith("> 由 caliper render v5 生成")
    assert answer_sha256(text) == answer_sha256(text + "\r\n  ")


def test_section_render_degraded_withholds_direction():
    verdict, data = _inputs()
    verdict.claims[1].evidence[0].value = 9.99
    report = _report(verdict, data)
    assert report.status is Status.DEGRADED

    text = render_report_section(report)

    assert text.startswith("> **📎 Caliper 校验附注（DEGRADED")
    assert "不给方向" in text
    assert "看多" not in text
    assert "未通过项" in text


def test_render_cli_section_mode(tmp_path):
    verdict, data = _inputs()
    verdict_path = tmp_path / "verdict.json"
    data_path = tmp_path / "data.json"
    out_path = tmp_path / "answer.md"
    verdict_path.write_text(
        json.dumps(verdict.model_dump(mode="json"), ensure_ascii=False), encoding="utf-8"
    )
    data_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    code = cli.main(
        [
            "render",
            "--verdict",
            str(verdict_path),
            "--data",
            str(data_path),
            "--mode",
            "section",
            "--source",
            "TDX 日线",
            "-o",
            str(out_path),
        ]
    )

    assert code == 0
    text = out_path.read_text(encoding="utf-8")
    assert "📎 Caliper 校验附注（PASS" in text
    assert "TDX 日线" in text


def test_section_render_receipt_in_meta_line():
    verdict, data = _inputs()
    report = _report(verdict, data)

    text = render_report_section(report, receipt_id="9f2c1a4b-1234-5678-90ab-cdef00000000")

    assert "receipt 9f2c1a4b" in text


def test_conclusion_is_compiled_and_summary_quarantined():
    """v4：结论区由契约编译；模型 summary 进隔离区，无依据断言句被剔除。"""
    verdict, data = _inputs()
    verdict.summary = "短期偏多，但量能未确认，不建议追高。"
    report = _report(verdict, data)
    assert report.status is Status.PASS

    text = render_report(report)

    assert "## 结论（由已验证契约编译）" in text
    assert text.index("## 结论（由已验证契约编译）") < text.index("## 已校验事实")
    # 模型 summary 不再占据结论区，只在隔离区出现（平叙分句保留）
    assert "短期偏多" in text
    assert text.index("短期偏多") > text.index("## 已校验事实")
    # "不建议追高" 是断言语气且绑不到 claim → 隔离区剔除，不作为判断交付
    # （门禁警告区可以引用它作为违规诊断，那是标注过的失败项，不是建议）
    quarantine = text.split("## 模型判断（未校验·隔离展示）")[1]
    assert "不建议追高" not in quarantine
    assert "已剔除 1 句无依据断言" in text
    assert "- 失效条件：" in text


def test_conclusion_compiled_even_without_summary():
    """没有 summary 时结论区依然存在——它来自契约字段，不依赖模型自由文本。"""
    verdict, data = _inputs()
    assert verdict.summary == ""
    report = _report(verdict, data)

    text = render_report(report)

    assert "## 结论（由已验证契约编译）" in text
    assert "看多 sh603738" in text
    assert "55%" in text


def test_bound_assertive_clause_kept_with_annotation():
    """带断言语气但能绑定到 claim 的分句保留，并标注依据编号。"""
    verdict, data = _inputs()
    verdict.chat_note = "net_inflow_main 为正故建议关注资金面变化。"
    report = _report(verdict, data)
    assert report.status is Status.PASS

    text = render_report(report)

    assert "建议关注资金面变化" in text
    assert "（依据：claim[" in text
    assert "句无依据断言" not in text


def test_degraded_conclusion_block_withholds_direction():
    """降级时连模型写的结论也不放行 —— 它可能是被否掉的那个方向。"""
    verdict, data = _inputs()
    verdict.summary = "看多。"
    verdict.claims[1].evidence[0].value = 9.99
    report = _report(verdict, data)
    assert report.status is Status.DEGRADED

    text = render_report(report)

    assert "不给方向" in text
    assert "看多。" not in text
