"""生成端提示词：结构样例必须把契约讲全，否则模型不会写新字段。"""

from __future__ import annotations

from caliper.llm.prompts import STRUCTURE_EXAMPLE, STRUCTURE_EXAMPLE_POINTER, build_system
from caliper.registry import Registry


def test_structure_example_covers_summary():
    """summary 是隔离区的正文；样例里没有它，模型就不会写。"""
    assert '"summary"' in STRUCTURE_EXAMPLE
    assert '"summary"' in STRUCTURE_EXAMPLE_POINTER


def test_system_prompt_explains_summary():
    system = build_system(Registry.load_builtin("cn_equity"))
    assert "summary" in system
    assert "一句话判断" in system
    # 结论区不放归因 —— 这条要在提示词里说清楚，否则模型会写因果
    assert "不写归因" in system
    # v4：结论区由程序编译，summary 进隔离区，提示词必须讲清楚
    assert "隔离区" in system


def test_pointer_system_prompt_forbids_literal_facts():
    """指针模式（新默认）：模型只给坐标，写事实会被契约拒绝。"""
    system = build_system(Registry.load_builtin("cn_equity"))
    assert '"evidence_mode": "pointer"' in system
    assert "value 必须写 null" in system
    assert "quote 必须写 null" in system
    # 字面模式的逐字抄写要求不应出现在指针模式里
    assert "逐字" not in system


def test_literal_system_prompt_keeps_verbatim_rule():
    system = build_system(Registry.load_builtin("cn_equity"), evidence_mode="literal")
    assert "逐字" in system
    assert '"schema_version": "1.1"' in system


def test_system_prompt_keeps_field_and_rule_tables():
    system = build_system(Registry.load_builtin("cn_equity"))
    assert "close（收盘价）" in system
    assert "ma_trend_v1" in system
