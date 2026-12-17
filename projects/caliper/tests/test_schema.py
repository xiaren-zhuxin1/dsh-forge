"""契约测试：结构必须挡得住不合规的结论，导出的 schema 必须能被约束解码接受。"""

from __future__ import annotations

from datetime import date

import pytest
from pydantic import ValidationError

from caliper.schema import (
    Assertion,
    Claim,
    Evidence,
    Expr,
    Verdict,
    json_schema_strict,
)


def _numeric_claim(supports: str = "direction") -> Claim:
    return Claim(
        statement="主力资金近 3 日合计净流入 4.2 亿元",
        assertion=Assertion(
            op="gt",
            lhs=Expr(fn="sum", field="net_inflow_main", window=3),
            rhs=0.0,
            unit="CNY",
        ),
        evidence=[
            Evidence(
                kind="numeric",
                source="capital_flow",
                field="net_inflow_main",
                asof=date(2026, 12, 2),
                value=4.2e8,
            )
        ],
        supports=supports,  # type: ignore[arg-type]
        rule_id="capital_flow_v1",
    )


def _verdict(**overrides) -> Verdict:
    payload = dict(
        symbol="sh603738",
        asof=date(2026, 12, 2),
        direction="bullish",
        confidence=0.6,
        horizon="5个交易日",
        claims=[_numeric_claim()],
        invalidation="若明日主力资金净流出超过 2 亿元，本判断失效",
        data_gaps=[],
        methodology=["capital_flow_v1"],
    )
    payload.update(overrides)
    return Verdict(**payload)


class TestVerdictRules:
    def test_valid_verdict_parses(self):
        v = _verdict()
        assert v.direction == "bullish"
        assert v.claims[0].assertion.lhs.window == 3

    def test_direction_without_supporting_claim_is_rejected(self):
        with pytest.raises(ValidationError, match="supports='direction'"):
            _verdict(claims=[_numeric_claim(supports="context")])

    def test_no_call_must_zero_confidence(self):
        with pytest.raises(ValidationError, match="no_call"):
            _verdict(direction="no_call", confidence=0.7)

    def test_no_call_is_allowed(self):
        v = _verdict(direction="no_call", confidence=0.0)
        assert v.direction == "no_call"

    def test_empty_invalidation_is_rejected(self):
        with pytest.raises(ValidationError):
            _verdict(invalidation="   ")

    def test_empty_horizon_is_rejected(self):
        with pytest.raises(ValidationError):
            _verdict(horizon="")

    def test_confidence_out_of_range(self):
        with pytest.raises(ValidationError):
            _verdict(confidence=1.5)

    def test_claims_cannot_be_empty(self):
        with pytest.raises(ValidationError):
            _verdict(claims=[])


class TestEvidence:
    def test_text_evidence_span_must_match_quote(self):
        with pytest.raises(ValidationError, match="span"):
            Evidence(
                kind="text",
                doc_id="ann_1",
                span=[0, 100],
                quote="公司拟回购",
            )

    def test_text_evidence_ok(self):
        quote = "公司拟回购"
        ev = Evidence(kind="text", doc_id="ann_1", span=[10, 15], quote=quote)
        assert ev.span == [10, 15]

    def test_numeric_evidence_requires_value(self):
        """literal 模式的 value 完整性在 Verdict 层检查（Evidence 不知道所属模式）。"""
        claim = _numeric_claim()
        claim.evidence[0].value = None
        with pytest.raises(ValidationError, match="numeric"):
            _verdict(claims=[claim])


class TestPointerMode:
    """schema 1.2：数值/引文不可表达，编造在语法上不可能。"""

    def _pointer_claim(self, **ev_overrides) -> Claim:
        ev = dict(kind="numeric", source="capital_flow", field="net_inflow_main",
                  asof=date(2026, 12, 2), value=None)
        ev.update(ev_overrides)
        return Claim(
            statement="主力资金近 3 日合计净流入",
            assertion=Assertion(
                op="gt",
                lhs=Expr(fn="sum", field="net_inflow_main", window=3),
                rhs=0.0, unit="CNY",
            ),
            evidence=[Evidence(**ev)],
            supports="direction",
            rule_id="capital_flow_v1",
        )

    def test_pointer_verdict_parses_with_null_value(self):
        v = _verdict(schema_version="1.2", claims=[self._pointer_claim()])
        assert v.evidence_mode == "pointer"
        assert v.claims[0].evidence[0].value is None

    def test_pointer_mode_rejects_handwritten_value(self):
        with pytest.raises(ValidationError, match="禁止手写 value"):
            _verdict(schema_version="1.2", claims=[self._pointer_claim(value=4.2e8)])

    def test_pointer_mode_rejects_handwritten_quote(self):
        claim = self._pointer_claim(
            kind="text", field=None, asof=None,
            doc_id="ann_1", span=[0, 5], quote="公司拟回购",
        )
        with pytest.raises(ValidationError, match="禁止手写 quote"):
            _verdict(schema_version="1.2", claims=[claim])

    def test_pointer_text_with_null_quote_parses(self):
        claim = self._pointer_claim(
            kind="text", field=None, asof=None,
            doc_id="ann_1", span=[0, 5], quote=None,
        )
        v = _verdict(schema_version="1.2", claims=[claim])
        assert v.claims[0].evidence[0].quote is None

    def test_version_mode_mismatch_rejected(self):
        with pytest.raises(ValidationError, match="不匹配"):
            _verdict(schema_version="1.2", evidence_mode="literal")
        with pytest.raises(ValidationError, match="不匹配"):
            _verdict(schema_version="1.1", evidence_mode="pointer")

    def test_literal_mode_still_requires_quote(self):
        claim = self._pointer_claim(
            kind="text", field=None, asof=None,
            doc_id="ann_1", span=[0, 5], quote=None,
        )
        with pytest.raises(ValidationError, match="quote"):
            _verdict(claims=[claim])


