# dsh-forge

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)](package.json)

> DSH 插件与 Skill 的长期工位：一个仓库根管理多个**独立单元**，人和 AI 按同一套规则增删改。另设 `projects/` 项目层放完整工具项目快照。

三条原则：

- **零构建**：原生 ESM，`validate` / `smoke` / `test` 就是全部构建步骤。
- **单元独立**：一个单元 = 可单独安装、禁用、升版、打 tag 的目录；根目录只放治理与工具。
- **四道关**：结构 → 自动（冒烟 + 测试）→ 激活（装进 profile）→ 行为（真调用一次）。

## 结构

```
AGENTS.md                AI/脚本硬契约：事实源、硬规则、完成定义、问人条件
README.md                本文件：定位、索引、命令、文档地图
CONTRIBUTING.md          人工流程：分支、提交、PR、评审、并发
registry/units.json      单元登记表：清单 / 版本 / 状态 —— 唯一索引
packages/<slug>/         插件单元：manifest + patch + 入口（+ client.js / test/ / CHANGELOG）
skills/<slug>/           Skill 单元：SKILL.md + CHANGELOG + references/ scripts/ assets/
projects/<name>/         完整工具项目快照（非 DSH 单元，不进 registry）：caliper
templates/               脚手架模板（plugin-host / plugin-ui / skill / ci）
scripts/                 validate · smoke · test · sync-index · release · new-* · install-skill
docs/                    01 插件 · 02 Skill · 03 约定与版本 · 04 验证 · 05 生长 · INDEX（生成）
```

单元统一外形（以插件为例）：

```
<slug>/
├── package.json          exports / files / dsh.bundle / dsh.client
├── cordis.patch.yml      往 profile 插件表插一行（id = slug）
├── index.js              薄入口：只做注册
├── lib/                  实现模块（需要时）
├── client.js             UI 插件才有：不过构建的客户端半区
├── test/*.test.mjs       回归门（node:test，零依赖）
├── locale/en.json + zh.json · docs/DETAIL.md · icon.svg
└── CHANGELOG.md          首个版本段 = registry 版本
```

## 单元索引

<!-- units:begin 由 scripts/sync-index.mjs 生成，请勿手改 -->

| 类型 | 单元 | 版本 | 状态 | 入口 | 说明 |
| --- | --- | --- | --- | --- | --- |
| 插件 | `echo-tool` | 0.1.0 | 稳定 | [`packages/echo-tool`](packages/echo-tool) | 零依赖 Host 工具示例：注册 forge_echo 回显文本并给出长度与 sha256。 |
| 插件 | `hello-dock` | 0.1.0 | 稳定 | [`packages/hello-dock`](packages/hello-dock) | Web UI 示例：在 composer dock 插槽画一枚 dsh-forge 徽章。 |
| Skill | `dsh-forge-scaffold` | 0.2.0 | 稳定 | [`skills/dsh-forge-scaffold/SKILL.md`](skills/dsh-forge-scaffold/SKILL.md) | 在本仓库新建或修改插件/Skill 时加载的开发流程 skill。 |
| 插件 | `fixed-title` | 0.1.0 | 实验 | [`packages/fixed-title`](packages/fixed-title) | 把浏览器标签页标题钉死在「DeeSeek Harness」，不再跟随当前会话标题变化。 |
| 插件 | `server-resource-monitor` | 0.1.0 | 实验 | [`packages/server-resource-monitor`](packages/server-resource-monitor) | 服务器资源监控页面：CPU、内存/Swap、磁盘/IO、网络（含 IP/MAC/网关/DNS）、负载与 Top 进程，带趋势、可用余量和按阈值判定。 |
| 插件 | `session-navigation` | 0.4.1 | 稳定 | [`packages/session-navigation`](packages/session-navigation) | 近期会话切换面板（Ctrl/Cmd+Shift+K）与侧边栏悬浮临时展开；只读浏览器内已加载的会话摘要。 |

<!-- units:end -->

> 由 `node scripts/sync-index.mjs` 从 [registry/units.json](registry/units.json) 生成，**不要手改**；`validate --strict` 检查是否过期。完整版见 [docs/INDEX.md](docs/INDEX.md)。

## 快速开始

Node ≥ 20 + 一个能装本地插件的 DSH。仓库零依赖，不需要 `npm install`。

```bash
git clone https://github.com/xiaren-zhuxin1/dsh-forge.git && cd dsh-forge
node scripts/validate.mjs --strict && node scripts/smoke.mjs && node scripts/test.mjs
```

装现成的（**Plugins** > **Add plugin** 选目录，装完开新会话）：

| 装什么 | 得到什么 | 怎么算验证过 |
| --- | --- | --- |
| `packages/hello-dock` | 输入框下方一枚 `dsh-forge` 徽章 | 改一行文案刷新，看它跟着变 |
| `packages/echo-tool` | 模型多一个 `forge_echo` 工具 | 回显 `hello forge`，sha256 与 `shasum -a 256` 一致 |

写新的：

```bash
node scripts/new-plugin.mjs <slug> --kind host|ui --title "..." --description "..."
node scripts/new-skill.mjs <slug> --description "什么时候该用这个 skill"
```

脚手架会建骨架、写 `CHANGELOG` 与 `test/`、登记 registry、重生成索引。

