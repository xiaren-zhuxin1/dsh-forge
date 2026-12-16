# 插件解剖：一个 DSH bundle 由什么组成

DSH 的插件单位是 **bundle**：一个 npm 包形状的目录，`package.json` 里声明 `dsh.bundle.patch`，patch 文件往 profile 的插件表里插一行。装上去之后，那一行会激活一个 Cordis 插件，插件通过 `ctx` 注册能力。

```
packages/echo-tool/
├── package.json          # manifest：name / version / exports / files / dsh
├── cordis.patch.yml      # 往 profile 插件表插行
├── index.js              # 薄入口：apply(ctx, config)，只做注册
├── lib/                  # 需要时才建：实现模块，纯函数优先
├── client.js             # 可选：Web 半区，不过构建
├── test/*.test.mjs       # 回归门：node:test，零依赖
├── locale/en.json        # 显示文案（en + zh 是本仓库约定）
├── locale/zh.json
├── docs/DETAIL.md        # 插件详情页正文
├── icon.svg              # 插件图标
└── CHANGELOG.md          # 首个版本段 = registry 里的版本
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
| `name` | 包名，patch 行的 `name` 就是它 | 全局唯一；本仓库统一 `@forge/<slug>` |
| `type` | 模块形态 | `module`（ESM），不要用 CJS |
| `exports["."]` | Host 运行时入口 | 必须存在，否则插件无法激活 |
| `exports["./client"]` | Web 客户端入口 | 只有声明 `dsh.client` 时才需要 |
| `dsh.bundle.patch` | patch 文件路径 | 缺了它，Plugin Manager 不会把它当 bundle |
| `dsh.client.platform` | 客户端平台 | 目前只有 `web` |
| `dsh.client.immediately` | 页面启动即加载 | UI 插件通常为 `true` |
| `dsh.client.inject` | 依赖的客户端包 | 例如提供 `conversation.composer.dock` 的会话包 |
| `files` | 打包发布时带的文件 | 目录安装会链接整个目录，`files` 不生效；发布前必须核对 |
| `private` | 防误发 npm | 本地开发插件建议 `true` |

## 2. patch 方言

一个 patch 文件可以是**一个映射**，也可以是**映射的数组**（模板用的是数组）。每层 patch 只做两件事之一：

```yaml
# 插入新行
- insert:
    - id: echo-tool          # 行 id，全局唯一；插件开关就是按它记的
      name: '@forge/echo-tool'
      config: {}             # 传给 apply 的第二个参数

# 改已存在的行（没有 insert，用 id 定位）
- id: echo-tool
  disabled: false
```

规则：

- 行字段只有 `id`、`name`、`config`、`disabled`、`inject`、`intercept`、`isolate`、`group`。
- `name` 是包 specifier；插入相对路径时，按 patch 文件所在目录解析。
- **`config` 是整体替换，不是深合并**。覆盖已有行时要把整份配置重述，否则被删的字段会一起消失。
- `disabled` 接受布尔、`null`，或 `!!js` 表达式（在 Loader 上下文里求值）。
- 有 `id` 但没有 `insert` 的 patch 是"改行"；没有非空 `id` 或匹配不到任何行的 patch 会被警告后跳过。
- `disabled: true` 的行可以不带 `config` —— 除非 `group: true` 强制激活。
- `!!js` 只能写在行字段与 `config` 里，用来表达 `ctx.<service>` 求值；其他元数据保持字面量。

## 3. Host 半区

两种合法导出形态，**不要混用**：

```js
// A. 函数式（本仓库默认）
export const name = 'echo-tool'
export const inject = ['tools']
export function apply(ctx, config) {
  ctx.tools.register({ /* ... */ })
}
```

```js
// B. 服务类：默认导出一个类，Cordis 把它当服务提供者
export default class Metrics extends Service { /* ... */ }
```

要点：

- `inject` 声明依赖的服务名。声明 `'tools'` 后，`apply` 执行时 `ctx.tools` 一定可用；服务缺失时插件根本不会激活——比在代码里判空更早暴露问题。
- 注册资源要在 `apply` 内完成。`ctx.tools.register(...)` 返回注销函数，插件卸载时框架会回收；自建监听器用 `ctx.on(...)`，自建副作用用 `ctx.effect(...)` 并返回清理函数。
- `apply` 是同步的、幂等的：不要在 `apply` 里做长任务，也不要假设它只跑一次。
- Host 插件跑在 DSH 主进程里，能读写文件、跑命令、访问网络。能力越强，越要把影响面写进 `docs/DETAIL.md` 的「限制」。

### 模型可见的工具契约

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
      properties: {
        text: { type: 'string', required: true },
        length: { type: 'integer', required: true },
      },
    },
    render: (_args, value) => [{ type: 'text', text: `${value.text} (${value.length} chars)` }],
  },
  async execute(args) {
    const text = args.uppercase === true ? args.text.toUpperCase() : args.text
    return { text, length: [...text].length }
  },
})
```

