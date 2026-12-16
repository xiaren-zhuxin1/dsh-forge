# 5 分钟上手

这个仓库不引入构建工具、不装依赖、不打包。所有插件都是可以直接被 DSH 加载的原生 ESM 目录，所有 Skill 都是 `SKILL.md` 加可选资料。

## 前置

- Node.js ≥ 20（只用 `node:` 内置能力，不需要 npm install）。
- 一个能装本地插件的 DSH（**Plugins** > **Add plugin** 选目录即可）。
- 想装 Skill 的话，知道自己的 `DSH_HOME`（默认 `~/.dsh`）。

```bash
node -v
node scripts/validate.mjs      # 仓库自带校验，先确认基线是绿的
node scripts/smoke.mjs         # 契约冒烟：用假 ctx 真跑一遍 apply / factory
```

## 路线 A：先看现成的 UI 插件

`packages/hello-dock` 是最小可用 Web UI 插件：往 `conversation.composer.dock` 插槽挂一枚徽章。

1. **Plugins** > **Add plugin**，选 `packages/hello-dock` 目录。
2. 确认插件行 `enabled`、标题是「Forge 工位徽章」。
3. 开新会话或刷新页面，输入框下方应出现 `dsh-forge` 徽章。
4. 改 `client.js` 里的文字再刷新，确认新文案生效——这一步验证的是「加载了你的代码」，而不只是「插件行了」。

## 路线 B：先看现成的 Host 工具插件

`packages/echo-tool` 注册工具 `forge_echo`，零依赖、无副作用。

1. 装 `packages/echo-tool`。
2. 开新会话，让模型调用 `forge_echo`，参数 `text: "hello forge"`、`uppercase: true`。
3. 期望返回 `text: "HELLO FORGE"`、`length: 11`、`sha256` 与 `printf '%s' 'HELLO FORGE' | shasum -a 256` 一致。

## 路线 C：写自己的插件

```bash
node scripts/new-plugin.mjs time-badge --kind ui \
  --title "Time badge" \
  --description "Shows the local time next to the composer."

node scripts/new-plugin.mjs repo-stats --kind host \
  --title "Repo stats" \
  --description "Adds a repo_stats tool that counts files by extension."

node scripts/validate.mjs time-badge
```

生成后按这个顺序填：

1. `index.js` / `client.js` 里的 TODO。
2. `locale/en.json`、`locale/zh.json` 的 `meta.title` 和 `meta.description`。
3. `docs/DETAIL.md` 的功能 / 用法 / 限制。
4. `icon.svg`（原创图形，≤ 256 KiB）。
5. `package.json` 的 `description` 与 `files`。

字段含义见 [插件解剖](01-plugin-anatomy.md)。

## 路线 D：写自己的 Skill

```bash
node scripts/new-skill.mjs pdf-split \
  --description "Use when a task needs to split a scanned PDF into per-page images or reorder pages."

node scripts/install-skill.mjs pdf-split
node scripts/validate.mjs pdf-split
```

装完**开新会话**，Skill 在会话启动时被发现。写法约定见 [Skill 解剖](02-skill-anatomy.md)。

## 目录速查

```
packages/<slug>/     插件包：manifest + patch + 运行时入口（+ client.js）
skills/<slug>/       Skill：SKILL.md + references/ scripts/ assets/
templates/           脚手架模板，scripts/new-* 从这复制
scripts/             validate / new-plugin / new-skill / install-skill
docs/                写插件和 Skill 的规则与清单
```

## 三条最容易踩的线

- **不要**手写 profile 的 `package.json` / `cordis.patch.yml`，装插件走 **Plugins** 面板；手写会让你下次安装被 profile 状态覆盖。
- patch 里的 `config` 是**整体替换**，不是深合并；改一个字段要把其余字段一起重述。
- `client.js` 不过构建，不能写 `import`；React 从 `factory(require)` 取。