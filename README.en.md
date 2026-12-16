# dsh-forge

[中文说明](README.md) · [MIT](LICENSE) · Node ≥ 20

A long-lived workbench for **DeepSeek Harness (DSH)** plugin bundles and skills: one repo root, many independent units, each with its own version, changelog, tests and docs. Humans and AI agents follow the same rules.

- **No build step** — native ESM, no bundler, no committed artifacts.
- **Independent units** — a unit is a directory you can install, disable, version and tag on its own. The root only holds governance and tooling.
- **Four gates** — structure (`validate`) → automated (`smoke` + unit tests) → activation (install into a profile) → behaviour (one real call or one refreshed page).

## Layout

```
AGENTS.md                   hard contract for AI agents and scripts
registry/units.json         unit registry: inventory, versions, status — the only index
packages/<slug>/            plugin unit: manifest + patch + entry (+ client.js + test/ + CHANGELOG)
skills/<slug>/              skill unit: SKILL.md + CHANGELOG + references/ scripts/ assets/
templates/                  scaffolds copied by scripts/new-*
scripts/                    validate / smoke / test / sync-index / release / new-* / install-skill
docs/                       00 quickstart · 01 plugin · 02 skill · 03 conventions · 04 verification
                            05 layout & scaling · 06 versioning & release · 07 collaboration · INDEX
```

Generated, never hand-edited: the `units:begin/end` block in this repo's Chinese README and `docs/INDEX.md`.

## Quick start

```bash
git clone https://github.com/xiaren-zhuxin1/dsh-forge.git
cd dsh-forge
node scripts/validate.mjs --strict
node scripts/smoke.mjs
node scripts/test.mjs

node scripts/new-plugin.mjs time-badge --kind ui --title "Time badge" --description "..."
node scripts/new-skill.mjs pdf-split --description "Use when a task needs to split a scanned PDF into per-page images."
```

Scaffolding also registers the unit in `registry/units.json` and regenerates the index. Install a bundle with **Plugins** > **Add plugin** (pick the package directory); install a skill with `node scripts/install-skill.mjs <slug>` and verify it in a **new session**.

## Commands

| Command | Effect |
| --- | --- |
| `node scripts/validate.mjs [slug] [--strict]` | structure + registry + index consistency |
| `node scripts/smoke.mjs [slug]` | load each bundle with a fake ctx, check registered shapes |
| `node scripts/test.mjs [slug]` | unit tests via `node --test` |
| `node scripts/sync-index.mjs` | regenerate the unit table and `docs/INDEX.md` |
| `node scripts/release.mjs <slug> --bump patch\|minor\|major` | bump version, promote changelog, validate, commit, tag |
| `node scripts/new-plugin.mjs` / `new-skill.mjs` | scaffold + register |
| `node scripts/install-skill.mjs <slug> [--copy\|--list]` | link or copy a skill into `$DSH_HOME/skills` |

CI lives in `templates/ci/validate.yml`; copy it to `.github/workflows/validate.yml` once the pushing credential has `workflow` scope.

## Append or create

Prefer appending when the result shares the same visible place, the same on/off switch, the same dependency set and the same narrative. Create a new unit when it needs its own switch, its own release cadence, a heavy dependency, its own icon/detail page, or when one file would pass ~400 lines. Full decision table: [docs/05-layout-and-scaling.md](docs/05-layout-and-scaling.md).

Appending means four moves together: implementation, a test assertion, a `CHANGELOG` entry, and the limitations section of `DETAIL.md`.

## Versioning

- Per-unit semver. Plugin truth in `package.json`, skill truth in `registry/units.json`; both must match the first version heading of the unit's `CHANGELOG.md` (enforced by `validate`).
- Tags are `<slug>@v<version>`, annotated, on `main`; never moved, reused or force-pushed.
- Only `scripts/release.mjs` writes versions. Breaking contract list and 0.x rules: [docs/06-versioning-and-release.md](docs/06-versioning-and-release.md).

## Who reads what

| Reader | Entry | Then |
| --- | --- | --- |
| Human (develop/review) | [CONTRIBUTING.md](CONTRIBUTING.md) | collaboration → conventions → unit → verification |
| Human (install only) | quick start above | install → plugin row → new session |
| AI agent | [AGENTS.md](AGENTS.md) | hard rules → relevant docs → the unit's definition of done |
| New maintainer | [docs/00-quickstart.md](docs/00-quickstart.md) | quickstart → anatomy → conventions |

## License

[MIT](LICENSE)