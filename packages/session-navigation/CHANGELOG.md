# session-navigation 变更记录

格式：`## [x.y.z] - YYYY-MM-DD`，段落用 Added / Changed / Fixed / Removed。版本必须与 `registry/units.json` 及 `package.json` 一致。

## Unreleased

## [0.3.2] - 2026-12-17

### Fixed

- 修复开启 `dsh-smooth-stream` 打字机输出时悬浮菜单仍被取消：不再监听 `scroll`（会话自动跟随滚动会持续触发），菜单为 fixed 定位无需随滚动关闭；`mouseleave` 先按指针坐标判断，按钮节点被重渲染替换时不会误关。

## [0.3.1] - 2026-12-17

### Fixed

- 修复当前会话流式输出（走马灯刷新）时，鼠标悬浮近期会话按钮导致下拉菜单反复被取消、闪烁无法选择：悬浮开关与延时器从组件内移到插件级 controller，组件重建不再重置状态；关闭判断改用指针坐标 + `elementFromPoint`，不再依赖某个具体 DOM 节点。

## [0.3.0] - 2026-12-17

### Added

- 页面重新打开/刷新后侧边栏默认收起：等 AppFrame 挂载完成后检查，展开状态则调用一次 `ctx.layout.toggleSidebar()`；已是收起状态则不动。常量 `COLLAPSE_SIDEBAR_ON_START` 可关闭。

## [0.2.0] - 2026-12-17

### Added

- 鼠标悬浮「切换近期会话」按钮 110ms 后直接弹出最近会话下拉菜单（最多 8 条），点击即切换；移出 180ms 后自动收起，菜单底部可进入完整搜索面板。

## [0.1.0] - 2026-12-17

### Added

- 近期会话切换面板：头部按钮 + 快捷键（`Ctrl/Cmd+Shift+K`，Linux Web `Ctrl+Shift+,`），本地搜索、置顶分组、键盘导航。
- 侧边栏收起时的 Logo 悬浮临时展开：只在精确指针、1024px 以上生效，移出自动收起。
- 面板样式跟随主题令牌：`bg-mask-2` 遮罩、`bg-layer-2` + 3% 品牌色面板、`elevation-prominent` 阴影；深色主题降低遮罩强度并加 5% 品牌色。
- 单元测试覆盖：三个插槽注册、包名一致、CSS 只用主题令牌且不含硬编码颜色。
