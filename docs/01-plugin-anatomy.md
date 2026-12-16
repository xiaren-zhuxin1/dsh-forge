# 插件解剖

DSH 的插件单位是 **bundle**：一个包形状的目录，`package.json` 声明 `dsh.bundle.patch`，patch 往 profile 插件表插一行；那一行激活一个 Cordis 插件，插件通过 `ctx` 注册能力。

```
packages/echo-tool/
├── package.json          manifest：name / version / exports / files / dsh
├── cordis.patch.yml      往 profile 插件表插行
├── index.js              薄入口：apply(ctx, config)，只做注册
├── lib/                  实现模块（需要时）
├── client.js             UI 插件才有：不过构建的客户端半区
├── test/*.test.mjs       回归门（node:test）
├── locale/en.json + zh.json
├── docs/DETAIL.md        详情页：功能 / 用法 / 限制
├── icon.svg
└── CHANGELOG.md          首个版本段 = registry 版本
```

## 1. manifest

```json
{
  "name": "@forge/echo-tool",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./index.js",
    "./client": "./client.js",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg"
  },
  "files": ["index.js", "client.js", "cordis.patch.yml", "locale/*.json", "docs", "icon.svg"],
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": { "platform": "web", "immediately": true, "inject": ["@deepseek-ai/dsh-client-ui-conversation"] }
  }
}
```

| 字段 | 作用 | 约束 |
| --- | --- | --- |
| `name` | 包名，patch 行的 `name` 就是它 | 全局唯一，`@forge/<slug>` |
| `type` | 模块形态 | `module` |
| `exports["."]` | Host 入口 | 必须存在，否则无法激活 |
| `exports["./client"]` | Web 入口 | 只有声明 `dsh.client` 才需要 |
| `dsh.bundle.patch` | patch 路径 | 缺了就不算 bundle |
| `dsh.client` | `platform` / `immediately` / `inject` | 平台目前只有 `web`；UI 插件用 `immediately: true` |
| `files` | 发布时带的文件 | 目录安装不生效，发布前必须核对 |
| `private` | 防误发 npm | 本地插件 `true` |

## 2. patch 方言

一个 patch 文件可以是**一个映射**或**映射的数组**（模板用数组）：

```yaml
# 插入新行
- insert:
    - id: echo-tool          # 行 id，全局唯一；插件开关按它记
      name: '@forge/echo-tool'
      config: {}             # 传给 apply 的第二个参数

# 覆盖已存在的行（无 insert，用 id 定位）
- id: echo-tool
  disabled: false
```

- 行字段只有 `id`、`name`、`config`、`disabled`、`inject`、`intercept`、`isolate`、`group`。
- **`config` 是整体替换，不是深合并**；覆盖已有行时要重述全部字段。
- `disabled` 接受布尔、`null` 或 `!!js` 表达式（在 Loader 上下文求值）。
- 无 `insert` 但有 `id` 的是"改行"；匹配不到行的 patch 会被警告后跳过。

## 3. Host 半区

两种形态，不要混用：

```js
// A. 函数式（本仓库默认）
export const name = 'echo-tool'
export const inject = ['tools']          // 声明依赖的服务
export function apply(ctx, config) {
  ctx.tools.register({ /* 见下 */ })
}
```

```js
// B. 默认导出服务类，Cordis 当服务提供者
export default class Metrics extends Service { /* ... */ }
```

- 声明 `inject` 后，服务缺失时插件根本不激活——比代码里判空更早暴露问题。
- 注册在 `apply` 内完成；`ctx.tools.register(...)` 返回注销函数，卸载时框架回收；自建监听器用 `ctx.on`，自建副作用用 `ctx.effect` 并返回清理。
- `apply` 同步、幂等：不长跑任务，不假设只跑一次。

### 工具契约

```js
ctx.tools.register({
  name: 'forge_echo',
  description: 'Echo text back with its length and sha256. Use it to prove a Host tool plugin is reachable.',
  parameters: {
    text: { type: 'string', required: true, description: 'Text to echo. Any UTF-8 string.' },
    uppercase: { type: 'boolean', description: 'Return the echoed text in upper case.' },
  },
  output: {
    schema: {
      type: 'object', additionalProperties: false,
      properties: { text: { type: 'string', required: true }, length: { type: 'integer', required: true } },
    },
    render: (_args, value) => [{ type: 'text', text: `${value.text} (${value.length} chars)` }],
  },
  async execute(args) {
    const text = args.uppercase === true ? args.text.toUpperCase() : args.text
    return { text, length: [...text].length }
  },
})
```

