"""字段与方法论的元数据注册表。

这一层解决的问题是 DESIGN.md 里的 F2（口径错配）—— 数字真实存在，但用错了口径：

* 三季报的**累计**营收当**单季**用
* **不复权**价跨除权日算涨跌幅
* **万元**当**亿元**放进同一个算式
* **季频**财务数据去支撑**明日**走势

这类错误能通过任何"数值对不对"的检查，只能靠元数据拦。
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field

from .schema import Assertion, Expr

Freq = Literal["tick", "daily", "weekly", "monthly", "quarter", "year"]
Accumulation = Literal["point", "cumulative", "period"]
Adjust = Literal["none", "qfq", "hfq"]
Unit = Literal[
    "CNY",      # 人民币金额（元）
    "share",    # 股数（已从"手"换算，1 手 = 100 股）
    "percent",  # 百分比，标准单位是小数：3.5% 存为 0.035
    "times",    # 倍数（PE/PB）
    "ratio",    # 无量纲比值（复权因子）
    "rank",     # 排名序号，越小越强
    "point",    # 指数点位
    "code",     # 状态码 / 枚举
    "text",     # 文本，不参与数值运算
]
SignConvention = Literal["signed", "positive_only", "direction_field"]
Category = Literal[
    "price", "volume", "flow", "valuation", "financial", "index", "industry", "event"
]

#: 每种频率大约跨多少个**交易日**。
#:
#: 必须与 ``parse_horizon`` 的输出同单位（交易日），否则月频字段（20 交易日）
#: 判断"1 个月"（也是 20 交易日）会被误判为频率不足。
FREQ_TRADING_DAYS: dict[str, int] = {
    "tick": 0,
    "daily": 1,
    "weekly": 5,
    "monthly": 20,
    "quarter": 60,
    "year": 250,
}


class FieldSpec(BaseModel):
    """一个数据字段的完整口径声明。"""

    model_config = ConfigDict(extra="forbid")

    key: str
    name_zh: str
    category: Category
    freq: Freq
    accumulation: Accumulation = "point"
    adjust: Adjust = "none"
    unit: Unit
    #: 表中数值 × scale = 标准单位下的数值。以"亿元"存储则 scale=1e8；
    #: 百分比以 3.5 表示则 scale=0.01（标准单位是小数）。
    scale: float = 1.0
    sign_convention: SignConvention = "signed"
    can_be_negative: bool = True
    #: 该字段的取值最多能"回溯"多久仍有说明力。超出即 L204 证据过期。
    max_lookback_days: int = 30
    aliases: list[str] = Field(default_factory=list)
    notes: str | None = None

    @property
    def freq_days(self) -> int:
        """以交易日计的频率间隔。"""
        return FREQ_TRADING_DAYS[self.freq]

    def check_horizon(self, horizon_days: int) -> str | None:
        """F102：字段的时间精度够不够支撑这个判断周期。

        日频数据判断 5 日走势：够；季频财务判断明日走势：不够。
        返回 ``None`` 表示通过，否则返回可直接展示给模型的说明。
        """
        if self.freq_days > horizon_days:
            return (
                f"字段 {self.key}（{self.name_zh}）频率为 {self.freq}"
                f"（约 {self.freq_days} 个交易日一期），"
                f"无法支撑跨度 {horizon_days} 个交易日的判断"
            )
        return None

    def check_unit(self, declared: str) -> str | None:
        """F103：声明单位与字段标准单位是否一致。"""
        if declared == self.unit:
            return None
        hint = (
            f"字段 {self.key}（{self.name_zh}）的标准单位是 {self.unit}，声明为 {declared}"
        )
        if self.scale != 1.0:
            hint += f"；该字段表中按 scale={self.scale:g} 缩放存储，请统一到标准单位后再比较"
        return hint

    def check_sign(self, value: float) -> str | None:
        if value < 0 and not self.can_be_negative:
            return f"字段 {self.key}（{self.name_zh}）不应为负，实际为 {value}"
        return None


class RuleSpec(BaseModel):
    """一套预设方法论。`Verdict.methodology` 与 `Claim.rule_id` 引用的就是它。"""

    model_config = ConfigDict(extra="forbid")

    id: str
    name_zh: str
    version: str = "1.0"
    inputs: list[str] = Field(default_factory=list)
    horizon_days: int = 5
    max_lookback_days: int = 30
    description: str = ""


class ConsistencyIssue(str):
    """一条口径问题。

    继承 ``str``，所以可以直接当消息用（日志、异常、断言），
    同时携带 ``rule_id`` 让闸门能分类。
    """

    rule_id: str

    def __new__(cls, rule_id: str, message: str) -> ConsistencyIssue:
        obj = super().__new__(cls, message)
        obj.rule_id = rule_id
        return obj


class Registry:
    """字段 + 方法论 + 口径规则。所有闸门都从这里取元数据。"""

    def __init__(
        self,
        fields: dict[str, FieldSpec],
        rules: dict[str, RuleSpec],
        meta: dict[str, Any] | None = None,
    ) -> None:
        self._fields = fields
        self._rules = rules
        self._aliases: dict[str, str] = {}
        for spec in fields.values():
            for alias in spec.aliases:
                self._aliases[alias] = spec.key
        self.meta = meta or {}

    # ------------------------------------------------------------------ #
    # 加载
    # ------------------------------------------------------------------ #

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Registry:
        raw_fields = data.get("fields", [])
        raw_rules = data.get("rules", [])

        # 重复 key 必须吵出来 —— 静默覆盖会让口径表变成"看起来对了"的陷阱
        field_keys = [item["key"] for item in raw_fields]
        duplicates = {key for key in field_keys if field_keys.count(key) > 1}
        if duplicates:
            raise ValueError(f"字段 key 重复：{sorted(duplicates)}")

        rule_ids = [item["id"] for item in raw_rules]
        duplicate_rules = {rid for rid in rule_ids if rule_ids.count(rid) > 1}
        if duplicate_rules:
            raise ValueError(f"方法论 id 重复：{sorted(duplicate_rules)}")

        fields = {spec.key: spec for spec in (FieldSpec(**f) for f in raw_fields)}
        rules = {rule.id: rule for rule in (RuleSpec(**r) for r in raw_rules)}

        # 方法论引用的字段必须存在，否则线到 L204 才发现
        for rule in rules.values():
            missing = [key for key in rule.inputs if key not in fields]
            if missing:
                raise ValueError(f"方法论 {rule.id} 引用了未注册字段：{missing}")

        return cls(fields, rules, data.get("meta", {}))

    @classmethod
    def load(cls, path: str | Path) -> Registry:
        target = Path(path)
        raw = target.read_text(encoding="utf-8")
        data = yaml.safe_load(raw)
        if not isinstance(data, dict):
            raise ValueError(
                f"{target} 不是有效的口径表：顶层应为映射（含 fields / rules），"
                f"实际解析出 {type(data).__name__}"
            )
        return cls.from_dict(data)

    @classmethod
    def load_builtin(cls, name: str = "cn_equity") -> Registry:
        """加载包内自带的口径表。"""
        path = Path(__file__).parent / "data" / f"{name}.yaml"
        return cls.load(path)

    # ------------------------------------------------------------------ #
    # 查询
    # ------------------------------------------------------------------ #

    def resolve(self, key: str) -> str:
        """把别名解析成标准 key。未注册直接抛错 —— 不做模糊匹配。"""
        if key in self._fields:
            return key
        if key in self._aliases:
            return self._aliases[key]
        raise KeyError(f"字段 {key!r} 未在 Registry 注册")

    def field(self, key: str) -> FieldSpec:
        return self._fields[self.resolve(key)]

    def has_field(self, key: str) -> bool:
        return key in self._fields or key in self._aliases

    def independence_group(self, key: str) -> str:
        """L202 的独立性分组。

        同一类别的字段（例如 close 与 ma20、net_inflow_main 与
        net_inflow_large）来自同一批数据/同一套口径，不能因为字段名不同
        就当成两条独立证据。``Evidence.source`` 是模型自由文本，不能作为
        独立性依据；这里只信 Registry 里的类别。
        """
        return self.field(key).category

    def rule(self, rule_id: str) -> RuleSpec:
        if rule_id not in self._rules:
            raise KeyError(f"方法论 {rule_id!r} 未注册")
        return self._rules[rule_id]

    def has_rule(self, rule_id: str) -> bool:
        return rule_id in self._rules

    @property
    def fields(self) -> dict[str, FieldSpec]:
        return dict(self._fields)

    @property
    def rules(self) -> dict[str, RuleSpec]:
        return dict(self._rules)

    # ------------------------------------------------------------------ #
    # 批量一致性检查
    # ------------------------------------------------------------------ #

    def check_assertion(
        self, assertion: Assertion, horizon_days: int
    ) -> list[ConsistencyIssue]:
        """检查一条断言里所有字段的口径是否自洽。返回问题列表（空 = 通过）。"""
        problems: list[ConsistencyIssue] = []
        specs: list[FieldSpec] = []
        lhs = assertion.lhs

        for key in (lhs.field, lhs.denominator):
            if key is None:
                continue
            if not self.has_field(key):
                problems.append(ConsistencyIssue("F107", f"字段 {key!r} 未注册"))
                continue
            specs.append(self.field(key))

        # rhs 也可能是一个字段表达式，同样要接受口径检查
        if isinstance(assertion.rhs, Expr) and assertion.rhs.field:
            rhs_field = assertion.rhs.field
            if not self.has_field(rhs_field):
                problems.append(ConsistencyIssue("F107", f"字段 {rhs_field!r} 未注册"))
            else:
                specs.append(self.field(rhs_field))

        for spec in specs:
            # ratio / share / pct 会改变量纲，跳过单位一致性
            if lhs.fn not in ("ratio", "share", "pct"):
                issue = spec.check_unit(assertion.unit)
                if issue:
                    problems.append(ConsistencyIssue("F103", issue))

            issue = spec.check_horizon(horizon_days)
            if issue:
                problems.append(ConsistencyIssue("F102", issue))

        # F104：累计口径（年内累计，如 revenue）的聚合白名单。
        # 理论上只有 last（取最新一期）和同口径 ratio 是无条件成立的；
        # 跨期聚合会把"Q1 + 半年"这类重叠区间重复计入，结果必然失真。
        if lhs.field and self.has_field(lhs.field):
            spec = self.field(lhs.field)
            if spec.accumulation == "cumulative":
                window = lhs.window or 1
                if lhs.fn == "pct":
                    problems.append(
                        ConsistencyIssue(
                            "F104",
                            f"字段 {spec.key}（{spec.name_zh}）为年内累计口径，"
                            f"直接计算变化率会因报告期长短不同而失真；"
                            f"应改用单季口径（accumulation='period'）或声明同口径可比",
                        )
                    )
                elif lhs.fn in ("sum", "mean", "share", "streak") and window > 1:
                    why = {
                        "sum": "跨期求和会把重叠区间重复计入（Q1 收入 + 半年收入把 Q1 算了两遍）",
                        "mean": "跨期平均混合了长短不同的报告期，均值没有经济含义",
                        "share": "占比的分母把重叠区间重复计入，比例必然失真",
                        "streak": "累计值同年同号几乎必然连续，'连续 N 期为正'不构成 N 个独立证据",
                    }[lhs.fn]
                    problems.append(
                        ConsistencyIssue(
                            "F104",
                            f"字段 {spec.key}（{spec.name_zh}）为年内累计口径，"
                            f"fn={lhs.fn}(window={window}) 不成立：{why}。"
                            f"请改用单季口径字段，或只取最新一期（fn='last'）",
                        )
                    )
                elif lhs.fn == "ratio" and lhs.denominator and self.has_field(lhs.denominator):
                    denom = self.field(lhs.denominator)
                    if denom.accumulation != "cumulative":
                        problems.append(
                            ConsistencyIssue(
                                "F104",
                                f"ratio 的分子 {spec.key} 是年内累计口径，"
                                f"分母 {denom.key} 是 {denom.accumulation} 口径；"
                                f"累计/非累计混算的比值没有含义，两侧必须同口径",
                            )
                        )
            elif lhs.fn == "ratio" and lhs.denominator and self.has_field(lhs.denominator):
                denom = self.field(lhs.denominator)
                if denom.accumulation == "cumulative" and spec.accumulation != "cumulative":
                    problems.append(
                        ConsistencyIssue(
                            "F104",
                            f"ratio 的分母 {denom.key} 是年内累计口径，"
                            f"分子 {spec.key} 是 {spec.accumulation} 口径；"
                            f"两侧必须同口径，否则比值没有含义",
                        )
                    )
        return problems


# --------------------------------------------------------------------------- #
# horizon 解析
# --------------------------------------------------------------------------- #

_CN_DIGITS = {
    "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
    "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
}

_FIXED_HORIZON: dict[str, int] = {
    "当日": 1, "今日": 1, "明日": 1, "明天": 1, "次日": 1, "隔日": 1,
    "本周": 5, "一周": 5, "下周": 5,
    "短期": 5, "中期": 20, "长期": 60,
    "半年": 120, "一年": 250,
}

_UNIT_MULTIPLIER = {
    "交易日": 1, "日": 1, "天": 1,
    "周": 5, "月": 20, "季": 60, "年": 250,
}

_HORIZON_RE = re.compile(r"(\d+|[一二两三四五六七八九十]+)\s*(?:个)?(交易日|日|天|周|月|季|年)")

#: horizon 上限（交易日）。约两年。
#: 不设上限的话，"2026年" 会被解析成 506500 个交易日，
#: 然后拿着这个数字去过频率检查 —— 不崩，但结论毫无意义。
MAX_HORIZON_DAYS = 500


def _parse_cn_number(text: str) -> int:
    """解析 0–99 的中文数字。"十二" / "二十" / "二十五" / "三"。"""
    if text in _CN_DIGITS:
        return _CN_DIGITS[text]
    if "十" in text:
        head, _, tail = text.partition("十")
        tens = _CN_DIGITS.get(head, 0) if head else 1
        ones = _CN_DIGITS.get(tail, 0) if tail else 0
        return tens * 10 + ones
    return 0


def parse_horizon(text: str) -> int:
    """把 ``Verdict.horizon`` 的自然语言解析成**交易日数**。

    支持 "5个交易日" / "3天" / "两周" / "明日" / "中期" 等。
    解析不出来直接抛错 —— 宁可让模型重写，也不要猜一个数出来当判定依据。
    """
    raw = text.strip().replace(" ", "")
    if not raw:
        raise ValueError("horizon 为空")

    if raw in _FIXED_HORIZON:
        return _FIXED_HORIZON[raw]

    match = _HORIZON_RE.search(raw)
    if not match:
        raise ValueError(f"无法解析 horizon: {text!r}")

    number_text, unit = match.group(1), match.group(2)
    number = int(number_text) if number_text.isdigit() else _parse_cn_number(number_text)
    if number <= 0:
        raise ValueError(f"无法解析 horizon 中的数字: {text!r}")

    days = number * _UNIT_MULTIPLIER[unit]
    if days > MAX_HORIZON_DAYS:
        raise ValueError(
            f"horizon 过长（{days} 个交易日，上限 {MAX_HORIZON_DAYS}）: {text!r}"
        )
    return days
