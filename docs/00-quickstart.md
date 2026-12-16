# 5 分钟上手

这个仓库不引入构建工具、不装依赖、不打包。所有插件都是可以直接被 DSH 加载的原生 ESM 目录，所有 Skill 都是 `SKILL.md` 加可选资料。

## 前置

- Node.js ≥ 20（只用 `node:` 内置能力，不需要 npm install）。
- 一个能装本地插件的 DSH（**Plugins** > **Add plugin** 选目录即可）。
- 想装 Skill 的话，知道自己的 `DSH_HOME`（默认 `~/.dsh`）。

```bash
node -v
node scripts/validate.mjs --strict   # 结构 + registry + 索引一致性
node scripts/smoke.mjs               # 契约冒烟：假 ctx 真跑 apply / factory
node scripts/test.mjs                # 单元测试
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

1. `index.js` / `client.js` 里的占位实现。
2. `test/` 里的骨架断言 → 换成真实行为断言。
3. `locale/en.json`、`locale/zh.json` 的 `meta.title` 和 `meta.description`。
4. `docs/DETAIL.md` 的功能 / 用法 / 限制。
5. `icon.svg`（原创图形，≤ 256 KiB）。
6. `package.json` 的 `description` 与 `files`。

脚手架已经替你做了：建目录、写骨架（含 `test/` 与 `CHANGELOG.md`）、**登记 `registry/units.json`**、重生成索引。字段含义见 [插件解剖](01-plugin-anatomy.md)，版本与发版见 [版本与发布](06-versioning-and-release.md)。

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
packages/<slug>/     插件单元：manifest + patch + 入口（+ client.js + test/ + CHANGELOG）
skills/<slug>/       Skill 单元：SKILL.md + CHANGELOG + references/ scripts/ assets/
registry/units.json  单元登记表：清单 / 版本 / 状态 —— 唯一索引
templates/           脚手架模板，scripts/new-* 从这复制
scripts/             validate / smoke / test / sync-index / release / new-* / install-skill
docs/                00 上手 · 01 插件 · 02 Skill · 03 约定 · 04 验证 · 05 生长 · 06 版本 · 07 协作
AGENTS.md            AI/脚本的硬契约：事实源、完成定义、禁止项
```

## 三条最容易踩的线

- **不要**手写 profile 的 `package.json` / `cordis.patch.yml`，装插件走 **Plugins** 面板。
- patch 里的 `config` 是**整体替换**，不是深合并；改一个字段要把其余字段一起重述。
- `client.js` 不过构建，不能写 `import`；React 从 `factory(require)` 取。

## 写完以后

- 想加进现有单元还是新开一个？看 [布局与生长](05-layout-and-scaling.md) 的判据。
- 发版：`node scripts/release.mjs <slug> --bump minor`，然后 `git push && git push --tags`。
- 交接给 AI 或别人：把 [AGENTS.md](../AGENTS.md) 交给它，规则与完成定义都在里面。