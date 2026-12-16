# 贡献流程

人工开发/评审的最短路径。AI 协作者另读 [AGENTS.md](AGENTS.md)；规则细节在 [docs/03](docs/03-conventions.md)。

## 1. 动手之前

1. **判层级**：追加到现有单元，还是新开一个？[docs/05](docs/05-layout-and-scaling.md) §3 有判据。判不清先问，不要猜着开工。
2. **读目标单元**：`CHANGELOG.md`、`docs/DETAIL.md`、`test/`——确认这次会碰到哪些对外契约。
3. **查重**：没有重复 slug、重复 patch 行 `id`、重复工具名。

## 2. 分支与提交

| 分支 | 用途 | 例 |
| --- | --- | --- |
| `feat/<slug>-<topic>` | 新能力 / 新单元 | `feat/repo-stats` |
| `fix/<slug>-<topic>` | 修 bug | `fix/echo-tool-codepoints` |
| `docs/<topic>` | 只改文档 | `docs/versioning` |
| `chore/<topic>` | 脚本、模板、CI | `chore/ci-template` |

提交：`<type>(<scope>): <summary>`，`scope` 用单元 slug 或 `repo`；一个提交只做一件事。

## 3. 流程

```bash
git switch main && git pull
git switch -c feat/<slug>-<topic>

# 新单元
node scripts/new-plugin.mjs <slug> --kind ui --title "..." --description "..."
# 追加需求：直接改目标单元，不跑脚手架

# 改实现 → 加 test 断言 → CHANGELOG 的 Unreleased → DETAIL 限制段

node scripts/validate.mjs --strict
node scripts/smoke.mjs
node scripts/test.mjs
node scripts/sync-index.mjs            # 应无变化

git add -A && git commit -m "feat(<slug>): <summary>"
git push -u origin feat/<slug>-<topic>
```

需要发版时独立一步（不要手改版本号）：

```bash
node scripts/release.mjs <slug> --bump minor
git push && git push --tags
```

## 4. PR 必写

- 解决什么问题，用户在哪个位置看到结果；
- 层级：追加 / 新建 / 仓库级；
- 四道关做到哪一关：贴 `validate` / `smoke` / `test` 输出，装过的贴 `application` 与一次真实回显；
- **没验证的部分**（同时写进 `DETAIL.md` 的限制段）；
- 是否破坏性、是否触发了版本递增。

模板：`.github/PULL_REQUEST_TEMPLATE.md`。

## 5. 评审清单

通用：

- [ ] 层级正确；没有顺手重构无关单元。
- [ ] registry 与真值一致；生成物已重生成（`validate` 会抓）。
- [ ] 版本递增与变更性质匹配；新行为有断言。
- [ ] 文档只写验证过的行为。

插件：工具名/参数/`output.schema`/`render` 对齐；`locale` en+zh 真实；`files` 覆盖运行时；`client.js` 无 `import`。
Skill：`description` 写"什么时候用"；正文有验证步骤；引用的 `references/` 存在。

## 6. 并发

- 同一单元一次只开一个 PR；不同单元可并行。
- `registry/units.json` 与生成物是热点：**后合并的人**重跑 `node scripts/sync-index.mjs` 再提交，不要手工解冲突。
- 版本撞车：后合并者按语义重新 `--bump`。

## 7. 不接受

- 未跑 `validate --strict` / `smoke` / `test` 的改动。
- 手改版本号、registry 或生成物。
- 把未验证的行为写成既成事实。
- 一个包里塞两件事，或顺手重构无关单元。
- 提交 `node_modules`、密钥、个人绝对路径。