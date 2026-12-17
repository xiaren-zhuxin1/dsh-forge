"""数据契约。

整个系统的地基。所有闸门的判定都基于这里的结构。

设计约束（来自 DeepSeek 的约束解码能力，见 DESIGN.md §4.1）：

* 所有字段必填（required），缺失语义用 ``None`` / ``null`` 表达。
* 不使用 ``minLength`` / ``maxLength`` / ``minItems`` / ``maxItems``（服务端不支持），
  这些约束只保留在本地 pydantic 校验里 —— 服务端保证形状，本地保证语义。
* ``format: date`` 服务端不一定认，导出时转成 ``pattern``。

改动这里的任何字段都会让已落盘的 Verdict 失效，务必同步 ``SCHEMA_VERSION``。
"""

from __future__ import annotations

import copy
import re
from collections.abc import Iterator
from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

SCHEMA_VERSION = "1.2"
#: 仍被接受的旧契约。1.1 = literal（模型手写数值/引文，闸门事后校验）；
#: 1.2 = pointer（数值/引文不可表达，验证时从数据物化——编造在语法上不可能）。
SUPPORTED_SCHEMA_VERSIONS = ("1.1", "1.2")

Direction = Literal["bullish", "bearish", "neutral", "no_call"]
ExprFn = Literal["last", "sum", "mean", "pct", "ratio", "share", "streak"]
CmpOp = Literal["gt", "ge", "lt", "le", "eq", "neq", "between"]
SupportKind = Literal["direction", "confidence", "context"]
EvidenceKind = Literal["numeric", "text"]
EvidenceMode = Literal["literal", "pointer"]

_NEEDS_FIELD = frozenset({"last", "sum", "mean", "pct", "share", "streak"})
_NEEDS_WINDOW = frozenset({"sum", "mean", "pct", "share", "streak"})


class Expr(BaseModel):
    """一次数据取值。

    fn 的取值：last=最近一期值；sum=最近 window 期合计；mean=最近 window 期均值；
    pct=相对 **window 期前** 的变化率（返回小数，需要 window+1 期数据）；
    ratio=与 denominator 的比值；share=最近 window 期合计中的占比；
    streak=末尾连续同号的期数。
    除 ratio 外都需要 field；last 之外都需要 window；ratio 需要 denominator。

    注意 pct 的 window 是**间隔数**而不是数据点数。只有 5 期数据时 window 最大为 4。
    sum / mean / share / streak 的 window 则是数据点数。

    asof 省略时按 Verdict.asof（结论基准日）取值，**不是** evidence.asof。
    两者可以不同：引用三天前的单日值作为证据时，"近三日合计"仍从基准日往前数。
    """

    model_config = ConfigDict(extra="forbid")

    fn: ExprFn
    field: str | None = None
    window: int | None = None
    denominator: str | None = None
    asof: date | None = None

    @model_validator(mode="after")
    def _check_arity(self) -> Expr:
        if self.fn in _NEEDS_FIELD and not self.field:
            raise ValueError(f"fn={self.fn!r} 需要 field")
        if self.fn in _NEEDS_WINDOW:
            if self.window is None:
                raise ValueError(f"fn={self.fn!r} 需要 window")
            if self.window < 1:
                raise ValueError("window 必须 >= 1")
        if self.fn == "ratio" and not self.denominator:
            raise ValueError("fn='ratio' 需要 denominator")
        return self


class Assertion(BaseModel):
    """一条可求值的布尔断言。

    这是本系统的核心：``statement`` 给人看，``assertion`` 给机器算。
    "主力资金持续流入" 无法判定；``sum(net_inflow_main, 3) > 0`` 可以。

    ``unit`` 只写**量纲**（CNY / share / percent / times / ratio / rank / point / code），
    不要用它表达语义。实测有模型写成 ``CNY_zero_baseline``，想说明"净额以 0 为基准"——
    那是 statement 该讲的事，塞进 unit 会让 F103 判为口径不一致。
    """

    model_config = ConfigDict(extra="forbid")

    op: CmpOp
    lhs: Expr
    rhs: Expr | float
    rhs_high: float | None = None
    unit: str = "CNY"

    @model_validator(mode="after")
    def _check_bounds(self) -> Assertion:
        if self.op == "between":
            if self.rhs_high is None:
                raise ValueError("op='between' 需要 rhs_high")
            if isinstance(self.rhs, Expr):
                raise ValueError("op='between' 的 rhs 必须是数值")
            if self.rhs_high < self.rhs:
                raise ValueError("rhs_high 必须 >= rhs")
        return self

    def iter_exprs(self) -> Iterator[Expr]:
        """遍历断言里出现的所有取值表达式。"""
        yield self.lhs
        if isinstance(self.rhs, Expr):
            yield self.rhs


