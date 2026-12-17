"""Stop hook 判定测试：门禁必须真的阻断，而不是给一句提醒。"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from caliper.integrations.stop_gate import evaluate_stop, to_hook_output
from caliper.pipeline import verify
from caliper.registry import Registry
from caliper.render import render_report
from caliper.schema import Verdict
from caliper.view import SeriesView

EXAMPLES = Path(__file__).parent.parent / "examples"


@pytest.fixture(autouse=True)
def _allow_local_data_path(monkeypatch):
    """多数用例验证校验逻辑，显式允许本地 data_path；默认拒绝另有测试。"""
    monkeypatch.setenv("CALIPER_ALLOW_DATA_PATH", "1")


def _workspace(tmp_path: Path, *, data: bool = True) -> Path:
    shutil.copy(EXAMPLES / "sample_verdict.json", tmp_path / "verdict.json")
    if data:
        shutil.copy(EXAMPLES / "sample_data.json", tmp_path / "data.json")
    return tmp_path


def _rendered_answer(workspace: Path) -> str:
    verdict = Verdict.model_validate(
        json.loads((workspace / "verdict.json").read_text(encoding="utf-8"))
    )
    data = json.loads((workspace / "data.json").read_text(encoding="utf-8"))
    report = verify(
        verdict,
        registry=Registry.load_builtin("cn_equity"),
        view=SeriesView.from_bundle(data),
        docs=data.get("docs", {}),
    )
    return render_report(report)


def _payload(workspace: Path, *, active: bool = False, message: str = "看多") -> dict:
    return {
        "cwd": str(workspace),
        "session_id": "test-session",
        "stop_hook_active": active,
        "last_assistant_message": message,
    }


def test_missing_handoff_is_denied_when_project_enabled(tmp_path):
    (tmp_path / ".caliper").mkdir()
    (tmp_path / ".caliper" / "enabled").write_text("1", encoding="utf-8")
    decision = evaluate_stop(_payload(tmp_path))
    assert decision.allow is False
    assert decision.status == "NO_HANDOFF"
    assert "caliper_handoff.json" in decision.reason


def test_missing_handoff_reaches_stuck_not_infinite_loop(tmp_path):
    (tmp_path / ".caliper").mkdir()
    (tmp_path / ".caliper" / "enabled").write_text("1", encoding="utf-8")

    first = evaluate_stop(_payload(tmp_path))
    second = evaluate_stop(_payload(tmp_path, active=True))
    third = evaluate_stop(_payload(tmp_path, active=True))

    assert first.status == "NO_HANDOFF"
    assert second.status == "NO_HANDOFF"
    assert third.status == "STUCK"
    assert "仍不放行" in third.reason


def test_project_without_enable_file_is_not_blocked(tmp_path):
    decision = evaluate_stop(_payload(tmp_path))
    assert decision.allow is True
    assert decision.status == "DISABLED"


def test_pass_verdict_is_allowed_and_audited(tmp_path):
    workspace = _workspace(tmp_path)
    answer = _rendered_answer(workspace)
    (workspace / "answer.md").write_text(answer, encoding="utf-8")
    (workspace / "caliper_handoff.json").write_text(
        json.dumps(
            {
                "verdict_path": "verdict.json",
                "data_path": "data.json",
                "answer_path": "answer.md",
            }
        ),
        encoding="utf-8",
    )

    decision = evaluate_stop(_payload(workspace, message=answer))

    assert decision.allow is True, decision.reason
    assert decision.status == "PASS"
    audit = workspace / ".caliper" / "audit.jsonl"
    assert audit.is_file()
    record = json.loads(audit.read_text(encoding="utf-8").splitlines()[0])
    assert record["status"] == "PASS"
    assert record["gate_status"] == "PASS"
    assert record["answer_binding"] == "BOUND"
    assert record["claims"]


def test_answer_binding_allows_exact_rendered_text(tmp_path):
    workspace = _workspace(tmp_path)
    answer = _rendered_answer(workspace)
    (workspace / "answer.md").write_text(answer, encoding="utf-8")
    (workspace / "caliper_handoff.json").write_text(
        json.dumps(
            {
                "verdict_path": "verdict.json",
                "data_path": "data.json",
                "answer_path": "answer.md",
            }
        ),
        encoding="utf-8",
    )

    decision = evaluate_stop(_payload(workspace, message=answer.replace("\n", "\r\n")))

    assert decision.allow is True, decision.reason
    assert decision.status == "PASS"


def test_answer_binding_denies_unrendered_message(tmp_path):
    workspace = _workspace(tmp_path)
    (workspace / "answer.md").write_text("# 官方答复\n", encoding="utf-8")
    (workspace / "caliper_handoff.json").write_text(
        json.dumps(
            {
                "verdict_path": "verdict.json",
                "data_path": "data.json",
                "answer_path": "answer.md",
            }
        ),
        encoding="utf-8",
    )

    decision = evaluate_stop(_payload(workspace, message="我自己另说一套"))

    assert decision.allow is False
    assert decision.status == "ANSWER_MISMATCH"
    assert "answer.md" in decision.reason
    assert "SHA-256" in decision.reason


def test_answer_file_must_equal_render_output(tmp_path):
    """即使最终消息和 answer 文件一致，手写文件也不能绕过 render。"""
    workspace = _workspace(tmp_path)
    forged = "# 官方答复\n\n这份是手写的。\n"
    (workspace / "answer.md").write_text(forged, encoding="utf-8")
    (workspace / "caliper_handoff.json").write_text(
        json.dumps(
            {
                "verdict_path": "verdict.json",
                "data_path": "data.json",
                "answer_path": "answer.md",
            }
        ),
        encoding="utf-8",
    )

    decision = evaluate_stop(_payload(workspace, message=forged))

    assert decision.allow is False
    assert decision.status == "ANSWER_MISMATCH"
    assert "不是本次 verify 的 render 产物" in decision.reason


def test_answer_binding_missing_file_is_denied(tmp_path):
    workspace = _workspace(tmp_path)
    (workspace / "caliper_handoff.json").write_text(
        json.dumps(
            {
                "verdict_path": "verdict.json",
                "data_path": "data.json",
                "answer_path": "missing.md",
            }
        ),
        encoding="utf-8",
    )

    decision = evaluate_stop(_payload(workspace))

    assert decision.allow is False
    assert "answer_path" in decision.reason
    assert "无法读取" in decision.reason


def test_answer_path_is_required_by_default(tmp_path):
    workspace = _workspace(tmp_path)
    (workspace / "caliper_handoff.json").write_text(
        json.dumps({"verdict_path": "verdict.json", "data_path": "data.json"}),
        encoding="utf-8",
    )

    decision = evaluate_stop(_payload(workspace))

    assert decision.allow is False
    assert decision.status == "ANSWER_MISSING"
    assert "未配置 answer_path" in decision.reason
    assert "CALIPER_ALLOW_UNBOUND_ANSWER=1" in decision.reason


def test_answer_binding_can_be_temporarily_disabled(tmp_path, monkeypatch):
    workspace = _workspace(tmp_path)
    (workspace / "caliper_handoff.json").write_text(
        json.dumps({"verdict_path": "verdict.json", "data_path": "data.json"}),
        encoding="utf-8",
    )
    monkeypatch.setenv("CALIPER_ALLOW_UNBOUND_ANSWER", "1")

    decision = evaluate_stop(_payload(workspace))

    assert decision.allow is True
    assert decision.status == "PASS"


def test_answer_mismatch_reaches_stuck_not_infinite_loop(tmp_path):
    workspace = _workspace(tmp_path)
    (workspace / "answer.md").write_text("# 官方答复\n", encoding="utf-8")
    (workspace / "caliper_handoff.json").write_text(
        json.dumps(
            {
                "verdict_path": "verdict.json",
                "data_path": "data.json",
                "answer_path": "answer.md",
            }
        ),
        encoding="utf-8",
    )

    first = evaluate_stop(_payload(workspace, message="第一次乱说"))
    second = evaluate_stop(_payload(workspace, active=True, message="第二次乱说"))
    third = evaluate_stop(_payload(workspace, active=True, message="第三次乱说"))

    assert first.status == "ANSWER_MISMATCH"
    assert second.status == "ANSWER_MISMATCH"
    assert third.status == "STUCK"
    assert third.allow is False
    assert "仍不放行" in third.reason


def test_missing_data_is_refused_not_passed(tmp_path):
    workspace = _workspace(tmp_path, data=False)
    (workspace / "caliper_handoff.json").write_text(
        json.dumps({"verdict_path": "verdict.json"}), encoding="utf-8"
    )

    decision = evaluate_stop(_payload(workspace))

    assert decision.allow is False
    assert decision.status == "REFUSED"
    assert "F106" in decision.reason


def test_data_path_is_denied_by_default(tmp_path, monkeypatch):
    monkeypatch.delenv("CALIPER_ALLOW_DATA_PATH", raising=False)
    workspace = _workspace(tmp_path)
    (workspace / "caliper_handoff.json").write_text(
        json.dumps({"verdict_path": "verdict.json", "data_path": "data.json"}),
        encoding="utf-8",
    )

    decision = evaluate_stop(_payload(workspace))

    assert decision.allow is False
    assert decision.status == "ERROR"
    assert "CALIPER_ALLOW_DATA_PATH" in decision.reason


def test_custom_registry_path_is_denied_by_default(tmp_path, monkeypatch):
    monkeypatch.delenv("CALIPER_ALLOW_CUSTOM_REGISTRY", raising=False)
    workspace = _workspace(tmp_path)
    (workspace / "caliper_handoff.json").write_text(
        json.dumps({
            "verdict_path": "verdict.json",
            "data_path": "data.json",
            "registry_path": "data.json",
        }),
        encoding="utf-8",
    )

    decision = evaluate_stop(_payload(workspace))

    assert decision.allow is False
    assert decision.status == "ERROR"
    assert "CALIPER_ALLOW_CUSTOM_REGISTRY" in decision.reason


def test_degraded_is_denied_by_default(tmp_path, monkeypatch):
    monkeypatch.delenv("CALIPER_ALLOW_DEGRADED", raising=False)
    workspace = _workspace(tmp_path)
    verdict = json.loads((workspace / "verdict.json").read_text(encoding="utf-8"))
    verdict["claims"][1]["evidence"][0]["value"] = 9.99
    (workspace / "verdict.json").write_text(
        json.dumps(verdict, ensure_ascii=False), encoding="utf-8"
    )
    answer = _rendered_answer(workspace)
    (workspace / "answer.md").write_text(answer, encoding="utf-8")
    (workspace / "caliper_handoff.json").write_text(
        json.dumps({
            "verdict_path": "verdict.json",
            "data_path": "data.json",
            "answer_path": "answer.md",
        }),
        encoding="utf-8",
    )

    decision = evaluate_stop(_payload(workspace, message=answer))

    assert decision.allow is False
    assert decision.status == "DEGRADED"


def test_degraded_is_allowed_with_warning(tmp_path, monkeypatch):
    monkeypatch.setenv("CALIPER_ALLOW_DEGRADED", "1")
    workspace = _workspace(tmp_path)
    verdict = json.loads((workspace / "verdict.json").read_text(encoding="utf-8"))
    verdict["claims"][1]["evidence"][0]["value"] = 9.99
    (workspace / "verdict.json").write_text(
        json.dumps(verdict, ensure_ascii=False), encoding="utf-8"
    )
    answer = _rendered_answer(workspace)
    (workspace / "answer.md").write_text(answer, encoding="utf-8")
    (workspace / "caliper_handoff.json").write_text(
        json.dumps(
            {
                "verdict_path": "verdict.json",
                "data_path": "data.json",
                "answer_path": "answer.md",
            }
        ),
        encoding="utf-8",
    )

    decision = evaluate_stop(_payload(workspace, message=answer))

    assert decision.allow is True
    assert decision.status == "DEGRADED"
    output = to_hook_output(decision)
    assert output["hookSpecificOutput"]["permissionDecision"] == "allow"
    assert "不得给出方向性" in output["systemMessage"]


def test_turn_identity_keeps_attempts_even_without_stop_active(tmp_path):
    """DSH 可能不传 stop_hook_active；同一 turn 必须仍算重试。"""
    workspace = _workspace(tmp_path, data=False)
    (workspace / "caliper_handoff.json").write_text(
        json.dumps({"verdict_path": "verdict.json"}), encoding="utf-8"
    )
    payload = _payload(workspace)
    payload["turn"] = 7

    first = evaluate_stop(payload)
    second = evaluate_stop({**payload, "stop_hook_active": False})

    assert first.allow is False
    assert second.allow is False
    assert second.status == "SAME"


def test_max_attempts_returns_stuck_instead_of_bypassing(tmp_path):
    workspace = _workspace(tmp_path, data=False)
    (workspace / "caliper_handoff.json").write_text(
        json.dumps({"verdict_path": "verdict.json"}), encoding="utf-8"
    )

    first = evaluate_stop(_payload(workspace))
    second = evaluate_stop(_payload(workspace, active=True))
    third = evaluate_stop(_payload(workspace, active=True))

    assert first.allow is False
    assert second.allow is False
    assert third.allow is False
    assert third.status == "STUCK"
    assert "仍不放行" in third.reason


def test_identical_resubmission_is_blocked(tmp_path):
    workspace = _workspace(tmp_path, data=False)
    (workspace / "caliper_handoff.json").write_text(
        json.dumps({"verdict_path": "verdict.json"}), encoding="utf-8"
    )

    first = evaluate_stop(_payload(workspace))
    second = evaluate_stop(_payload(workspace, active=True))

    assert first.allow is False
    assert second.allow is False
    assert second.status == "SAME"
    assert "完全相同" in second.reason


def test_stuck_hook_output_halts_agent_not_livelock(tmp_path):
    """STUCK 时 continue=false 让宿主停止 re-wake，打破 livelock。"""
    (tmp_path / ".caliper").mkdir()
    (tmp_path / ".caliper" / "enabled").write_text("1", encoding="utf-8")

    for _ in range(3):
        decision = evaluate_stop(_payload(tmp_path, active=True))
    assert decision.status == "STUCK"

    output = to_hook_output(decision)
    assert output["continue"] is False
    assert "stopReason" in output
    assert output["hookSpecificOutput"]["permissionDecision"] == "deny"


def test_fallback_counter_accumulates_without_stop_active(tmp_path):
    """无 turn 身份时，即使平台不传 stop_hook_active，计数也不归零。"""
    (tmp_path / ".caliper").mkdir()
    (tmp_path / ".caliper" / "enabled").write_text("1", encoding="utf-8")

    first = evaluate_stop(_payload(tmp_path, active=False))
    second = evaluate_stop(_payload(tmp_path, active=False))
    third = evaluate_stop(_payload(tmp_path, active=False))

    assert first.status == "NO_HANDOFF"
    assert second.status == "NO_HANDOFF"
    assert third.status == "STUCK", "不传 stop_active 也必须在 max_attempts 后 STUCK"
