# 贡献流程

完整流程、评审清单与并发规则在 [docs/07-collaboration.md](docs/07-collaboration.md)；AI 协作者另读 [AGENTS.md](AGENTS.md)。这份文件只留最短可执行的版本。

## 动手之前

1. 判层级：追加到现有单元，还是新开一个？判据在 [docs/05-layout-and-scaling.md](docs/05-layout-and-scaling.md) 第 3 节。
2. 读目标单元的 `CHANGELOG.md`、`docs/DETAIL.md`、`test/`，确认这次改动会碰到哪些契约。
3. 确认没有重复 slug、重复 patch 行 id、重复工具名。

## 流程

```bash
git switch main && git pull
git switch -c feat/<slug>-<topic>

# 新单元才需要；追加需求直接改目标单元
node scripts/new-plugin.mjs <slug> --kind ui --title "..." --description "..."

# 改实现 → 改 test/ → CHANGELOG 的 Unreleased 记一条 → DETAIL 限制段同步

node scripts/validate.mjs --strict
node scripts/smoke.mjs
node scripts/test.mjs
node scripts/sync-index.mjs        # 改了 registry 才需要，跑完索引应无变化

git add -A && git commit -m "feat(<slug>): <summary>"
git push -u origin feat/<slug>-<topic>
```

需要发版时单独一步：

```bash
node scripts/release.mjs <slug> --bump minor
git push && git push --tags
```

## PR 里必须写

- 这次解决什么问题，用户在哪个位置看到结果。
- 层级判断：追加 / 新建 / 仓库级。
- 四道关做到哪一关：贴 `validate` / `smoke` / `test` 输出，装过的贴 `application` 与一次真实回显。
- 这次**没**验证的部分（同时写进 `docs/DETAIL.md` 的限制段）。
- 是否破坏性、是否触发了版本递增。

模板：`.github/PULL_REQUEST_TEMPLATE.md`。

## 不接受

- 未跑 `validate --strict` / `smoke` / `test` 的改动。
- 手改版本号、registry 或生成物。
- 把未验证的行为写成既成事实的文案。
- 一个包里塞两件事，或顺手重构无关单元。
- 提交 `node_modules`、密钥、个人绝对路径。