## 命令

| 命令 | 作用 |
| --- | --- |
| `node scripts/validate.mjs [slug] [--strict]` | 结构 + registry + 版本/索引一致性 |
| `node scripts/smoke.mjs [slug]` | 假 ctx 真跑 `apply` / `client.js` factory，验注册形状 |
| `node scripts/test.mjs [slug]` | 单元测试（`node --test`） |
| `node scripts/sync-index.mjs [--check]` | 重生成单元表与 `docs/INDEX.md` |
| `node scripts/release.mjs <slug> --bump patch\|minor\|major` | 发版：版本 + changelog + 校验 + 提交 + tag |
| `node scripts/new-plugin.mjs` / `new-skill.mjs` | 生成单元并登记 |
| `node scripts/install-skill.mjs <slug> [--copy\|--list]` | 软链/复制 Skill 到 `$DSH_HOME/skills` |

CI 模板在 `templates/ci/validate.yml`；复制到 `.github/workflows/` 即启用（推送凭据需要 `workflow` 权限）。

## 加需求：先判层级

| 信号 | 追加到现有单元 | 新开单元 |
| --- | --- | --- |
| 可见位置 / 开关语义 | 同一插槽或工具族，一起装一起关 | 新插槽/新工具族，需要独立禁用 |
| 版本节奏 / 依赖 | 同步演进，不新增依赖 | 一方高频变，或要引重依赖 |
| 叙事 / 体量 | 现有图标文案说得通，实现仍 < ~400 行 | 需要自己的图标与详情页，或能清晰拆出职责 |

追加 = 四件事一起动：实现 → `test/` 加断言 → `CHANGELOG` 的 Unreleased 记一条 → `DETAIL.md` 限制段同步。
完整判据、单元内部如何长大、拆包与归档见 [布局与生长](docs/05-layout-and-scaling.md)。

## 版本与发布

- 每个单元独立 semver；插件真值在 `package.json`，Skill 真值在 `registry/units.json`，都要等于自己 `CHANGELOG.md` 的首个版本段（`validate` 强制）。
- 版本只由 `scripts/release.mjs` 写；tag 为 `<slug>@v<version>`，annotated，打在 `main`，不移动不复用。
- 破坏性清单与 0.x 规则见 [约定与版本](docs/03-conventions.md#版本)。

```bash
node scripts/release.mjs echo-tool --bump patch   # 或 --set / --tag-only / --dry-run
git push && git push --tags
```

## 文档地图

| 文件 | 给谁 | 内容 |
| --- | --- | --- |
| [AGENTS.md](AGENTS.md) | AI agent / 脚本 | 事实源、硬规则、完成定义、禁止项、何时问人 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 人工开发与评审 | 分支、提交、PR 必写项、评审清单、并发 |
| [docs/01-plugin-anatomy.md](docs/01-plugin-anatomy.md) | 写插件 | manifest / patch 方言 / Host 与客户端契约 / 显示元数据 / 故障对照 |
| [docs/02-skill-anatomy.md](docs/02-skill-anatomy.md) | 写 Skill | frontmatter 与 `description`、正文结构、渐进披露、安装生效 |
| [docs/03-conventions.md](docs/03-conventions.md) | 所有人 | 命名、依赖、文案、版本与发布、生成物、测试、提交 |
| [docs/04-verification.md](docs/04-verification.md) | 交付前 | 四道关、取证方式、回滚、交付清单 |
| [docs/05-layout-and-scaling.md](docs/05-layout-and-scaling.md) | 要加需求的人 | 三层模型、追加 vs 新建、拆分与归档、根目录上限 |
| [docs/06-project-layer.md](docs/06-project-layer.md) | 看项目层的人 | `projects/` 完整工具项目快照的边界与规则 |
| [docs/INDEX.md](docs/INDEX.md) | 查清单 | 生成的单元索引 |

## 设计取舍

- **不用 workspace / 打包器**：DSH 直接加载目录，多一层构建只会制造"装的不是我改的那份代码"。
- **patch 一行一单元**：开关、冲突、回滚都以行为单位。
- **registry 是 JSON、表格是生成物**：清单漂移会变成校验错误，而不是脏数据。
- **冒烟用假 ctx**：几秒跑完，还能把"代码写错"和"环境没起来"分开。

## 最容易踩的

| 现象 | 多半是 |
| --- | --- |
| `validate` 报 registry/索引不一致 | 手改了版本、changelog 或 registry；跑 `release.mjs` / `sync-index.mjs` 重来 |
| 插件行 `disabled` / `overridden` | 更高优先级的 patch 层赢了；查同 `id` 的行 |
| 工具不在列表 / 页面无元素 | 少 `inject: ['tools']`；或 `dsh.client`、`exports["./client"]`、插槽名之一错 |
| Skill 装了不生效 | Skill 在**会话启动时**被发现，必须开新会话 |

其余故障见 [插件解剖的故障对照](docs/01-plugin-anatomy.md#常见故障对照)。

## Roadmap

- [ ] MCP 配置型 bundle 模板（只写 patch，不写运行时）
- [ ] `validate` 增加"与已装 profile 对照"（行 id 冲突预检）
- [ ] 详情页预览图规范

## 许可

[MIT](LICENSE)