# 固定标签页标题

把浏览器标签页的标题钉在一个固定名字上（默认 `DeeSeek Harness`），不再随当前会话标题变化。

## 功能

- 挂载后把 `document.title` 写成 `FIXED_TITLE`（`client.js` 顶部的常量）。
- 用 `MutationObserver` 盯住 `<head>`：官方 `DocumentTitle` 在切换会话、打开面板时、或其他插件再写标题时，都会被改回固定值。
- 往 `shell.overlay` 列表槽位注册一个返回 `null` 的组件，不渲染任何 DOM，不改布局、不接管 `root` 槽位。
- Host 半区为空：`index.js` 的 `apply()` 不注册任何能力。

## 用法

1. 把 `packages/fixed-title` 装进当前 profile（**Plugins** > **Add plugin**，选这个目录）。
2. 确认插件行 `fixed-title` 是 `enabled`。
3. 刷新页面：标签页标题显示 `DeeSeek Harness`；切换会话后仍保持不变。
4. 换名字：改 `client.js` 顶部的 `FIXED_TITLE`，刷新页面（同一 slot id 不代表新代码已生效，要看到新名字才算）。

## 限制

- 标题是源码常量，没有配置项，也没有 `Config` schema：客户端清单不下发 Loader `config`，不走 Host schema 的字段到不了浏览器。
- 停用或卸载插件后，观察者立即断开；标题在下一次官方组件写入（切换会话、刷新页面）时恢复原生行为，不会立刻跳回。
- 本插件独占标签页标题：其他插件想加未读数、状态前缀之类的标题改动都会被覆盖。
- 依赖 `@deepseek-ai/dsh-client-ui-layout` 声明的 `shell.overlay` 槽位；该槽位不存在时插件不挂载，标题保持原生行为。
- 已通过桩环境单元测试验证标题钉住、恢复与槽位注册；**未做真实浏览器可视验证**（本机无浏览器控制），装进 profile 后行状态为 `enabled`。
