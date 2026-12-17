"""生成 Verdict，带结构重试。

## 为什么必须重试

实测结论：``response_format=json_schema`` 在本地代理上只是**软约束**，
模型照样会自创字段、把 ``assertion.lhs`` 写成字符串 ``"last(close)"``、
把 ``asof`` 写成"最近5期序列末值"。

所以结构可靠性不能指望服务端，只能靠：prompt 给样例 → 本地 pydantic 校验 →
失败带错误回灌重试。这就是 DESIGN §6 里的 REGEN 路径（格式类失败不消耗内容修复配额）。

## 边界

重试只解决**结构**问题，不解决**内容**问题。数字编造、口径错配、孤证大结论
要交给闸门和 ``repair.py``，不能让生成端自己判 —— 那是自我肯定。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping

from pydantic import ValidationError

from ..registry import Registry
from ..schema import Verdict, json_schema_strict
from .client import DeepSeekClient, LLMError
from .prompts import build_retry_prompt, build_system, build_user_prompt

#: 默认尝试次数（含首次）。结构问题通常 2 次内收敛。
DEFAULT_MAX_ATTEMPTS = 3


class GenerationError(RuntimeError):
    def __init__(self, errors: list[str]) -> None:
        super().__init__("生成失败，最后一次错误：\n" + (errors[-1] if errors else "未知"))
        self.errors = errors


@dataclass
class GenerationResult:
    verdict: Verdict
    attempts: int
    errors: list[str] = field(default_factory=list)
    usage: dict[str, Any] | None = None

    @property
    def repaired(self) -> bool:
        """是否靠重试才拿到合法结构。"""
        return self.attempts > 1


def _compact(exc: ValidationError) -> str:
    lines: list[str] = []
    for error in exc.errors()[:12]:
        location = ".".join(str(part) for part in error["loc"])
        lines.append(f"- {location}: {error['msg']}")
    if len(exc.errors()) > 12:
        lines.append(f"- ……另有 {len(exc.errors()) - 12} 处")
    return "\n".join(lines)


def generate_verdict(
    client: DeepSeekClient,
    *,
    registry: Registry,
    bundle: Mapping[str, Any],
    asof: str,
    horizon: str,
    max_attempts: int = DEFAULT_MAX_ATTEMPTS,
    max_tokens: int = 32768,
    extra_instruction: str | None = None,
    evidence_mode: str = "pointer",
) -> GenerationResult:
    system = build_system(registry, evidence_mode=evidence_mode)
    base_user = build_user_prompt(
        bundle, asof=asof, horizon=horizon, extra=extra_instruction
    )
    schema = json_schema_strict(Verdict)

    user = base_user
    errors: list[str] = []
    usage: dict[str, Any] | None = None

    for attempt in range(1, max_attempts + 1):
        try:
            raw, response = client.chat_json(
                system=system, user=user, schema=schema, max_tokens=max_tokens
            )
            usage = response.get("usage")
        except LLMError as exc:
            # 调用层失败（空正文、超 token、网络）也重试，但不在 prompt 里回灌，
            # 因为这不是模型"写错了"而是"没写完"。
            message = str(exc)
            if message.startswith(("401", "403")):
                # 认证问题重试没有意义，只会浪费时间和配额
                raise
            errors.append(f"调用失败：{message}")
            continue

        try:
            verdict = Verdict.model_validate(raw)
        except ValidationError as exc:
            detail = _compact(exc)
            errors.append(detail)
            user = build_retry_prompt(base_user, detail)
            continue

        return GenerationResult(verdict=verdict, attempts=attempt, errors=errors, usage=usage)

    raise GenerationError(errors)