class TestExprArity:
    def test_sum_requires_window(self):
        with pytest.raises(ValidationError, match="window"):
            Expr(fn="sum", field="close")

    def test_ratio_requires_denominator(self):
        with pytest.raises(ValidationError, match="denominator"):
            Expr(fn="ratio", field="amount")

    def test_unknown_fn_rejected(self):
        with pytest.raises(ValidationError):
            Expr(fn="import_os")  # type: ignore[arg-type]


@pytest.fixture(scope="module")
def strict_schema() -> dict:
    return json_schema_strict(Verdict)


class TestFutureFunction:
    """量化系统最致命的错误：用未来数据判断当下。契约层必须守住。"""

    def test_evidence_after_asof_is_rejected(self):
        with pytest.raises(ValidationError, match="未来函数"):
            _verdict(
                claims=[
                    Claim(
                        statement="明日收盘价将突破",
                        assertion=Assertion(
                            op="gt",
                            lhs=Expr(fn="last", field="close"),
                            rhs=10.0,
                            unit="CNY",
                        ),
                        evidence=[
                            Evidence(
                                kind="numeric",
                                field="close",
                                asof=date(2026, 12, 5),
                                value=10.6,
                            )
                        ],
                        supports="direction",
                    )
                ]
            )

    def test_expr_asof_after_asof_is_rejected(self):
        with pytest.raises(ValidationError, match="未来函数"):
            _verdict(
                claims=[
                    Claim(
                        statement="按未来某日取值",
                        assertion=Assertion(
                            op="gt",
                            lhs=Expr(fn="last", field="close", asof=date(2026, 12, 5)),
                            rhs=10.0,
                            unit="CNY",
                        ),
                        evidence=[
                            Evidence(
                                kind="numeric",
                                field="close",
                                asof=date(2026, 12, 2),
                                value=10.6,
                            )
                        ],
                        supports="direction",
                    )
                ]
            )

    def test_same_day_is_allowed(self):
        v = _verdict()
        assert v.claims[0].evidence[0].asof == v.asof


class TestStrictSchema:
    """导出的 schema 必须满足 DeepSeek 约束解码的限制。"""

    @staticmethod
    def _walk(node, fn):
        if isinstance(node, dict):
            fn(node)
            for value in node.values():
                TestStrictSchema._walk(value, fn)
        elif isinstance(node, list):
            for item in node:
                TestStrictSchema._walk(item, fn)

    def test_every_object_requires_all_properties(self, strict_schema):
        def check(node: dict) -> None:
            if "properties" in node:
                assert set(node["required"]) == set(node["properties"]), node

        self._walk(strict_schema, check)

    def test_no_unsupported_keywords(self, strict_schema):
        forbidden = {"minLength", "maxLength", "minItems", "maxItems", "uniqueItems"}

        def check(node: dict) -> None:
            assert not (forbidden & set(node)), node

        self._walk(strict_schema, check)

    def test_additional_properties_false(self, strict_schema):
        def check(node: dict) -> None:
            if "properties" in node:
                assert node["additionalProperties"] is False

        self._walk(strict_schema, check)

    def test_no_refs_left(self, strict_schema):
        refs: list[str] = []

        def check(node: dict) -> None:
            if "$ref" in node:
                refs.append(node["$ref"])

        self._walk(strict_schema, check)
        assert refs == []

    def test_date_becomes_pattern(self, strict_schema):
        asof = strict_schema["properties"]["asof"]
        assert asof["type"] == "string"
        assert "pattern" in asof and asof["pattern"] == r"^\d{4}-\d{2}-\d{2}$"
        assert "format" not in asof


class TestSymbol:
    def test_symbol_is_required(self):
        from pydantic import ValidationError
        payload = dict(symbol=None, asof=date(2026, 12, 2), direction="bullish",
                       confidence=0.6, horizon="5个交易日", claims=[_numeric_claim()],
                       invalidation="跌破 10 元则失效")
        with pytest.raises(ValidationError):
            Verdict(**payload)

    def test_symbol_normalizes_suffix(self):
        assert _verdict(symbol="600000.SH").symbol == "sh600000"
        assert _verdict(symbol="SZ000001").symbol == "sz000001"

    def test_bad_symbol_is_rejected(self):
        from pydantic import ValidationError
        with pytest.raises(ValidationError, match="symbol"):
            _verdict(symbol="贵州茅台")
