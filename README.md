# dsh-forge

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)](package.json)
[![checks](https://img.shields.io/badge/local%20checks-validate%20%2B%20smoke-brightgreen.svg)](docs/04-verification.md)

> DeepSeek Harness 插件与 Skill 的私人工位：模板、脚手架、静态校验，以及两个装上去就能看见结果的示例。

这个仓库只解决一个问题：**把"写一个 DSH 插件"从一次性手工艺变成可复现的目录结构**。新增一个包 = 复制模板 + 填 TODO + 跑校验，不需要重新设计工程。

三条原则：

- **零构建**：原生 ESM 直接跑，不引打包器、不提交产物。`node scripts/validate.mjs` 就是全部构建步骤。
- **四道关**：静态校验 → 契约冒烟 → 装进 profile 确认激活 → 真调用一次看结果。只过前两关不算做完。
- **一包一事**：一个包解决一类结果（一个工具、一组同领域工具、界面上的一个元素），需要更多就再开一个包。

## 目录结构

```
dsh-forge/
├── packages/                     # 插件包（bundle）：一个目录 = 一个可安装插件
│   ├── hello-dock/               # Web UI 示例：往 composer dock 挂徽章
│   └── echo-tool/                # Host 工具示例：注册 forge_echo
├── skills/                       # Skill：一个目录 = 一份可被路由的任务做法
│   └── dsh-forge-scaffold/       # 在本仓库写插件/Skill 时加载
├── templates/                    # 脚手架模板，被 scripts/new-* 复制
│   ├── plugin-host/              #   只注册 Host 能力（工具/事件/服务）
│   ├── plugin-ui/                #   额外带 client.js，挂 Web 插槽
│   ├── skill/                    #   SKILL.md 骨架
│   └── ci/                       #   GitHub Actions 工作流，复制到 .github/workflows 启用
├── scripts/
│   ├── validate.mjs              # 静态校验：manifest / patch / 语法 / 文案 / 图标 / SKILL
│   ├── smoke.mjs                 # 契约冒烟：用假 ctx 真跑 apply/factory，检查注册形状
│   ├── new-plugin.mjs            # 从模板生成 packages/<slug>
│   ├── new-skill.mjs             # 从模板生成 skills/<slug>
│   └── install-skill.mjs         # 软链/复制 Skill 到 $DSH_HOME/skills
├── docs/
│   ├── 00-quickstart.md          # 5 分钟四条路线
│   ├── 01-plugin-anatomy.md      # 插件逐文件解剖 + patch 方言 + 工具契约
│   ├── 02-skill-anatomy.md       # SKILL.md 写法与渐进披露
│   ├── 03-conventions.md         # 命名、版本、文案、提交
│   └── 04-verification.md        # 四道关与交付清单
├── .github/
│   ├── PULL_REQUEST_TEMPLATE.md
│   └── ISSUE_TEMPLATE/plugin-proposal.yml
├── CHANGELOG.md
├── CONTRIBUTING.md
├── LICENSE
└── package.json                  # 只有 scripts，无依赖
```

每个插件包内部结构一致（以 `packages/echo-tool` 为例）：

```
echo-tool/
├── package.json          # manifest：exports / files / dsh.bundle / dsh.client
├── cordis.patch.yml      # 往 profile 插件表插一行
├── index.js              # Host 半区：apply(ctx, config)
├── client.js             # 可选：Web 半区，不过构建
├── locale/en.json        # 显示文案（本仓库要求 en + zh）
├── locale/zh.json
├── docs/DETAIL.md        # 插件详情页：功能 / 用法 / 限制
└── icon.svg              # 插件图标（原创，≤ 256 KiB）
```

## 快速开始

前置只有一个能装本地插件的 DSH 和 Node ≥ 20。仓库没有依赖，不需要 `npm install`。

```bash
git clone https://github.com/xiaren-zhuxin1/dsh-forge.git
cd dsh-forge
node scripts/validate.mjs        # 基线应当是绿的
```

### 看现成的（两条，各 2 分钟）

| 想要的结果 | 装哪个 | 怎么确认 |
| --- | --- | --- |
| 输入框下方出现 `dsh-forge` 徽章 | `packages/hello-dock` | 装完刷新页面，改一行文案再看它是否跟着变 |
| 模型多一个 `forge_echo` 工具 | `packages/echo-tool` | 让它回显 `hello forge`，`sha256` 与 `shasum -a 256` 对得上 |

装法：DSH 的 **Plugins** > **Add plugin**，选包目录。看到插件行 `enabled`、`application: applied` 之后，**开新会话**再验能力。

### 写自己的

```bash
# Web UI 插件
node scripts/new-plugin.mjs time-badge --kind ui \
  --title "Time badge" \
  --description "Shows the local time in the composer dock."

# Host 工具插件
node scripts/new-plugin.mjs repo-stats --kind host \
  --title "Repo stats" \
  --description "Adds a repo_stats tool that counts files by extension."

# Skill
node scripts/new-skill.mjs pdf-split \
  --description "Use when a task needs to split a scanned PDF into per-page images or reorder pages."

node scripts/validate.mjs time-badge
```

先完成"看得见"的最小版本（徽章、回显），再回头补文案和图标。规格见 [插件解剖](docs/01-plugin-anatomy.md) / [Skill 解剖](docs/02-skill-anatomy.md)。

## 命令

| 命令 | 作用 |
| --- | --- |
| `node scripts/validate.mjs` | 全量静态校验 |
| `node scripts/validate.mjs <slug>` | 只校验某个包或 Skill |
| `node scripts/validate.mjs --strict` | warning 也判失败（CI 用这个） |
| `node scripts/smoke.mjs [slug]` | 契约冒烟：真跑 `apply` / `factory`，检查注册出来的形状 |
| `node scripts/new-plugin.mjs <slug> [--kind host\|ui]` | 生成插件骨架 |
| `node scripts/new-skill.mjs <slug> --description "..."` | 生成 Skill 骨架 |
| `node scripts/install-skill.mjs <slug> [--copy]` | 装 Skill 到 `$DSH_HOME/skills` |
| `node scripts/install-skill.mjs --list` | 看仓库里的 Skill 装没装 |

**CI**：`templates/ci/validate.yml` 复制到 `.github/workflows/validate.yml` 即启用（push/PR 上跑 `validate --strict` + `smoke` + 脚手架冒烟）。仓库暂时只保留模板而不跟踪该路径，因为推送用的 token 没有 `workflow` 权限；换一个有 `workflow` 权限的凭据后直接放进 `.github/workflows/` 即可。

## 一个插件的最小交付

| 项 | 要求 |
| --- | --- |
| `package.json` | `type: module`、`exports["."]`、`dsh.bundle.patch`、`files` 覆盖全部运行时文件 |
| `cordis.patch.yml` | 至少一个 `insert` 行，`id` 唯一，`name` 与包名一致 |
| 运行时入口 | 导出 `apply(ctx, config)`（可选 `inject`、`Config`），或默认导出服务类 |
| `client.js` | 仅 UI 插件：`window.__ModuleLoader__.load({ id, factory })`，不写 `import` |
| `locale/en.json`、`locale/zh.json` | `meta.title` + `meta.description`，不是模板文案 |
| `docs/DETAIL.md` | 功能 / 用法 / 限制三段，只写验证过的行为 |
| `icon.svg` | 原创或可再分发，≤ 256 KiB，留在包内 |

## 一个 Skill 的最小交付

| 项 | 要求 |
| --- | --- |
| `SKILL.md` frontmatter | `name` 等于目录名；`description` 40–1024 字符，写"什么时候该加载" |
| 正文 | 什么时候用 / 前置 / 步骤 / 验证 / 交付 / 坑，约 200 行以内 |
| `references/` | 长资料按需读，正文给出"什么条件下读哪份" |
| 安装验证 | `install-skill.mjs` 后**开新会话**，真实任务跑通一次 |

## 现有资产

| 类型 | 名称 | 位置 | 说明 |
| --- | --- | --- | --- |
| Web UI 插件 | Forge 工位徽章 | [`packages/hello-dock`](packages/hello-dock) | 最小链路验证：bundle → 客户端模块 → 插槽 → 元素 |
| Host 工具插件 | Forge 回声工具 | [`packages/echo-tool`](packages/echo-tool) | 零依赖工具契约示例：`forge_echo`（文本 / 长度 / sha256） |
| Skill | dsh-forge-scaffold | [`skills/dsh-forge-scaffold`](skills/dsh-forge-scaffold/SKILL.md) | 在本仓库新建或修改插件/Skill 时加载 |

新增资产要同时更新这张表和 [CHANGELOG](CHANGELOG.md)。

## 开发循环

1. **定形态**：Host 能力、Web 界面，还是 Skill？判不清就先问"结果出现在哪里"。
2. **生成**：`new-plugin.mjs` / `new-skill.mjs`。
3. **写最小可见版本**：先让工具能调通、元素能出现，再补元数据。
4. **校验 + 冒烟**：`node scripts/validate.mjs <slug> --strict && node scripts/smoke.mjs <slug>`。
5. **装进 DSH**：**Plugins** > **Add plugin** 选目录。不要手写 profile 的 `package.json` / `cordis.patch.yml`。
6. **四道关取证**：`application: applied` → 行 `enabled` → 真调用/刷新页面看到结果。清单见 [验证](docs/04-verification.md)。
7. **记账**：更新资产表、`CHANGELOG.md`、必要时 `docs/DETAIL.md` 的限制段。

## 设计取舍

- **为什么不用 workspace / 打包器**：DSH 直接加载目录，加一层构建只会增加"装的不是我改的那份代码"的歧义。目录即产物。
- **为什么 patch 一行一包**：插件开关、冲突、回滚都以行为单位。一包一行，出问题能一眼定位到是哪个包。
- **为什么强制 en + zh 文案**：Plugin Manager 不激活插件就读这些资源。缺中文时不是"少翻译"，是用户在面板里看到英文或包名兜底。
- **为什么校验写得比脚手架重**：模板只能保证起手正确，只有校验能挡住"改了 manifest 忘改 files""图标路径指到包外""详情路径写错"这类静默失败。
- **为什么分四道关**：结构自洽不代表注册成功，注册成功不代表激活，激活不代表用户看得见。前两道（validate / smoke）在本地几秒内跑完，后两道（装、用）在真实会话里才有答案；缺一层就会出现"全绿但什么都没发生"。
- **为什么冒烟用假 ctx 而不是连 DSH**：它要能在 CI 里跑、要能定位"是我注册错了还是环境没起来"。连 DSH 跑不出来的失败，用假 ctx 往往一眼能看见。

## 常见坑

| 现象 | 多半是 |
| --- | --- |
| 插件行出现但状态 `disabled` / `overridden` | 更高优先级的 patch 层赢了；检查是否有同 `id` 的行 |
| 装完 `restart-required` | 替换已装包必须重启，才会加载新的 JS 模块代 |
| 工具不在列表里 | 少 `inject: ['tools']`，或 `ctx.tools.register` 没在 `apply` 里跑到 |
| 页面上没有元素 | `dsh.client.immediately`、`exports["./client"]`、插槽名三者之一错 |
| 图标空白 | 路径出了包、超过 256 KiB，或字节不是声明格式 |
| 详情页显示失败 + Retry | `meta.detail` 路径错或文件超过 1 MiB |
| 改完没变化 | 同 slot id 不代表新代码已加载；刷新页面并看到新内容才算 |
| Skill 装了不生效 | Skill 在**会话启动时**被发现，必须开新会话 |

## Roadmap

- [ ] MCP 配置型 bundle 模板（只写 patch，不写运行时）
- [ ] Agent preset 模板与迁移说明
- [ ] `validate` 增加"与已装 profile 对照"模式（行 id 冲突预检）
- [ ] 插件详情页预览图规范

## 许可

[MIT](LICENSE)