- `parameters` 是隐式开放对象：键是属性名，`required: true` 标必填；参数规则写在该参数自己的 `description` 里。
- `output.schema` 与 `render` 同步演进；`render` 读的字段一定在 schema 里。
- `execute` 只返回 schema 声明的值；参数不合法抛 `ToolArgsError`，让模型看到可修正的失败。
- 描述写**行为**（做什么、何时用、返回什么），每条事实只说一次。
- 想要类型推断就把字面量换成 `defineTool({...})`（`@deepseek-ai/dsh-tools`），运行期形状一致。

### 可选 Config

```js
import z from '@deepseek-ai/schemastery'
export const Config = z.object({ maxFiles: z.number().default(4) })
```

声明后，行里的 `config` 在激活时按 schema 校验；写错类型是激活失败，而不是运行到一半才崩。这会把 `@deepseek-ai/schemastery` 变成真实依赖。

## 4. Web 半区

客户端代码不过构建，浏览器里的模块加载器直接读这个文件：

```js
window.__ModuleLoader__.load({
  id: '@forge/hello-dock',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    function Badge() { return h('div', null, 'dsh-forge') }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'hello-dock', order: 90,
        }, Badge))
      },
    }
  },
})
```

- `id` 必须等于包名；`factory` 返回标准客户端插件（`inject` + `apply`）。
- 不能写 `import`：依赖从 `factory(require)` 取。
- `ctx.slots.inject(slot, cb)` 等插槽就绪再挂；`register({ name, id, order }, Component)` 是挂载。
- 同 slot id 不代表代码已更新：改完刷新页面看到新内容才算验证。

## 5. 显示元数据

Plugin Manager 与 Settings **不激活插件**就读这些资源，所以必须静态可读。

| 资源 | 位置 | 规则 |
| --- | --- | --- |
| 标题 / 描述 | `locale/<lang>.json` 的 `meta.title` / `meta.description` | en + zh 都要；英文句首大写 |
| 详情正文 | `meta.detail` 指向的 Markdown | 默认回退 README；上限 1 MiB |
| 图标 | `exports["./icon"]` 或 manifest 顶层 `icon` | SVG/PNG/JPEG/WebP，≤ 256 KiB，留在包内 |

详情页只渲染纯 Markdown（不执行 HTML，相对链接显示为文本）；`meta.detail` 写错或超限会显示失败与 **Retry**，不会静默回退。

## 6. 什么时候不该写成插件

| 需求 | 更合适的形态 |
| --- | --- |
| 让 agent 按固定做法完成一类任务 | Skill（`skills/<slug>/SKILL.md`） |
| 换工具集 / 换 persona / 换系统提示 | Agent preset（不在本仓库范围） |
| 接外部 MCP 服务 | 配置型 bundle（只写 patch，无运行时逻辑） |
| 一次性行为 | 直接改会话，不必沉淀 |

## 常见故障对照

| 现象 | 多半是 |
| --- | --- |
| `validate` 报 registry / 索引不一致 | 手改了版本、changelog 或 registry；用 `release.mjs` / `sync-index.mjs` 重来 |
| 插件行 `disabled` / `overridden` | 高优先级 patch 层赢了；查同 `id` 的行 |
| 装完 `restart-required` | 替换已装包必须重启才加载新的 JS 模块代 |
| 工具不在列表 | 少 `inject: ['tools']`，或 `ctx.tools.register` 没在 `apply` 里跑到 |
| 页面无元素 | `dsh.client.immediately`、`exports["./client"]`、插槽名三者之一错 |
| 图标空白 | 路径出包、超 256 KiB，或字节不是声明格式 |
| 详情页失败 + Retry | `meta.detail` 路径错或文件超 1 MiB |

版本、发布、破坏性契约见 [约定与版本](03-conventions.md#版本)。