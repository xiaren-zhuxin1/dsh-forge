# hello-dock 变更记录

格式：`## [x.y.z] - YYYY-MM-DD`，段落用 Added / Changed / Fixed / Removed。版本必须与 `registry/units.json` 及 `package.json` 一致。

## Unreleased

## [0.1.0] - 2026-12-16

### Added

- 往 `conversation.composer.dock` 插槽注册 `hello-dock` 徽章组件（纯展示，不读会话状态）。
- 客户端模块走 `window.__ModuleLoader__.load({ id, factory })`，不经构建。
- Host 半区留空：`apply()` 不注册任何能力，渲染全在 `client.js`。