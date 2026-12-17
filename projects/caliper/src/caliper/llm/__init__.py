"""LLM 接入层（DeepSeek）。

model split（DESIGN.md §7）：

    generate  deepseek-v4-pro  reasoning.effort=high   text.format=json_schema
    repair    deepseek-v4-pro  reasoning.effort=low
    nli       deepseek-flash   reasoning.effort=none   temperature=0
    counter   deepseek-flash   reasoning.effort=low

硬性约束：

1. 生成与判定不得共用同一上下文。校验请求体里不得出现 reasoning_content，
   也不得包含 statement 全文（只给证据原文 + 方向标签）。
2. 走 Responses API 的 text.format={"type":"json_schema",...}，不要用
   Chat Completions 的 json_object —— 后者只保证语法，且非 JSON 内容会被
   替换成空格，可能返回全空白 content 而 finish_reason 仍为 stop。
3. 每次都检查 response.status：completed / incomplete / failed。
   incomplete 时读 incomplete_details.reason（max_output_tokens / content_filter）。
4. 长固定内容（system + 方法论）放在最前，命中上下文缓存后输入成本可降约 98%。

未实测：本模块按官方文档实现，但未经真实调用验证。拿到 key 后先跑
``caliper smoke``，一次调用即可排掉 schema 兼容性风险。
"""

from .client import (
    MODEL_GENERATE,
    MODEL_VERIFY,
    DeepSeekClient,
    LLMError,
    extract_output_text,
    smoke,
)
from .generate import GenerationError, GenerationResult, generate_verdict
from .prompts import build_system, build_user_prompt

__all__ = [
    "DeepSeekClient",
    "GenerationError",
    "GenerationResult",
    "LLMError",
    "MODEL_GENERATE",
    "MODEL_VERIFY",
    "build_system",
    "build_user_prompt",
    "extract_output_text",
    "generate_verdict",
    "smoke",
]