class Evidence(BaseModel):
    """一条依据。

    两种表示（由 Verdict.evidence_mode 决定）：

    * ``literal``（schema 1.1，旧）：numeric 手写 ``field+asof+value``，
      text 手写 ``doc_id+span+quote``，G2/G3 事后复算抓编造。
    * ``pointer``（schema 1.2，新）：numeric 只给 ``field+asof``（value 必须 null），
      text 只给 ``doc_id+span``（quote 必须 null）。数值与引文在验证时由程序
      从数据包/文档**物化**——模型永远不"写"事实，只"指"事实。
      编造数字、改写引文这两个动作在语法上不存在。

    ``span`` 是 **Python 字符串下标（字符）**，从 0 开始、左闭右开，
    不是 UTF-8 字节偏移 —— 中文一个字算 1 个位置、3 个字节。

    完整性检查（literal 必须有 value/quote、pointer 必须没有）在 Verdict 层做，
    因为 Evidence 自己不知道所属结论的表示模式。
    """

    model_config = ConfigDict(extra="forbid")

    kind: EvidenceKind
    # numeric
    source: str | None = None
    field: str | None = None
    asof: date | None = None
    value: float | None = None
    # text
    doc_id: str | None = None
    span: list[int] | None = Field(
        default=None,
        description="引用在文档中的字符区间 [start, end)，左闭右开；中文按字符计，不按字节",
    )
    quote: str | None = None

    @model_validator(mode="after")
    def _check_shape(self) -> Evidence:
        if self.kind == "numeric":
            missing = [
                name
                for name in ("field", "asof")
                if getattr(self, name) is None
            ]
            if missing:
                raise ValueError(f"numeric evidence 缺少 {missing}")
        else:
            if not self.doc_id:
                raise ValueError("text evidence 需要 doc_id")
            if not self.span or len(self.span) != 2:
                raise ValueError("text evidence 需要长度为 2 的 span")
            start, end = self.span
            if start < 0 or end <= start:
                raise ValueError(f"span={(start, end)} 非法：要求 0 <= start < end")
            if self.quote is not None and end - start != len(self.quote):
                raise ValueError(
                    f"span={(start, end)} 与 quote 长度 {len(self.quote)} 不一致"
                )
        return self


class Claim(BaseModel):
    """一条结论分支：一句人话 + 一个可求值断言 + 若干依据。"""

    model_config = ConfigDict(extra="forbid")

    statement: str
    assertion: Assertion
    evidence: list[Evidence] = Field(min_length=1)
    supports: SupportKind = "context"
    rule_id: str | None = None


class Plan(BaseModel):
    """交易计划（可选，v0.16.0）。

    为什么进契约：伊利那份已交付结论里写着「风险收益比约 1:3（33.9 买入 /
    33.3 止损 / 36.8 目标）」，按它自己的三个数算是 1:4.83——偏差 61%，
    而这句话躺在「未经校验」区，门禁完全看不见。把价位结构化后，排序与
    赔付比变成确定性算术，模型不能再靠自己嘴算。
    """

    model_config = ConfigDict(extra="forbid")

    #: 计划买入区间（下沿 / 上沿）。单点买入时两者填同一数。
    buy_low: float
    buy_high: float
    #: 止损价（必须低于买区下沿）。
    stop: float
    #: 目标价（必须高于买区上沿）。
    target: float

    @model_validator(mode="after")
    def _check_finite(self) -> Plan:
        for name in ("buy_low", "buy_high", "stop", "target"):
            value = getattr(self, name)
            if value != value or value in (float("inf"), float("-inf")):
                raise ValueError(f"plan.{name} 必须是有限数值")
            if value <= 0:
                raise ValueError(f"plan.{name} 必须为正数（A 股价格）")
        return self

    @property
    def entry_mid(self) -> float:
        return (self.buy_low + self.buy_high) / 2

    @property
    def risk(self) -> float:
        return self.entry_mid - self.stop

    @property
    def reward(self) -> float:
        return self.target - self.entry_mid

    @property
    def reward_risk(self) -> float | None:
        """赔付比（收益/风险）。风险为 0 时无意义，返回 None。"""
        return self.reward / self.risk if self.risk > 0 else None


