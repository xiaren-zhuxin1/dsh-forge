# dsh-forge-scaffold 变更记录

格式：`## [x.y.z] - YYYY-MM-DD`。Skill 没有 manifest，版本真值在 `registry/units.json`，本文件首个版本段必须与它一致。

## Unreleased

## [0.2.0] - 2026-12-16

### Changed

- 开工前先读 `AGENTS.md`：事实源、硬规则、完成定义搬到仓库根，本 skill 只保留操作步骤。
- 补齐"追加 vs 新建"的判定，追加需求不再重跑脚手架。
- 新增步骤：单元测试、`sync-index.mjs`、`release.mjs --bump`、生成物不可手改。
- 完成标准改为三道自动关 + 装一次 + 行为取证 + 报告未验证项。

## [0.1.0] - 2026-12-16

### Added

- 定义"追加 / 新建"的判定与建包步骤：`new-plugin.mjs` / `new-skill.mjs` 到校验、安装、验证的完整链路。
- 明确 Host 工具契约与 Web 插槽注册的写法，以及 `client.js` 不过构建、不能写 `import` 的约束。
- 把"完成标准"落成可执行检查：`validate` + `smoke` 全绿、装进 profile 看到 `applied`、真实调用一次。
