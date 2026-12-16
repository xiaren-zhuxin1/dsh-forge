# Forge 工位徽章

在会话输入框下方的 composer dock 插槽里挂一枚纯展示徽章。它不读会话状态、不发请求，唯一作用是让「插件装上并加载了」这件事肉眼可见。

## 功能

- 在 `conversation.composer.dock` 插槽内渲染一个圆角小标签，内容是 `dsh-forge`。
- 悬停显示提示「dsh-forge · UI 插件链路已连通」。
- 不占用 Host 能力：`index.js` 的 `apply()` 是空的，渲染全在 `client.js`。

## 用法

1. 把 `packages/hello-dock` 装进当前 profile（**Plugins** > **Add plugin**，选这个目录）。
2. 确认插件行是 `enabled`，且 fiber 状态正常。
3. 开一个新会话或刷新页面，看输入框下方是否出现 `dsh-forge` 徽章。
4. 想确认热更新：改 `client.js` 里的文字，刷新页面再看——同一 slot id 不代表新代码已生效，要看到新文字才算。

## 限制

- 纯展示，没有配置项，也没有 `Config` schema。
- 依赖 `@deepseek-ai/dsh-client-ui-conversation` 提供 `conversation.composer.dock`；插槽不存在时 `ctx.slots.inject` 不会挂载，页面不会报错但也没有徽章。
- 徽章用固定颜色写死，不跟随主题令牌；换主题时观感可能偏亮或偏暗。