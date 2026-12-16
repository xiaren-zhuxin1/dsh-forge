# echo-tool 变更记录

格式：`## [x.y.z] - YYYY-MM-DD`，段落用 Added / Changed / Fixed / Removed。版本必须与 `registry/units.json` 及 `package.json` 一致。

## Unreleased

## [0.1.0] - 2026-12-16

### Added

- 注册 `forge_echo`：回显文本，返回 `text` / `length`（按 Unicode 码点计）/ `sha256`。
- `uppercase` 参数：转大写后再回显，hash 基于最终返回的文本。
- 零依赖实现：只用 `node:crypto`，直接交满足 `ToolDefinition` 形状的对象，不引入 `@deepseek-ai/dsh-tools`。