#!/usr/bin/env python3
"""WorkBuddy Stop hook 的薄入口。

WorkBuddy 在每次“模型准备结束回合”时，把 JSON 从 stdin 传进来；
本脚本调用 :func:`caliper.integrations.stop_gate.evaluate_stop`，把结果转成
``hookSpecificOutput.permissionDecision``。``deny`` 会让平台把 agent 重新唤醒，
并把 ``permissionDecisionReason`` 作为返修指令交回给模型。

安装方式见同目录 README；本文件不修改任何全局配置。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

# 允许直接以 `python integrations/workbuddy-stop-hook/stop_hook.py` 运行，
# 不需要先 pip install 本项目。
REPO_ROOT = Path(__file__).resolve().parents[2]
SRC = REPO_ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from caliper.integrations.stop_gate import evaluate_stop, to_hook_output  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    # WorkBuddy 通过管道读 stdout；Windows 默认编码可能是 cp936，
    # 中文 reason 必须显式按 UTF-8 输出，否则平台会收到乱码 JSON。
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass

    parser = argparse.ArgumentParser(description="Caliper WorkBuddy Stop hook")
    parser.add_argument(
        "--workspace",
        default=None,
        help="覆盖 payload.cwd；不传则使用 WorkBuddy 传入的 cwd",
    )
    args = parser.parse_args(argv)

    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
        if not isinstance(payload, dict):
            raise ValueError("Stop hook 输入必须是 JSON 对象")
        decision = evaluate_stop(payload, workspace=args.workspace)
        print(json.dumps(to_hook_output(decision), ensure_ascii=False))
        return 0
    except Exception as exc:  # noqa: BLE001
        # hook 自己崩掉时不能让平台把“异常”当成“放行”。输出一个明确的 deny。
        output = {
            "hookSpecificOutput": {
                "hookEventName": "Stop",
                "permissionDecision": "deny",
                "permissionDecisionReason": (
                    f"Caliper hook 内部错误：{exc}。"
                    "在修复 hook 之前，本回合不能视为已通过门禁。"
                ),
            }
        }
        print(json.dumps(output, ensure_ascii=False))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
