"""Caliper 的 Stop hook 判定核心。

平台侧只负责“在回合结束时调用一个命令”，这里负责回答两个问题：

1. 这次交付的结构化结论有没有过 caliper 的确定性校验？
2. 没过时，给 agent 的返修指令是什么？

设计边界
--------
* 只支持结构化结论（``caliper_handoff.json`` → ``Verdict`` + 数据包）。
  对一段自然语言做“看起来像投资建议”的猜测不是门禁，是误杀器。
* 找不到 handoff、解析失败、``REFUSED`` 一律阻断；``PASS`` 放行；
  ``DEGRADED`` 默认阻断，只有 ``CALIPER_ALLOW_DEGRADED=1`` 才放行并附带警告
  （方向已被 pipeline 归零）。
* 阻断后平台会重新唤醒 agent；状态文件记录同一回合的尝试次数。
  达到上限仍不放行 —— 宁可卡住，也不把未过门禁的结论交给用户。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

from ..audit import append, build_record
from ..gates import ProvenanceGate
from ..pipeline import Report, Status, verify
from ..registry import Registry
from ..render import answer_sha256, normalize_answer, render_report
from ..schema import Verdict
from ..view import SeriesView

HANDOFF_NAMES = ("caliper_handoff.json", ".caliper/handoff.json")


@dataclass(frozen=True)
class StopDecision:
    allow: bool
    status: str
    reason: str
    attempts: int
    audit_path: str | None = None


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return max(1, value)


def _workspace(payload: Mapping[str, Any], override: str | Path | None) -> Path:
    if override is not None:
        return Path(override).expanduser().resolve()
    cwd = payload.get("cwd")
    if isinstance(cwd, str) and cwd.strip():
        return Path(cwd).expanduser().resolve()
    return Path.cwd().resolve()


def _find_handoff(workspace: Path) -> Path | None:
    for name in HANDOFF_NAMES:
        candidate = workspace / name
        if candidate.is_file():
            return candidate
    return None


def _resolve_inside(workspace: Path, raw: Any, label: str) -> Path:
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError(f"handoff 缺少 {label}")
    path = Path(raw).expanduser()
    if not path.is_absolute():
        path = workspace / path
    path = path.resolve()
    try:
        path.relative_to(workspace)
    except ValueError as exc:
        raise ValueError(f"{label} 必须位于工作目录内：{path}") from exc
    if not path.is_file():
        raise ValueError(f"{label} 不存在：{path}")
    return path


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _signature(verdict: Verdict, message: str) -> str:
    body = json.dumps(
        {"verdict": verdict.model_dump(mode="json"), "message": message},
        ensure_ascii=False,
        sort_keys=True,
    )
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


def _read_state(
    path: Path,
    session_id: str,
    stop_active: bool,
    turn: int | None = None,
) -> dict[str, Any]:
    state: dict[str, Any] = {}
    if path.is_file():
        try:
            raw = _load_json(path)
            if isinstance(raw, dict):
                state = raw
        except (OSError, ValueError):
            state = {}

    if turn is not None:
        # DSH 的 turn 号是稳定身份：同一 turn 的再次 Stop 一定算重试，
        # 不依赖平台是否把 stop_hook_active 传对。
        if state.get("session_id") != session_id or state.get("turn") != turn:
            return {"session_id": session_id, "turn": turn, "attempts": 0}
        return state

    # 无 turn 身份时（WorkBuddy 等），不能依赖 stop_hook_active 来判断重试：
    # 平台可能不传或传错，旧逻辑每次 not stop_active 都归零 → max_attempts
    # 永远不触发 → 无限 deny livelock。改为 session 内累计，PASS 时归零。
    # 宁可跨 turn 误触 STUCK（halt + 披露），也不让计数被重置导致无限循环。
    if state.get("session_id") != session_id:
        return {"session_id": session_id, "attempts": 0, "signature": None}
    return state


def _write_state(path: Path, state: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _verify_handoff(
    workspace: Path, handoff: Mapping[str, Any]
) -> tuple[Report, Path | None]:
    verdict_path = _resolve_inside(workspace, handoff.get("verdict_path"), "verdict_path")
    verdict = Verdict.model_validate(_load_json(verdict_path))

    data_path_raw = handoff.get("data_path")
    if data_path_raw is not None and os.getenv("CALIPER_ALLOW_DATA_PATH") != "1":
        # 数据包和 verdict 在同一工作区，模型可以一起改写。默认不信任模型
        # 自带的 data_path；需要本地预构建数据时显式设置 CALIPER_ALLOW_DATA_PATH=1。
        raise ValueError(
            "默认不信任 handoff.data_path：数据包必须由可信流程预构建，"
            "确认后才设置 CALIPER_ALLOW_DATA_PATH=1"
        )
    if data_path_raw is None:
        # 没有数据包时仍允许进入 verify：F106 会以 fatal 方式拒绝，
        # 这比在 hook 里另造一套“缺数据”的错误更一致。
        view = None
        docs: Mapping[str, str] = {}
        meta: Mapping[str, Any] = {}
    else:
        data_path = _resolve_inside(workspace, data_path_raw, "data_path")
        data = _load_json(data_path)
        if not isinstance(data, dict):
            raise ValueError("data_path 必须是 JSON 对象")
        view = SeriesView.from_bundle(data)
        docs = data.get("docs") or {}
        meta = data.get("meta") or {}
        if not isinstance(docs, Mapping):
            raise ValueError("data.docs 必须是对象")

    registry_name = handoff.get("registry", "cn_equity")
    registry_path_raw = handoff.get("registry_path")
    if registry_path_raw:
        if os.getenv("CALIPER_ALLOW_CUSTOM_REGISTRY") != "1":
            raise ValueError(
                "默认不信任 handoff.registry_path：自定义口径表会改变门禁规则，"
                "确认后才设置 CALIPER_ALLOW_CUSTOM_REGISTRY=1"
            )
        registry = Registry.load(
            _resolve_inside(workspace, registry_path_raw, "registry_path")
        )
    else:
        if not isinstance(registry_name, str) or not re.fullmatch(
            r"[A-Za-z0-9_-]+", registry_name
        ):
            raise ValueError("registry 只能是内置口径表名称（字母/数字/下划线/短横线）")
        registry = Registry.load_builtin(registry_name)

    report = verify(
        verdict,
        registry=registry,
        view=view,
        docs=docs,
        meta=meta,
        extra_gates=None if os.environ.get("CALIPER_DISABLE_PROVENANCE") == "1" else [ProvenanceGate()],
    )
    return report, verdict_path


def _format_deny(report: Report, attempts: int, max_attempts: int) -> str:
    head = f"Caliper 门禁未通过（{report.status.value}，第 {attempts}/{max_attempts} 次）。"
    detail = report.summary()
    if report.status is Status.REFUSED:
        tail = (
            "这份结论不能交付。请按上面的失败项修改 verdict（不要只改文字），"
            "重新运行 caliper verify；未通过前不得结束回合。"
        )
    else:
        tail = (
            "结论被降级：只能保留事实、不得输出方向性判断。"
            "请把最终答复改成 no_call 版本，并重新提交。"
        )
    return f"{head}\n{detail}\n{tail}"


def _check_answer_binding(
    workspace: Path,
    handoff: Mapping[str, Any],
    report: Report,
    message: str,
) -> tuple[bool, str, str | None, str | None]:
    """最终答复绑定。

    ``answer_path`` 默认必填。既要求 answer 文件等于本次 ``render_report(report)``
    的产物，也要求最终消息与该文件规范化后完全一致。这样模型不能交一份
    PASS handoff 后在聊天里另说一套，也不能自己手写一个 answer 文件绕过渲染。
    迁移期可用 ``CALIPER_ALLOW_UNBOUND_ANSWER=1`` 临时关闭。
    """
    raw = handoff.get("answer_path")
    if raw is None:
        if os.getenv("CALIPER_ALLOW_UNBOUND_ANSWER") == "1":
            return True, "", None, None
        return (
            False,
            (
                "Caliper 门禁：handoff 未配置 answer_path。\n"
                "请先运行 caliper render 生成最终答复，并在 handoff 里写 answer_path；"
                "这样门禁才能确认用户看到的文本就是已校验的结论。\n"
                "如果只是临时过渡，可设置 CALIPER_ALLOW_UNBOUND_ANSWER=1 放行。"
            ),
            None,
            None,
        )
    try:
        path = _resolve_inside(workspace, raw, "answer_path")
        expected_text = path.read_text(encoding="utf-8")
    except Exception as exc:  # noqa: BLE001 - 绑定失败必须阻断，不能当成通过
        return (
            False,
            f"Caliper 门禁：handoff.answer_path 无法读取（{exc}）。"
            "请先运行 caliper render，并把生成的 Markdown 作为最终答复。",
            None,
            str(raw),
        )

    rendered_text = render_report(report)
    expected_hash = answer_sha256(rendered_text)
    if normalize_answer(expected_text) != normalize_answer(rendered_text):
        return (
            False,
            (
                "Caliper 门禁：answer 文件不是本次 verify 的 render 产物。\n"
                f"请重新运行 caliper render 覆盖 {path.name}，不要手写或改写这个文件。\n"
                f"期望 SHA-256：{expected_hash}"
            ),
            expected_hash,
            str(path),
        )

    if normalize_answer(expected_text) != normalize_answer(message):
        return (
            False,
            (
                "Caliper 门禁：最终答复与 caliper render 的产物不一致。\n"
                f"请把 {path.name} 的全文原样作为最终答复，不要改写、删减或另说一套；"
                "如果结论变了，请先修改 verdict、重新 verify 和 render。\n"
                f"期望 SHA-256：{expected_hash}"
            ),
            expected_hash,
            str(path),
        )
    return True, "", expected_hash, str(path)


def evaluate_stop(
    payload: Mapping[str, Any],
    *,
    workspace: str | Path | None = None,
) -> StopDecision:
    """评估一次 Stop 事件，返回是否放行以及给 agent 的说明。"""
    root = _workspace(payload, workspace)
    session_id = str(payload.get("session_id") or "unknown")
    stop_active = bool(payload.get("stop_hook_active"))
    raw_turn = payload.get("turn")
    turn = raw_turn if isinstance(raw_turn, int) and not isinstance(raw_turn, bool) else None
    state_path = Path(
        os.getenv("CALIPER_STOP_STATE") or root / ".caliper" / "stop_state.json"
    )
    state = _read_state(state_path, session_id, stop_active, turn)
    attempts = int(state.get("attempts") or 0) + 1
    max_attempts = _env_int("CALIPER_MAX_ATTEMPTS", 3)

    handoff_path = _find_handoff(root)
    enabled = (root / ".caliper" / "enabled").is_file() or os.getenv(
        "CALIPER_REQUIRE"
    ) == "1"
    if handoff_path is None and not enabled:
        # 全局安装 Stop hook 时，不能让所有普通项目都被误伤。
        # 用项目内的 .caliper/enabled 显式选择“这个工作区要门禁”。
        return StopDecision(
            True,
            "DISABLED",
            "Caliper 未在该工作区启用（缺少 .caliper/enabled），本次不拦截。",
            0,
        )
    if handoff_path is None:
        if attempts >= max_attempts:
            reason = (
                f"Caliper 门禁已连续 {attempts} 次未找到 caliper_handoff.json，仍不放行。"
                "请创建 handoff 或向用户说明无法提交结构化结论。"
            )
            state.update(
                {"attempts": attempts, "signature": None, "status": "STUCK"}
            )
            _write_state(state_path, state)
            return StopDecision(False, "STUCK", reason, attempts)
        reason = (
            "Caliper 门禁：未找到 caliper_handoff.json。"
            "请先把结构化结论写成 Verdict JSON，并在 handoff 中给出 verdict_path 与 data_path，"
            "运行 caliper verify 后再结束回合。"
        )
        state.update({"attempts": attempts, "signature": None, "status": "NO_HANDOFF"})
        _write_state(state_path, state)
        return StopDecision(False, "NO_HANDOFF", reason, attempts)

    try:
        handoff = _load_json(handoff_path)
        if not isinstance(handoff, Mapping):
            raise ValueError("handoff 顶层必须是 JSON 对象")
        report, _ = _verify_handoff(root, handoff)
    except Exception as exc:  # noqa: BLE001 - hook 必须把失败变成阻断，而不是崩溃放行
        if attempts >= max_attempts:
            reason = (
                f"Caliper 门禁已连续 {attempts} 次无法加载结论包，仍不放行。"
                f"最后一次错误：{exc}"
            )
            state.update({"attempts": attempts, "signature": None, "status": "STUCK"})
            _write_state(state_path, state)
            return StopDecision(False, "STUCK", reason, attempts)
        reason = f"Caliper 门禁：结论包无法加载/校验（{exc}）。请修正 handoff 或结论后重试。"
        state.update({"attempts": attempts, "signature": None, "status": "ERROR"})
        _write_state(state_path, state)
        return StopDecision(False, "ERROR", reason, attempts)

    message = payload.get("last_assistant_message")
    message_text = message if isinstance(message, str) else ""
    signature = _signature(report.verdict, message_text)

    answer_ok = True
    answer_reason = ""
    answer_hash: str | None = None
    answer_file: str | None = None
    if report.status in (Status.PASS, Status.DEGRADED):
        answer_ok, answer_reason, answer_hash, answer_file = _check_answer_binding(
            root, handoff, report, message_text
        )

    audit_path = Path(
        os.getenv("CALIPER_AUDIT_LOG") or root / ".caliper" / "audit.jsonl"
    )
    if answer_ok is False:
        gate_status = "ANSWER_MISMATCH" if answer_file else "ANSWER_MISSING"
    elif report.status is Status.PASS:
        gate_status = "PASS"
    elif report.status is Status.DEGRADED:
        gate_status = "DEGRADED"
    else:
        gate_status = report.status.value
    try:
        append(
            audit_path,
            build_record(
                report,
                extra={
                    "source": "workbuddy-stop-hook",
                    "session_id": session_id,
                    "attempt": attempts,
                    "gate_status": gate_status,
                    "answer_path": answer_file,
                    "answer_sha256": answer_hash,
                    "answer_binding": "BOUND"
                    if answer_file
                    else ("UNBOUND" if answer_ok else "MISSING"),
                    "answer_match": answer_ok if answer_file else None,
                    "last_message_sha256": hashlib.sha256(
                        message_text.encode("utf-8")
                    ).hexdigest()
                    if message_text
                    else None,
                },
            ),
        )
    except OSError:
        # 日志写不进去不应改变门禁结论；但如果连结论都没法记，仍然需要
        # 让人知道，所以继续用同一个 deny 路径。
        pass

    if answer_ok is False:
        answer_status = "ANSWER_MISMATCH" if answer_file else "ANSWER_MISSING"
        if attempts >= max_attempts:
            reason = (
                f"Caliper 门禁已连续 {attempts} 次未通过答案绑定，仍不放行。\n"
                f"{answer_reason}\n"
                "请停止重复提交，向用户说明本次交付无法通过门禁，并等待人工处理。"
            )
            state.update({"attempts": attempts, "signature": signature, "status": "STUCK"})
            _write_state(state_path, state)
            return StopDecision(False, "STUCK", reason, attempts, str(audit_path))
        state.update(
            {"attempts": attempts, "signature": signature, "status": answer_status}
        )
        _write_state(state_path, state)
        return StopDecision(False, answer_status, answer_reason, attempts, str(audit_path))

    if report.status is Status.PASS:
        state.update({"attempts": 0, "signature": signature, "status": "PASS"})
        _write_state(state_path, state)
        return StopDecision(True, "PASS", "Caliper 门禁通过（PASS）。", attempts, str(audit_path))

    if report.status is Status.DEGRADED and os.getenv("CALIPER_ALLOW_DEGRADED") == "1":
        state.update({"attempts": 0, "signature": signature, "status": "DEGRADED"})
        _write_state(state_path, state)
        return StopDecision(
            True,
            "DEGRADED",
            "Caliper 门禁降级放行（DEGRADED）：只能输出事实，不得给出方向性结论。",
            attempts,
            str(audit_path),
        )

    if attempts >= max_attempts:
        reason = (
            f"Caliper 门禁已连续 {attempts} 次未通过，仍不放行。\n"
            f"{report.summary()}\n"
            "请停止重复提交，向用户说明本次结论无法通过门禁，并等待人工处理。"
        )
        state.update({"attempts": attempts, "signature": signature, "status": "STUCK"})
        _write_state(state_path, state)
        return StopDecision(False, "STUCK", reason, attempts, str(audit_path))

    if state.get("signature") == signature:
        reason = (
            "Caliper 门禁：本次提交与上一次完全相同，失败项没有变化。"
            "必须实际修改 verdict 或数据，而不是重复提交。"
        )
        state.update({"attempts": attempts, "signature": signature, "status": "SAME"})
        _write_state(state_path, state)
        return StopDecision(False, "SAME", reason, attempts, str(audit_path))

    reason = _format_deny(report, attempts, max_attempts)
    state.update(
        {"attempts": attempts, "signature": signature, "status": report.status.value}
    )
    _write_state(state_path, state)
    return StopDecision(False, report.status.value, reason, attempts, str(audit_path))


def to_hook_output(decision: StopDecision) -> dict[str, Any]:
    """转成 WorkBuddy / Claude Code 兼容的 Stop hook 输出。

    STUCK 时输出 ``continue: false`` 让宿主停止 re-wake，打破 livelock。
    结论仍未通过门禁（permissionDecision=deny），但 agent 不再被无限唤醒。
    """
    output: dict[str, Any] = {
        "hookSpecificOutput": {
            "hookEventName": "Stop",
            "permissionDecision": "allow" if decision.allow else "deny",
            "permissionDecisionReason": decision.reason,
        },
        "caliperStatus": decision.status,
    }
    if decision.allow and decision.status == "DEGRADED":
        output["systemMessage"] = decision.reason
    if decision.status == "STUCK":
        # 达到上限仍不放行，但也不再 re-wake：halt 并披露，而非 livelock。
        output["continue"] = False
        output["stopReason"] = decision.reason
    return output