class Verdict(BaseModel):
    """模型的最终结论。"""

    model_config = ConfigDict(extra="forbid")

    #: 默认仍是 1.1（literal，兼容存量）；显式声明 "1.2" 进入指针模式。
    schema_version: str = "1.1"
    #: 依据表示模式。literal=模型手写数值/引文（事后校验）；
    #: pointer=只给坐标，数值/引文由验证器物化（编造不可表达）。
    #: 与 schema_version 绑定：1.2 ⇔ pointer。
    evidence_mode: EvidenceMode = "literal"
    #: 结论的标的。必须进契约：没有它，同一份数字可以被改个标签当成另一只股票发布，
    #: 收据也无法证明"这份结论讲的是谁"。格式：600000 / sh600000 / 600000.SH。
    symbol: str
    asof: date
    direction: Direction
    confidence: float = Field(ge=0.0, le=1.0)
    horizon: str
    summary: str = ""
    claims: list[Claim] = Field(min_length=1)
    invalidation: str
    #: 可执行失效条件（可选，v0.13.0）。结构化 Assertion，判决台账结算时求值：
    #: 触发 → 该判断记为 invalidated。与 invalidation 文本并存——文本给人读，
    #: 表达式给机器结算。缺省 None 时结算只按方向对错判定。发布时不强制求值，
    #: 但台账 record 会校验其字段已注册（否则结算无从复算）。
    invalidation_expr: Assertion | None = None
    #: 交易计划（可选，v0.16.0）。给了就进入确定性算术校验（L207 排序 /
    #: L208 赔付比一致），并出现在报告的「交易计划」区（赔付比由程序算）。
    #: 不给时行为与旧版完全一致。
    plan: Plan | None = None
    data_gaps: list[str] = Field(default_factory=list)
    methodology: list[str] = Field(default_factory=list)
    #: 本回合实际回答用户的问题（渲染在答复末尾的「本回合实际回答」区）。
    #: 典型场景：用户问盘中快照 / 大盘 / 事实查询，门禁只能签 A 股个股日线 verdict，
    #: 模型被迫把 verdict 顶在答复位置——用户问 A 答了 B。这一段让模型把"用户到底
    #: 问了什么、本回合实际回答了什么"写明，render 原样印出，不参与校验。
    chat_note: str = ""

    @model_validator(mode="before")
    @classmethod
    def _sync_evidence_mode(cls, data: Any) -> Any:
        """未显式给 evidence_mode 时按 schema_version 推导（1.2 → pointer）。"""
        if isinstance(data, dict) and data.get("evidence_mode") is None:
            ver = data.get("schema_version", "1.1")
            data = {**data, "evidence_mode": "pointer" if ver == "1.2" else "literal"}
        return data

    @field_validator("symbol")
    @classmethod
    def _check_symbol(cls, value: str) -> str:
        raw = str(value).strip().lower()
        if raw.endswith((".sh", ".sz", ".bj")):
            raw = raw[-2:] + raw[:-3]
        if not re.fullmatch(r"(?:sh|sz|bj)?\d{6}", raw):
            raise ValueError(
                f"symbol={value!r} 不是合法标的：要 6 位代码，可带 sh/sz/bj 前缀"
                f"（如 600000 / sh600000 / 600000.SH）"
            )
        return raw

    @model_validator(mode="after")
    def _check_verdict(self) -> Verdict:
        if not self.horizon.strip():
            raise ValueError("horizon 不能为空")

        if not self.invalidation.strip():
            raise ValueError("invalidation 不能为空 —— 写不出失效条件就不是判断")

        # 表示模式与契约版本绑定：1.2 ⇔ pointer。
        if (self.schema_version == "1.2") != (self.evidence_mode == "pointer"):
            raise ValueError(
                "schema_version 与 evidence_mode 不匹配："
                "1.2 必须 pointer（数值/引文不可手写），1.1 必须 literal"
            )

        # 依据完整性按模式检查（Evidence 层不知道自己所属结论的模式）。
        for index, claim in enumerate(self.claims):
            for ei, evidence in enumerate(claim.evidence):
                where = f"claims[{index}].evidence[{ei}]"
                if self.evidence_mode == "literal":
                    if evidence.kind == "numeric" and evidence.value is None:
                        raise ValueError(f"{where}: numeric evidence 缺少 ['value']（literal 模式）")
                    if evidence.kind == "text" and evidence.quote is None:
                        raise ValueError(f"{where}: text evidence 缺少 quote（literal 模式）")
                else:
                    if evidence.kind == "numeric" and evidence.value is not None:
                        raise ValueError(
                            f"{where}: pointer 模式禁止手写 value —— "
                            f"数值由验证器按 field+asof 从数据包物化，写 null"
                        )
                    if evidence.kind == "text" and evidence.quote is not None:
                        raise ValueError(
                            f"{where}: pointer 模式禁止手写 quote —— "
                            f"引文由验证器按 doc_id+span 从原文物化，写 null"
                        )

        if self.direction != "no_call":
            if not any(c.supports == "direction" for c in self.claims):
                raise ValueError(
                    f"direction={self.direction!r} 但没有任何 supports='direction' 的 claim"
                )
        if self.direction == "no_call" and self.confidence > 0.0:
            # no_call 时置信度应归零，否则前端展示会误导
            raise ValueError("direction='no_call' 时 confidence 必须为 0")

        # 未来函数：任何依据都不能晚于结论基准日。
        # 量化系统里这是致命错误 —— 用"明天"的数据判断今天。
        for index, claim in enumerate(self.claims):
            for evidence in claim.evidence:
                if evidence.kind == "numeric" and evidence.asof and evidence.asof > self.asof:
                    raise ValueError(
                        f"claims[{index}] 引用了 {evidence.asof} 的数据，"
                        f"晚于基准日 {self.asof}（未来函数）"
                    )
            for expr in claim.assertion.iter_exprs():
                if expr.asof and expr.asof > self.asof:
                    raise ValueError(
                        f"claims[{index}] 的断言按 {expr.asof} 取值，"
                        f"晚于基准日 {self.asof}（未来函数）"
                    )
        return self


