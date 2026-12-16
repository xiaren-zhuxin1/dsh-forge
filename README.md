# dsh-forge

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)](package.json)
[![checks](https://img.shields.io/badge/local%20checks-validate%20%2B%20smoke%20%2B%20test-brightgreen.svg)](docs/04-verification.md)

> DeepSeek Harness 插件与 Skill 的长期工位：**一个仓库根、多个独立单元**，每个单元自带版本、变更记录、测试与文档；人和 AI 按同一套规则增删改。

今天它装着两个示例插件和一个 Skill；设计目标是**装得下以后所有需求**——新需求要么追加进某个单元，要么新开一个插件目录，两者都有明确判据和固定动作。

三条原则：

- **零构建**：原生 ESM 直接跑，不引打包器、不提交产物。`validate` / `smoke` / `test` 就是全部构建步骤。
- **单元独立**：一个单元 = 一个可单独安装、单独禁用、单独升版、单独打 tag 的目录。根目录只放治理与工具。
- **四道关**：结构（validate）→ 自动（smoke + 单元测试）→ 激活（装进 profile）→ 行为（真调用一次 / 页面出现）。只过前两关不算做完。

## 仓库怎么组织

```
仓库根（治理层）     规则、工具、清单：不放业务代码
   ├── 单元（安装层）  packages/<slug>/ · skills/<slug>/   可独立安装与发版
   └── 实现（模块层）  <unit>/lib/ · <unit>/test/ · <unit>/docs/   只在单元内可见
```

判据只有一句：**能被用户单独装上或单独关掉的东西，才配当单元**；否则它就是某个单元 `lib/` 里的一段实现。

## 目录结构

```
dsh-forge/
├── AGENTS.md                     # AI/脚本的硬契约：事实源、硬规则、完成定义、禁止项
├── README.md                     # 你正在读的：定位、结构、索引、命令
├── README.en.md · CONTRIBUTING.md · CHANGELOG.md · LICENSE
├── registry/
│   └── units.json                # 单元登记表：清单 / 版本视图 / 状态 —— 唯一索引
├── packages/                     # 插件单元（bundle），一个目录一个可安装插件
│   ├── hello-dock/               # Web UI 示例：composer dock 徽章
│   └── echo-tool/                # Host 工具示例：forge_echo
├── skills/                       # Skill 单元，一个目录一份可被路由的任务做法
│   └── dsh-forge-scaffold/       # 在本仓库写插件/Skill 时加载
├── templates/                    # 脚手架模板，scripts/new-* 从这里复制
│   ├── plugin-host/  plugin-ui/  #   两种插件骨架（含 test/ 与 CHANGELOG）
│   ├── skill/                    #   SKILL.md 骨架
│   └── ci/validate.yml           #   GitHub Actions 工作流，复制到 .github/workflows 启用
├── scripts/
│   ├── validate.mjs              # 结构 + registry + 索引一致性（--strict 供 CI）
│   ├── smoke.mjs                 # 契约冒烟：假 ctx 真跑 apply / client factory
│   ├── test.mjs                  # 单元测试：对每个包的 test/ 跑 node --test
│   ├── sync-index.mjs            # 从 registry 生成 README 单元表与 docs/INDEX.md
│   ├── release.mjs               # 升版本 + 收 changelog + 校验 + 提交 + 打 tag
│   ├── new-plugin.mjs  new-skill.mjs  install-skill.mjs
│   └── lib/registry.mjs          # 上面几个脚本共用的登记表与索引实现
├── docs/
│   ├── 00-quickstart.md          # 5 分钟四条路线
│   ├── 01-plugin-anatomy.md      # 插件逐文件解剖 + patch 方言 + 工具契约
│   ├── 02-skill-anatomy.md       # SKILL.md 写法与渐进披露
│   ├── 03-conventions.md         # 命名、版本、文案、提交
│   ├── 04-verification.md        # 四道关与交付清单
│   ├── 05-layout-and-scaling.md  # 追加 vs 新建、单元内部如何长大、拆包时机
│   ├── 06-versioning-and-release.md  # 独立版本、tag、兼容性、弃用
│   ├── 07-collaboration.md       # 人工与 AI 的流程、PR、评审、并发
│   └── INDEX.md                  # 生成物：所有单元清单
└── .github/                      # PR 模板、插件提案模板
```

单元内部统一外形（以插件为例）：

```
<slug>/
├── package.json          # manifest：exports / files / dsh.bundle / dsh.client
├── cordis.patch.yml      # 插入 profile 插件表的行（id = slug）
├── index.js              # 薄入口：只做注册
├── lib/                  # 需要时才有：实现模块
├── client.js             # 仅 UI 插件：不过构建的客户端半区
├── test/*.test.mjs       # 回归门（node:test，零依赖）
├── locale/en.json        # 显示文案（en + zh 都必须有）
├── locale/zh.json
├── docs/DETAIL.md        # 详情页：功能 / 用法 / 限制
├── icon.svg              # 原创图标，≤ 256 KiB
└── CHANGELOG.md          # 首个版本段 = registry 里的版本
```

## 单元索引

<!-- units:begin 由 scripts/sync-index.mjs 生成，请勿手改 -->

| 类型 | 单元 | 版本 | 状态 | 入口 | 说明 |
| --- | --- | --- | --- | --- | --- |
| 插件 | `echo-tool` | 0.1.0 | 稳定 | [`packages/echo-tool`](packages/echo-tool) | 零依赖 Host 工具示例：注册 forge_echo 回显文本并给出长度与 sha256。 |
| 插件 | `hello-dock` | 0.1.0 | 稳定 | [`packages/hello-dock`](packages/hello-dock) | Web UI 示例：在 composer dock 插槽画一枚 dsh-forge 徽章。 |
| Skill | `dsh-forge-scaffold` | 0.1.0 | 稳定 | [`skills/dsh-forge-scaffold/SKILL.md`](skills/dsh-forge-scaffold/SKILL.md) | 在本仓库新建或修改插件/Skill 时加载的开发流程 skill。 |

<!-- units:end -->

> 这张表由 `node scripts/sync-index.mjs` 从 [registry/units.json](registry/units.json) 生成，**不要手改**；`validate --strict` 会检查它是否与登记表一致。完整版见 [docs/INDEX.md](docs/INDEX.md)。

## 快速开始

前置：Node ≥ 20，加一个能装本地插件的 DSH。仓库零依赖，不需要 `npm install`。

```bash
git clone https://github.com/xiaren-zhuxin1/dsh-forge.git
cd dsh-forge
node scripts/validate.mjs --strict   # 基线必须是绿的
node scripts/smoke.mjs
node scripts/test.mjs
```

看现成的（各 2 分钟）：

| 想要的结果 | 装哪个 | 怎么确认 |
| --- | --- | --- |
| 输入框下方出现 `dsh-forge` 徽章 | `packages/hello-dock` | 装完刷新页面，改一行文案再看它是否跟着变 |
| 模型多一个 `forge_echo` 工具 | `packages/echo-tool` | 让它回显 `hello forge`，`sha256` 与 `shasum -a 256` 对得上 |

装法：DSH 的 **Plugins** > **Add plugin**，选包目录。看到插件行 `enabled`、`application: applied` 之后，**开新会话**再验能力。

写自己的：

```bash
# 追加到现有单元：先看 docs/05 第 3 节的判据，再改实现 + test + changelog
# 新开单元：
node scripts/new-plugin.mjs time-badge --kind ui \
  --title "Time badge" \
  --description "Shows the local time in the composer dock."

node scripts/new-skill.mjs pdf-split \
  --description "Use when a task needs to split a scanned PDF into per-page images or reorder pages."
```

脚手架会自动：建目录、写骨架（含 `test/` 与 `CHANGELOG.md`）、**登记 registry**、重生成索引。之后只需填实现与文案。

## 命令

| 命令 | 作用 |
| --- | --- |
| `node scripts/validate.mjs` | 结构 + registry + 索引一致性 |
| `node scripts/validate.mjs <slug>` | 只校验某个单元 |
| `node scripts/validate.mjs --strict` | warning 也判失败（CI 用这个） |
| `node scripts/smoke.mjs [slug]` | 契约冒烟：真跑 `apply` / `factory`，检查注册形状 |
| `node scripts/test.mjs [slug]` | 单元测试（`node --test`，零依赖） |
| `node scripts/sync-index.mjs` | 重新生成单元表与 `docs/INDEX.md` |
| `node scripts/new-plugin.mjs <slug> [--kind host\|ui]` | 生成插件骨架并登记 |
| `node scripts/new-skill.mjs <slug> --description "..."` | 生成 Skill 骨架并登记 |
| `node scripts/install-skill.mjs <slug> [--copy\|--list]` | 软链/复制 Skill 到 `$DSH_HOME/skills` |
| `node scripts/release.mjs <slug> --bump patch\|minor\|major` | 发版：版本 + changelog + 校验 + 提交 + tag |

**CI**：`templates/ci/validate.yml` 复制到 `.github/workflows/validate.yml` 即启用（跑 `validate --strict` + `smoke` + `test` + 脚手架冒烟）。仓库暂不跟踪该路径，因为当前推送凭据没有 `workflow` 权限；换凭据后放进去即可。

## 追加还是新建

先问一句：**用户会希望它和现有能力一起装、一起关吗？**

| 信号 | 追加到现有单元 | 新开单元 |
| --- | --- | --- |
| 可见位置 | 同一插槽 / 同一工具的补充 | 新插槽、新工具族 |
| 开关语义 | 一起装一起关 | 需要独立禁用 |
| 版本节奏 | 同步演进 | 一方高频、一方稳定 |
| 依赖 | 不新增 | 引入重依赖/外部服务 |
| 叙事 | 现有图标与文案说得通 | 需要自己的图标与详情页 |
| 体量 | 实现文件仍 < ~400 行 | 已能清晰拆出独立职责 |

追加的固定动作：实现 → `test/` 加断言 → `CHANGELOG` 的 `Unreleased` 记一条 → `DETAIL.md` 限制段同步 → 需要发版时 `release --bump`。
完整判据、单元内部如何长大、拆包与归档流程见 [布局与生长](docs/05-layout-and-scaling.md)。

## 版本与发布

- 每个单元独立 semver；插件的版本真值在 `package.json`，Skill 的在 `registry/units.json`，两处都必须与 `CHANGELOG.md` 首个版本段一致（`validate` 强制）。
- tag 格式 `<slug>@v<version>`，annotated，打在 `main` 的发布提交上；**不移动、不复用、不强推**。
- 破坏性变更清单（工具名/参数/返回字段、插槽名、locale key、Skill 触发语义）与 0.x 规则见 [版本与发布](docs/06-versioning-and-release.md)。
- 只有 `scripts/release.mjs` 写版本号；手改必然漂移。

```bash
node scripts/release.mjs echo-tool --bump patch     # 修 bug
node scripts/release.mjs hello-dock --bump minor    # 加能力
node scripts/release.mjs <slug> --tag-only          # 只补 tag
git push && git push --tags
```

## 谁读什么

| 读者 | 入口 | 顺序 |
| --- | --- | --- |
| 人（开发/评审） | [CONTRIBUTING.md](CONTRIBUTING.md) | 协作流程 → 约定 → 目标单元 → 验证清单 |
| 人（只是想装来用） | 本文「快速开始」 | 装 → 看插件行 → 全新会话验能力 |
| AI agent | [AGENTS.md](AGENTS.md) | 硬契约 → 相关 docs → 目标单元的命令与完成定义 |
| 新接手的人 | [docs/00-quickstart.md](docs/00-quickstart.md) | 5 分钟路线 → 解剖 → 规范 |

## 一个插件的最小交付

| 项 | 要求 |
| --- | --- |
| `package.json` | `type: module`、`exports["."]`、`dsh.bundle.patch`、`files` 覆盖运行时文件、与 registry 同版本 |
| `cordis.patch.yml` | 至少一个 `insert` 行，`id` 唯一，`name` 与包名一致 |
| 运行时入口 | `apply(ctx, config)`（可选 `inject`、`Config`）或默认导出服务类；入口保持薄 |
| `client.js` | 仅 UI 插件：`window.__ModuleLoader__.load({ id, factory })`，不写 `import` |
| `test/*.test.mjs` | 至少一条断言覆盖注册与核心行为 |
| `locale/en.json`、`locale/zh.json` | `meta.title` + `meta.description`，不是模板文案 |
| `docs/DETAIL.md` | 功能 / 用法 / 限制三段，只写验证过的行为 |
| `icon.svg` | 原创或可再分发，≤ 256 KiB，留在包内 |
| `CHANGELOG.md` | `Unreleased` + 与 registry 一致的版本段 |

## 一个 Skill 的最小交付

| 项 | 要求 |
| --- | --- |
| `SKILL.md` frontmatter | `name` 等于目录名；`description` 40–1024 字符，写"什么时候该加载" |
| 正文 | 什么时候用 / 前置 / 步骤 / 验证 / 交付 / 坑，约 200 行以内 |
| `references/` | 长资料按需读，正文给出"什么条件下读哪份" |
| `CHANGELOG.md` | 首个版本段 = registry 里的版本 |
| 安装验证 | `install-skill.mjs` 后**开新会话**，真实任务跑通一次 |

## 开发循环

1. **定层级**：追加还是新建？判据见「追加还是新建」。
2. **改实现 + 测试**：行为与断言一起长；入口保持薄，逻辑进 `lib/`。
3. **记账**：`CHANGELOG.md` 的 `Unreleased`、`DETAIL.md` 的限制段；新单元会自动登记。
4. **三道自动关**：`validate --strict` → `smoke` → `test`。
5. **装一次**：**Plugins** > **Add plugin** 选目录，确认 `applied` 与行 `enabled`。
6. **验行为**：工具真调一次（返回值可验算），或刷新页面看到新元素。
7. **发版**：`release.mjs --bump`，`git push && git push --tags`。

## 设计取舍

- **为什么不用 workspace / 打包器**：DSH 直接加载目录，多一层构建只会制造"装的不是我改的那份代码"的歧义。目录即产物。
- **为什么 patch 一行一单元**：开关、冲突、回滚都以行为单位，一包一行才能一眼定位。
- **为什么每单元独立版本与 tag**：需求会不断叠到不同单元上，用仓库级版本无法表达"业务工具改了、界面插件没动"。
- **为什么 registry 是 JSON 而不是 README 手写表**：表和清单会漂移；把清单变成机器可读、把表格变成生成物，漂移就变成校验错误而不是脏数据。
- **为什么强制 en + zh 文案**：Plugin Manager 不激活插件就读这些资源，缺中文不是"少翻译"，是用户在面板里看到包名兜底。
- **为什么冒烟用假 ctx 而不连 DSH**：它要能在 CI 里几秒跑完，还要能把"我的代码写错了"和"环境没起来"分开。
- **为什么把 AI 契约写进 AGENTS.md 而不是散落在 docs**：AI 和人读同一份事实源、同一套完成定义，才不会出现"AI 改完绿了、人接手发现漂移"。

## 常见坑

| 现象 | 多半是 |
| --- | --- |
| `validate` 报 registry 不一致 | 手改了 `package.json` 版本或 `CHANGELOG` 首个版本段；用 `release.mjs` 重来 |
| `validate` 报"生成的索引过期" | 改了 registry 没跑 `sync-index.mjs` |
| 新单元 `validate` 直接失败 | 目录建了但没登记 registry；用脚手架生成而不是手建 |
| 插件行 `disabled` / `overridden` | 更高优先级的 patch 层赢了；检查是否有同 `id` 的行 |
| 装完 `restart-required` | 替换已装包必须重启才加载新的 JS 模块代 |
| 工具不在列表里 | 少 `inject: ['tools']`，或 `ctx.tools.register` 没在 `apply` 里跑到 |
| 页面上没有元素 | `dsh.client.immediately`、`exports["./client"]`、插槽名三者之一错 |
| 图标空白 | 路径出了包、超过 256 KiB，或字节不是声明格式 |
| 详情页显示失败 + Retry | `meta.detail` 路径错或文件超过 1 MiB |
| Skill 装了不生效 | Skill 在**会话启动时**被发现，必须开新会话 |

## Roadmap

- [ ] MCP 配置型 bundle 模板（只写 patch，不写运行时）
- [ ] Agent preset 模板与迁移说明
- [ ] `validate` 增加"与已装 profile 对照"模式（行 id 冲突预检）
- [ ] 插件详情页预览图规范
- [ ] `release.mjs` 支持一次发布多个单元并生成汇总 release note

## 许可

[MIT](LICENSE) · 示例与脚手架可自由复制到自己的仓库；仓库不含任何第三方受限素材。
