# 项目层（projects/）

`projects/<name>/` 放**完整的上游工具项目快照**：不是 DSH 单元，不进 `registry/units.json`，不走 `release.mjs` 的版本 / tag 流程。
用于把与 DSH 插件强相关的整套工具（如 caliper）放在一个仓库里看、改、对照——项目入口、README、测试都在目录内。

| 项目 | 上游 | 同步基线 |
| --- | --- | --- |
| `projects/caliper/` | `xiaren-zhuxin1/caliper` | `26b7b88`（2026-12-12，v0.16.2） |

目录内文档入口： [projects/caliper/docs/INDEX.md](../projects/caliper/docs/INDEX.md)。

## 规则

- 原样收：保留项目自己的 `pyproject.toml` / `src/` / `tests/` / `docs/` 结构，不套 01/02 的插件或 Skill 单元外形。
- 项目层不参与 `node scripts/validate.mjs` 的单元校验（它只看 `packages/` 和 `skills/`），也不入 `registry/units.json`。
- 改项目就在本目录改，在项目内跑它的测试：`cd projects/caliper && pip install -e ".[dev]" && pytest -q`。
- 项目层不是 `packages/` 或 `skills/` 的替代；新增 DSH 插件/Skill 仍按 01/02 的单元规矩。