# --------------------------------------------------------------------------- #
# JSON Schema 导出
# --------------------------------------------------------------------------- #

_DROP_KEYWORDS = ("minLength", "maxLength", "minItems", "maxItems", "uniqueItems")
_DATE_PATTERN = r"^\d{4}-\d{2}-\d{2}$"


def _inline_refs(node: Any, defs: dict[str, Any]) -> Any:
    """把 $ref 就地展开。

    DeepSeek 声称支持 ``$ref`` / ``$def``，但具体命名的兼容性没有把握；
    本模型的嵌套层级很浅、无递归，直接展开最保险。
    """
    if isinstance(node, dict):
        if "$ref" in node:
            ref = node["$ref"]
            name = ref.rsplit("/", 1)[-1]
            target = defs.get(name)
            if target is None:
                raise ValueError(f"无法解析 $ref: {ref}")
            merged = copy.deepcopy(target)
            for key, value in node.items():
                if key != "$ref":
                    merged[key] = value
            return _inline_refs(merged, defs)
        return {key: _inline_refs(value, defs) for key, value in node.items()}
    if isinstance(node, list):
        return [_inline_refs(item, defs) for item in node]
    return node


def _strictify(node: Any) -> Any:
    """补 required / additionalProperties，去掉服务端不支持的 keyword。"""
    if isinstance(node, dict):
        fmt = node.pop("format", None)
        if fmt == "date":
            node.setdefault("pattern", _DATE_PATTERN)
        for keyword in _DROP_KEYWORDS:
            node.pop(keyword, None)
        # title 是给文档生成器看的，对约束解码无用，白占 token
        node.pop("title", None)

        if "properties" in node:
            node["additionalProperties"] = False
            node["required"] = list(node["properties"].keys())

        for value in node.values():
            _strictify(value)
    elif isinstance(node, list):
        for item in node:
            _strictify(item)
    return node


def json_schema_strict(model: type[BaseModel], *, inline: bool = True) -> dict[str, Any]:
    """导出可直接喂给 DeepSeek ``text.format.json_schema`` 的 schema。

    - 所有 object 的 properties 全部进 required，缺失用 null 表达
    - ``additionalProperties: false``
    - 去掉 ``minLength`` / ``maxItems`` 等不支持的 keyword
    - ``format: date`` 转成 ``pattern``
    - 默认展开 ``$ref``，避免 ``$defs`` 命名的兼容问题
    """
    schema = model.model_json_schema()

    defs = schema.pop("$defs", {})
    if inline and defs:
        schema = _inline_refs(schema, defs)

    schema.pop("title", None)
    return _strictify(schema)
