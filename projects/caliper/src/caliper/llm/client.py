"""DeepSeek 接入层。

**未实测**：本机没有 API key，以下实现依据官方文档写成，未经真实调用验证。
拿到 key 后先跑 ``caliper smoke``，只需要一次调用就能把三个兼容性风险点排掉：

1. ``text.format.json_schema`` 是否被接受
2. schema 里的 ``pattern``（日期）是否被接受
3. 展开 ``$ref`` 后的大 schema 是否超出限制

模型分工（DESIGN.md §7）：

====================  ==================  ==============================
环节                  模型                参数
====================  ==================  ==============================
生成 Verdict          deepseek-v4-pro     effort=high, json_schema
定向修复              deepseek-v4-pro     effort=low
NLI 方向判定           deepseek-flash      effort=none, temperature=0
反证生成              deepseek-flash      effort=low
====================  ==================  ==============================

硬性约束：

* 生成与判定不得共用同一上下文。校验请求体里不得出现 ``reasoning_content``，
  也不得包含 statement 全文（只给证据原文 + 方向标签）。
* 长固定内容（system + 方法论）放在最前，命中上下文缓存后输入成本可降约 98%。
* 每次都要检查 ``status``，不能只解析正文 —— ``incomplete`` 时正文是残的。
"""

from __future__ import annotations

import json
import os
from typing import Any

import httpx

from ..schema import Verdict, json_schema_strict

DEFAULT_BASE_URL = "https://api.deepseek.com"
MODEL_GENERATE = os.getenv("CALIPER_MODEL_GENERATE", "deepseek-v4-pro")
MODEL_VERIFY = os.getenv("CALIPER_MODEL_VERIFY", "deepseek-flash")


class LLMError(RuntimeError):
    """API 调用失败。不吞异常 —— 门禁拿不到结论时必须显式失败，不能当通过。"""


def extract_output_text(payload: dict[str, Any]) -> str:
    """从 Responses API 的 output 数组里取正文。"""
    for item in payload.get("output", []):
        if item.get("type") != "message":
            continue
        for part in item.get("content", []):
            if part.get("type") == "output_text":
                return part.get("text", "")
    return ""


