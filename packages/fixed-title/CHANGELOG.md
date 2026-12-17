# fixed-title 变更记录

格式：`## [x.y.z] - YYYY-MM-DD`，段落用 Added / Changed / Fixed / Removed。版本必须与 `registry/units.json` 及 `package.json` 一致。

## Unreleased

## [0.1.0] - 2026-12-17

### Added

- 把浏览器标签页标题钉在 `DeeSeek Harness`：往 `shell.overlay` 列表槽位注册不渲染 DOM 的组件，挂载时写 `document.title`，`MutationObserver` 把会话标题等后续写入改回固定值。
- Host 半区留空：`apply()` 不注册任何能力，标题固定在 `client.js` 完成。
- 单元测试覆盖：标题钉住、会话标题写入被拦回、空常量回退产品名、卸载后恢复、槽位注册与不渲染 DOM。