- `parameters` 是一个**隐式开放对象**：键是属性名，`required: true` 标记必填。参数规则（默认值、范围、互斥条件）写在参数自己的 `description` 里，不要塞进工具描述。
- `output.schema` 与 `render` 必须同步演进；`render` 读到的字段一定是 schema 声明过的，否则运行期拿到 `undefined`。
- `execute` 只返回 schema 声明的值。参数不合法时抛 `ToolArgsError`（带 violation 列表），让模型看到可修正的失败而不是一句 500。
- 工具描述写**行为**（做什么、什么时候用、返回什么），不写实现细节；每条事实只说一次，别在描述和参数里重复。
- 想用 TypeScript 的类型推断时，把对象字面量换成 `defineTool({...})`（来自 `@deepseek-ai/dsh-tools`），运行期形状完全一致。

### 可选 Config

```js
import z from '@deepseek-ai/schemastery'

export const Config = z.object({
  maxFiles: z.number().default(4),
})
```

声明 `Config` 后，行里的 `config` 会在激活时按 schema 校验；写错类型是激活失败，而不是运行到一半才崩。注意这会把 `@deepseek-ai/schemastery` 变成真实依赖，需要在 `package.json` 里声明。

## 4. Web 半区

客户端代码**不过构建**，浏览器里的模块加载器直接读这个文件：

```js
window.__ModuleLoader__.load({
  id: '@forge/hello-dock',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    function Badge() {
      return h('div', { style: { padding: '2px 8px' } }, 'dsh-forge')
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'hello-dock',
          order: 90,
        }, Badge))
      },
    }
  },
})
```

- `id` 必须与包名一致，`factory` 返回的是标准客户端插件（`inject` + `apply`）。
- 不能写 `import` 语句：依赖一律从 `factory(require)` 取。
- `ctx.slots.inject(slotName, cb)` 表示"等这个插槽服务就绪再挂"；`ctx.slots.register({ name, id, order }, Component)` 是真正的挂载。
- 插槽 id 相同不代表代码已更新：改完要刷新页面并看到新内容，才算验证过。
- 只想验证链路是否通，就只挂一个纯展示组件（见 `packages/hello-dock`）；不要为了"看起来有用"去猜会话状态 API。

## 5. 显示元数据

Plugin Manager 和 Settings 在**不激活插件**的前提下读这些资源，所以它们必须静态可读：

| 资源 | 位置 | 规则 |
| --- | --- | --- |
| 标题 / 描述 | `locale/<lang>.json` 的 `meta.title`、`meta.description` | 英文用句首大写（sentence case）；本仓库要求 en + zh |
| 详情正文 | `meta.detail` 指向的 Markdown | 默认回退到包 README；上限 1 MiB（`pluginManager.detailMaxBytes`） |
| 图标 | `exports["./icon"]`，或 manifest 顶层 `icon` | SVG / PNG / JPEG / WebP，≤ 256 KiB，必须留在包内 |

- 详情页只渲染纯 Markdown：原始 HTML 不执行，相对链接显示为文本。
- `meta.detail` 写错路径或超限时，详情区显示失败提示和 **Retry**，不会静默回退。
- 图标缺失时用面板默认图，但插件行会因此失去辨识度——本仓库把"有原创图标"当作交付标准。

## 6. 什么时候不该写成插件

| 需求 | 更合适的形态 |
| --- | --- |
| 让 agent 按固定做法完成一类任务 | Skill（`skills/<slug>/SKILL.md`） |
| 换一套工具集 / 换 persona / 换系统提示 | Agent preset（不在本仓库范围） |
| 接一个外部 MCP 服务 | 配置型 bundle（只写 patch，不写运行时逻辑） |
| 只改一次性的行为 | 直接改会话，不必沉淀 |

## 常见故障对照

| 现象 | 多半是 |
| --- | --- |
| `validate` 报 registry 不一致 | 手改了版本或 changelog；用 `release.mjs` 重做 |
| `validate` 报"生成的索引过期" | 改了 registry 没跑 `sync-index.mjs` |
| 插件行出现但 `disabled`，或 `overridden` | 高优先级 patch 层赢了你；检查是否有同 `id` 的行 |
| 装完 `restart-required` | 替换已安装包时必须重启才加载新的 JS 模块代 |
| 工具调用不出现在列表里 | `inject: ['tools']` 缺失，或 `ctx.tools.register` 没在 `apply` 里执行 |
| 页面上没有元素 | `dsh.client.immediately`、`exports["./client"]`、插槽名三者之一错 |
| 图标不显示 | 路径指到包外、超过 256 KiB，或字节不是声明格式 |
| 详情页显示失败 + Retry | `meta.detail` 路径错或文件超过 1 MiB |

## 7. 版本与变更记录

- 版本真值在 `package.json` 的 `version`，必须与 `registry/units.json`、`CHANGELOG.md` 首个版本段三者相等。
- 版本只由 `node scripts/release.mjs <slug> --bump patch|minor|major` 改，手改会被 `validate --strict` 抓住。
- 什么算破坏性、0.x 规则、tag 格式见 [版本与发布](06-versioning-and-release.md)。
- 追加需求时，`Unreleased` 段与 `docs/DETAIL.md` 的限制段要一起动，别等发版再补。