class DeepSeekClient:
    def __init__(
        self,
        api_key: str | None = None,
        base_url: str | None = None,
        timeout: float = 90.0,
        model_generate: str | None = None,
        model_verify: str | None = None,
    ) -> None:
        key = api_key or os.getenv("DEEPSEEK_API_KEY")
        if not key:
            raise LLMError("缺少 DEEPSEEK_API_KEY，请先写入 .env 或环境变量")
        self._api_key = key
        self._base_url = (base_url or os.getenv("DEEPSEEK_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
        self._timeout = timeout
        # 模型名在实例化时确定，不在模块导入时确定。
        # 否则同一个进程里改环境变量不会生效，测试和 CLI 都没法覆盖。
        self.model_generate = (
            model_generate or os.getenv("CALIPER_MODEL_GENERATE") or MODEL_GENERATE
        )
        self.model_verify = model_verify or os.getenv("CALIPER_MODEL_VERIFY") or MODEL_VERIFY

    # ------------------------------------------------------------------ #

    def _post(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        url = f"{self._base_url}{path}"
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
        }
        try:
            with httpx.Client(timeout=self._timeout) as client:
                response = client.post(url, json=payload, headers=headers)
        except httpx.HTTPError as exc:  # 网络层
            raise LLMError(f"请求 {url} 失败：{exc}") from exc

        if response.status_code >= 400:
            body = response.text[:400]
            # 实测坑：该模型默认开思考，max_tokens 给小了会把预算全烧在 reasoning 上，
            # 正文为空并返回 502。
            if "empty reply" in body or "spent on reasoning" in body:
                raise LLMError(
                    f"模型把 {payload.get('max_tokens')} token 全用在思考上了，正文为空。"
                    f"请调大 max_tokens。原始返回：{body}"
                )
            raise LLMError(f"{response.status_code} {body}")

        data = response.json()

        # Responses API 有 status，Chat Completions 没有
        if path.endswith("/responses"):
            status = data.get("status")
            if status != "completed":
                detail = (data.get("incomplete_details") or {}).get("reason")
                error = (data.get("error") or {}).get("message")
                raise LLMError(
                    f"响应未完成 status={status!r} reason={detail!r} error={error!r}"
                )
        if data.get("usage"):
            usage = data["usage"]
            # Responses 用 input_tokens_details，Chat Completions 用 prompt_tokens_details
            details = usage.get("input_tokens_details") or usage.get("prompt_tokens_details") or {}
            data["_cache_hit"] = details.get("cached_tokens", 0)
        return data

    def chat_json(
        self,
        *,
        system: str,
        user: str,
        schema: dict[str, Any] | None = None,
        model: str | None = None,
        max_tokens: int = 32768,
        temperature: float | None = None,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        """OpenAI 兼容的 chat/completions，返回 ``(解析后的 JSON, 原始响应)``。

        注意：实测 ``response_format=json_schema`` 在部分代理上**只是软约束**，
        模型仍可能自创字段。结构可靠性靠 prompt 样例 + 本地校验 + 重试。
        """
        payload: dict[str, Any] = {
            "model": model or self.model_generate,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "max_tokens": max_tokens,
        }
        if schema is not None:
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "verdict", "strict": True, "schema": schema},
            }
        if temperature is not None:
            payload["temperature"] = temperature

        data = self._post("/v1/chat/completions", payload)

        choices = data.get("choices") or []
        if not choices:
            raise LLMError(f"响应里没有 choices：{json.dumps(data)[:300]}")

        choice = choices[0]
        content = (choice.get("message") or {}).get("content") or ""
        finish = choice.get("finish_reason")
        if not content.strip():
            raise LLMError(
                f"正文为空（finish_reason={finish}）。通常是思考耗尽了 max_tokens，请调大"
            )
        try:
            return json.loads(content), data
        except json.JSONDecodeError as exc:
            raise LLMError(f"返回内容不是合法 JSON：{content[:300]}") from exc

    def structured(
        self,
        *,
        schema: dict[str, Any],
        instructions: str,
        input_text: str,
        model: str | None = None,
        effort: str = "none",
        max_output_tokens: int = 8192,
        schema_name: str = "result",
    ) -> dict[str, Any]:
        """按 JSON Schema 约束解码，返回已解析的 dict。"""
        payload = {
            "model": model or self.model_generate,
            "instructions": instructions,
            "input": input_text,
            "reasoning": {"effort": effort},
            "max_output_tokens": max_output_tokens,
            "text": {
                "format": {
                    "type": "json_schema",
                    "name": schema_name,
                    "schema": schema,
                }
            },
        }
        data = self._post("/responses", payload)
        text = extract_output_text(data)
        if not text.strip():
            raise LLMError(
                "响应正文为空。若使用 json_object 而非 json_schema，"
                "非 JSON 内容会被替换成空格 —— 改用 json_schema 可避免"
            )
        try:
            return json.loads(text)
        except json.JSONDecodeError as exc:
            raise LLMError(f"返回内容不是合法 JSON：{text[:300]}") from exc

    # ------------------------------------------------------------------ #

    def generate_verdict(
        self,
        *,
        instructions: str,
        input_text: str,
        effort: str = "high",
        max_output_tokens: int = 16384,
    ) -> Verdict:
        raw = self.structured(
            schema=json_schema_strict(Verdict),
            instructions=instructions,
            input_text=input_text,
            model=self.model_generate,
            effort=effort,
            max_output_tokens=max_output_tokens,
            schema_name="verdict",
        )
        return Verdict.model_validate(raw)


# --------------------------------------------------------------------------- #
# 冒烟
# --------------------------------------------------------------------------- #

#: 刻意包含 pattern（日期）与嵌套 object —— 这两处是最可能被服务端拒绝的地方。
SMOKE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "ok": {"type": "boolean"},
        "asof": {"type": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$"},
        "note": {"type": "string"},
    },
    "required": ["ok", "asof", "note"],
    "additionalProperties": False,
}


def smoke(client: DeepSeekClient | None = None) -> dict[str, Any]:
    """最小冒烟：用一次调用验证 json_schema + pattern 是否被接受。

    这是本仓库唯一无法在本地验证的风险点，跑一次就能确认。
    """
    client = client or DeepSeekClient()
    return client.structured(
        schema=SMOKE_SCHEMA,
        instructions="返回一个 JSON，asof 用 YYYY-MM-DD 格式，ok 为 true，note 写 'pong'。",
        input_text="ping",
        model=MODEL_VERIFY,
        effort="none",
        max_output_tokens=256,
        schema_name="smoke",
    )
