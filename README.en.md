# dsh-forge

[中文说明](README.md) · [MIT](LICENSE) · Node ≥ 20

A private workbench for **DeepSeek Harness (DSH)** plugin bundles and skills: templates, a scaffolder, a structural validator, and two examples that show a visible result the moment they are installed.

The repo exists to make "add a plugin" a mechanical step instead of a redesign: copy a template, fill the TODOs, run the validator.

Principles:

- **No build step** — native ESM, no bundler, no committed artifacts. `node scripts/validate.mjs` is the whole build.
- **Four gates** — static validation, contract smoke, activation in a profile, and one real call or one refreshed page. The first two alone are not done.
- **One bundle, one job** — one tool, one tool family, or one UI element. Split, do not merge.

## Layout

```
packages/<slug>/      plugin bundle: manifest + patch + runtime entry (+ client.js)
skills/<slug>/        skill: SKILL.md + optional references/ scripts/ assets/
templates/            scaffolds copied by scripts/new-*
scripts/              validate / new-plugin / new-skill / install-skill
docs/                 quickstart, plugin anatomy, skill anatomy, conventions, verification
```

Every bundle has the same shape:

```
package.json        exports / files / dsh.bundle / dsh.client
cordis.patch.yml    inserts one row into the profile's plugin table
index.js            Host half: apply(ctx, config)
client.js           optional Web half, loaded without a build
locale/en.json      display title + description (en and zh required here)
locale/zh.json
docs/DETAIL.md      detail page: features / usage / limitations
icon.svg            original artwork, ≤ 256 KiB, inside the package
```

## Quick start

```bash
git clone https://github.com/xiaren-zhuxin1/dsh-forge.git
cd dsh-forge
node scripts/validate.mjs

# an existing UI example: badge in the composer dock
# an existing tool example: forge_echo (text, length, sha256)
node scripts/new-plugin.mjs time-badge --kind ui --title "Time badge"
node scripts/new-skill.mjs pdf-split --description "Use when a task needs to split a scanned PDF into per-page images."
```

Install a bundle with **Plugins** > **Add plugin** and pick the package directory. A skill is installed into `$DSH_HOME/skills` with `node scripts/install-skill.mjs <slug>`, and only appears in a **new session**.

## Commands

| Command | Effect |
| --- | --- |
| `node scripts/validate.mjs` | validate every bundle and skill |
| `node scripts/validate.mjs <slug>` | validate one |
| `node scripts/validate.mjs --strict` | treat warnings as failures (CI) |
| `node scripts/smoke.mjs [slug]` | load each bundle with a fake ctx and check the registered shapes |
| `node scripts/new-plugin.mjs <slug> [--kind host\|ui]` | scaffold a bundle |
| `node scripts/new-skill.mjs <slug> --description "..."` | scaffold a skill |
| `node scripts/install-skill.mjs <slug> [--copy]` | link or copy a skill into `$DSH_HOME/skills` |

## What the validator proves, and what it does not

It proves the manifest, patch dialect, entry syntax, locale metadata, icon bytes, `files` coverage and skill frontmatter are self-consistent. The smoke script proves `apply` / `factory` run and register well-shaped tools and slots. Neither proves that the profile can resolve your patch, that the tool schema is accepted at runtime, or that a slot exists. Those need an install and one observed call — see [docs/04-verification.md](docs/04-verification.md).

## Docs

- [Quickstart](docs/00-quickstart.md)
- [Plugin anatomy](docs/01-plugin-anatomy.md)
- [Skill anatomy](docs/02-skill-anatomy.md)
- [Conventions](docs/03-conventions.md)
- [Verification](docs/04-verification.md)

## License

[MIT](LICENSE)