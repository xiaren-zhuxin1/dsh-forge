# 变更记录

格式：`- 类型(范围): 一句话`，类型沿用 Conventional Commits。未发布的改动放在 `Unreleased` 下。

## Unreleased

### 新增

- feat(repo): 建立仓库骨架 —— `packages/` 插件区、`skills/` 技能区、`templates/` 脚手架、`docs/` 规则、`scripts/` 工具链。
- feat(scripts): `validate.mjs` 静态校验（manifest / patch 方言 / 入口语法 / locale / 图标 / files / SKILL frontmatter），支持单包过滤与 `--strict`。
- feat(scripts): `smoke.mjs` 契约冒烟 —— 用假 ctx 真跑 `apply` / `client.js` 的 `factory`，检查工具与插槽注册形状。
- feat(scripts): `new-plugin.mjs`、`new-skill.mjs`、`install-skill.mjs` 三个脚手架与安装脚本。
- feat(hello-dock): 最小可用 Web UI 插件示例，往 `conversation.composer.dock` 挂一枚徽章。
- feat(echo-tool): 零依赖 Host 工具插件示例，注册 `forge_echo`（回显 + 长度 + sha256）。
- feat(skill): `dsh-forge-scaffold` —— 在本仓库新建/修改插件与 Skill 时加载。
- docs: 快速上手、插件解剖、Skill 解剖、仓库约定、验证清单。
- chore(ci): 提供 `templates/ci/validate.yml`（push/PR 跑 validate --strict + smoke + 脚手架冒烟）；放到 `.github/workflows/` 即可启用。