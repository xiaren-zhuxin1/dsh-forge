# Skill 解剖

Skill 不注册能力、不跑代码，它是一份**任务做法**：模型判断"这任务像不像它"后加载，再照步骤做。

```
skills/pdf-split/
├── SKILL.md             frontmatter + 正文
├── CHANGELOG.md         首个版本段 = registry 版本
├── references/          长资料，按需读
├── scripts/             可执行的机械步骤
└── assets/              模板、字体、产物骨架
```

版本、发布与破坏性契约见 [约定与版本](03-conventions.md#版本)。

## frontmatter 只有两个字段

```markdown
---
name: dsh-forge-scaffold
description: Use when adding or changing a DSH plugin bundle or skill inside the dsh-forge repository — appending a feature to an existing unit, scaffolding a new package, adding unit tests, or releasing a version with scripts/release.mjs.
---
```

| 字段 | 规则 |
| --- | --- |
| `name` | 等于目录名，kebab-case；改名等于换单元（破坏性） |
| `description` | **唯一的路由依据**。中文 ≥ 24 字符、英文 ≥ 40，上限 1024（校验器按语种判） |

`description` 写**什么时候该加载**，不是内部实现：

```markdown
# ✗ 空泛 / 只描述实现
description: 帮助处理 PDF 文件。
description: 用 pdfium 逐页渲染并写进 out/。

# ✓ 触发条件 + 关键词 + 产物
description: Use when a task needs to split a scanned PDF into per-page images, reorder or delete pages, or export a printable A4 copy — takes a local PDF path and writes PNGs plus a manifest.
```

## 正文结构

1. **什么时候用**：补足 description 没覆盖的边界。
2. **前置条件**：工具、路径、账号；缺了怎么降级、何时必须停。
3. **步骤**：编号，每步给确定动作（命令、代码、检查点），不写"处理一下"。
4. **验证**：跑什么、看哪个字段、什么算通过。
5. **交付**：产物放哪、怎么报告、哪些没做。
6. **坑**：最容易踩错的一步与纠正方式。

约束：正文约 200 行以内；超了拆进 `references/`，正文只留入口与"什么条件下读哪份"。命令要能直接复制，路径用具体值或明确占位符（`[INPUT_PDF]`）。不写自我声明与无关免责段。

## 渐进披露

正文要给出**读取条件**："遇到分页问题时读 `references/pagination.md`"，而不是"详情见 references/"——模型不知道何时该读，等于没有这份资料。

校验器会检查正文里反引号引用的 `references/…`、`scripts/…`、`assets/…` 是否存在。

## 安装与生效

装在 `$DSH_HOME/skills/<slug>/`（默认 `~/.dsh/skills/`），**会话启动时被发现**。

```bash
node scripts/install-skill.mjs <slug>          # 软链，改仓库即时生效
node scripts/install-skill.mjs <slug> --copy   # 复制，适合分发
node scripts/install-skill.mjs --list          # 看装没装
```

装完必须**开新会话**验证：旧会话的技能列表在启动时已定。

## 校验

```bash
node scripts/validate.mjs <slug> --strict   # frontmatter、description 长度、资源引用、registry 一致性
node scripts/sync-index.mjs                 # 新 Skill 登记后重生成索引
```

不查：内容质量、命令能否跑通、路由是否真的命中——只能靠一次真实任务确认。

## 交付标准

- `description` 能一眼判断"什么任务该用它"。
- 正文有可执行的验证步骤，不只是"做完就好"。
- 引用的资源都存在，长资料没堆在正文里。
- 真实任务跑通一次，结果写进 PR 说明。