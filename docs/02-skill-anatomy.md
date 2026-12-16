# Skill 解剖：一份可被路由的说明书

Skill 不是插件，它不注册能力、不跑代码。它是一份**任务做法**：模型在判断"这个任务像不像它"之后加载，然后照步骤做。

```
skills/pdf-split/
├── SKILL.md             # 必需：frontmatter + 正文
├── CHANGELOG.md         # 必需：首个版本段 = registry 里的版本
├── references/          # 可选：长文档、参数表、样例，按需读
│   └── flags.md
├── scripts/             # 可选：可执行辅助脚本
│   └── split.py
└── assets/              # 可选：模板、字体、图片
```

Skill 也有版本：真值在 `registry/units.json`（Skill 没有 manifest），由 `node scripts/release.mjs <slug> --bump ...` 统一写入，`CHANGELOG.md` 的首个版本段必须与之相等。语义化版本与破坏性清单见 [版本与发布](06-versioning-and-release.md)。

## 1. frontmatter 只有两个字段

```markdown
---
name: dsh-forge-scaffold
description: Use when adding or changing a DSH plugin bundle or skill inside the dsh-forge repository — scaffolding a package under packages/ or a skill under skills/, wiring ctx.tools.register or a client slot, running scripts/validate.mjs, or installing the result into a DSH profile and verifying it in a new session.
---
```

| 字段 | 规则 |
| --- | --- |
| `name` | 必须等于目录名，kebab-case；改名等于换了一个单元（破坏性） |
| `description` | 必填；这是**唯一的路由依据**。中文描述 ≥ 24 字符，英文 ≥ 40 字符，上限 1024（校验器按语种判定） |

`description` 的写法：

- 写**什么时候该加载**，而不是它内部怎么实现。
- 把用户可能说的词、任务类型、产物形态都写进去（"split a scanned PDF"、"reorder pages"、"per-page images"）。
- 中英混排时，把两类说法都收进去；模型是靠语义匹配，不是精确字符串。
- 不要写"这是一个用来……的 skill"这种自我介绍，浪费的是匹配信号。

```markdown
# ✗ 只描述实现
description: 用 pdfium 逐页渲染并把结果写进 out/ 目录。

# ✗ 空泛
description: 帮助处理 PDF 文件。

# ✓ 触发条件 + 关键词 + 产物
description: Use when a task needs to split a scanned PDF into per-page images, reorder or delete pages, or export a printable A4 copy — takes a local PDF path and writes PNG files plus a manifest.
```

## 2. 正文结构

正文是给执行者看的操作手册，不是宣传页。一份好用的 Skill 通常有这几段：

1. **什么时候用**：补足 description 没覆盖的边界（"用户只贴了截图时也适用"）。
2. **前置条件**：需要的工具、路径、账号；缺了怎么降级、什么时候必须停。
3. **步骤**：编号，每步给确定的动作（命令、代码、检查点），不要写"处理一下"。
4. **验证**：跑什么命令、看哪个字段、什么算通过。
5. **交付**：产物放哪、怎么向用户报告、哪些没做。
6. **常见坑**：最容易踩错的一步和纠正方式。

写法约束：

- 一篇正文控制在 200 行左右。超了就把细节拆进 `references/`，正文只留入口、取舍规则和"什么时候去读"。
- 每条约束放在它生效的位置前面，不要都堆在开头。
- 命令要能直接复制执行，路径用具体形式或明确的占位符（`[INPUT_PDF]`）。
- 不写"我是 AI 助手"之类的自我声明，也不写与任务无关的免责段落。

## 3. 渐进披露

```
SKILL.md                  # 入口：判断、步骤、验证
references/checklist.md   # 细节：长清单、参数表、协议格式
scripts/run.sh            # 机械步骤：能脚本化就别让模型重写
assets/template.docx      # 产物骨架
```

正文要给出**读取条件**，例如"遇到分页问题时读 `references/pagination.md`"，而不是"详情见 references/"。模型不知道什么时候该读，等于没有这份资料。

本仓库的校验器会检查正文里反引号引用的 `references/…`、`scripts/…`、`assets/…` 是否真实存在——引用了不存在的文件会报警告。

## 4. 安装与生效

Skill 装在 `$DSH_HOME/skills/<slug>/`（默认 `~/.dsh/skills/`），**在会话启动时被发现**。

```bash
node scripts/install-skill.mjs pdf-split          # 软链，改仓库即时生效
node scripts/install-skill.mjs pdf-split --copy   # 复制，适合分发
node scripts/install-skill.mjs --list             # 看仓库里哪些装了
```

装完必须**开新会话**验证：旧会话的技能列表在启动时就定了，看不到新装的 Skill 不代表没装上。

## 5. 校验

```bash
node scripts/validate.mjs pdf-split --strict   # frontmatter、description 长度、资源引用、registry 一致性
node scripts/sync-index.mjs                     # 新 Skill 登记后重生成索引
```

会检查：frontmatter 是否存在、`name` 是否等于目录名、`description` 长度（中文 ≥ 24 / 英文 ≥ 40，上限 1024）、正文是否以标题开头、引用的本地资源是否存在、registry 里是否登记、CHANGELOG 首个版本段是否等于 registry 版本。

不检查：内容质量、命令能否跑通、路由是否真的命中。这三件事只能靠做完一次真实任务来确认。

## 6. 交付标准

- `description` 能让人一眼判断"什么任务该用它"。
- 正文有明确的验证步骤，不只是"做完就好"。
- 引用的资源都存在，长资料没有堆在正文里。
- 用一次真实任务跑通，并把结果写进 PR 说明。