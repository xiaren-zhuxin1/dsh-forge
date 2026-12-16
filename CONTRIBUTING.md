# 贡献流程

这是自用的插件工位，流程按"自己三个月后还看得懂"来定。

## 动手之前

1. 读 [插件解剖](docs/01-plugin-anatomy.md) 或 [Skill 解剖](docs/02-skill-anatomy.md)；
2. 确认没有同名包 / 重复行 id / 同名工具；
3. 想清产物形态：Host 插件、Web UI 插件，还是 Skill。

## 流程

```bash
git switch -c feat/time-badge
node scripts/new-plugin.mjs time-badge --kind ui --title "Time badge"
# 写实现、文案、图标、详情
node scripts/validate.mjs --strict
node scripts/smoke.mjs
# 装进 DSH 验证（见 docs/04-verification.md）
git add -A
git commit -m "feat(time-badge): add composer dock clock"
git push -u origin feat/time-badge
```

## PR 里必须写

- 这个包/技能解决什么问题，用户在哪个位置看到结果。
- 四道关做到哪一关：贴 `validate` / `smoke` 输出、`application` 状态、一次真实调用或截图。
- 这次**没**验证的部分（写进 `docs/DETAIL.md` 的「限制」）。

## 不接受

- 未跑校验的改动；
- 把未验证的行为写成既成事实的文案；
- 一个包里塞两件事；
- 提交 `node_modules`、密钥、个人绝对路径。