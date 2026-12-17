"""Caliper — a caliper for LLM-generated financial conclusions.

Measure the conclusion against source data; brake when it doesn't fit.

    from caliper import Verdict, Claim, Assertion, Expr, Evidence
    from caliper.registry import Registry
    from caliper.expr import evaluate

Module map:

    schema.py    数据契约：Expr / Assertion / Evidence / Claim / Verdict
    expr.py      7 个白名单函数的求值器（不使用 eval）
    registry.py  字段与方法论的元数据注册表
    llm/         DeepSeek Responses API 封装与提示词
    gates/       四道闸：structure / numeric / citation / logic
    repair.py    定向修复：只重写违规的那条 claim
    pipeline.py  线性串联 + 短路 + 状态机
    audit.py     拦截日志（JSONL），含 rule_set_version
    cli.py       caliper verify / caliper eval

Design doc: ../DESIGN.md
"""

from . import audit
from .pipeline import Report, Status, verify
from .registry import Registry, parse_horizon
from .schema import (
    Assertion,
    Claim,
    Evidence,
    Expr,
    Verdict,
    json_schema_strict,
)

__version__ = "0.16.2"

__all__ = [
    "Assertion",
    "Claim",
    "Evidence",
    "Expr",
    "Registry",
    "Report",
    "Status",
    "Verdict",
    "audit",
    "json_schema_strict",
    "parse_horizon",
    "verify",
    "__version__",
]
