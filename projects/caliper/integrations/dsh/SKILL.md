# DSH skill：用 caliper 发布金融结论

## 何时用
任何要输出“方向/仓位/估值判断”的金融分析。

## 步骤
1. 构建数据包：
   `caliper data build --symbol <6位> --asof <YYYY-MM-DD> -o /tmp/bundle.json`
2. 产出结构化结论 `verdict.json`（Verdict schema；没有方向就写 `no_call`）。
3. 审计（必须带数字溯源）：
   `caliper verify --verdict /tmp/verdict.json --data /tmp/bundle.json --provenance`
   非 0 退出 → 按提示修复，不要绕过。
4. 发布（PASS 才允许）：
   `caliper publish --verdict /tmp/verdict.json --data /tmp/bundle.json --out <dir> --key <key>`
5. 发布前复核：
   `caliper verify-receipt --dir <dir> --key <key>`

## 禁止
- 手改 `verdict.json` 后再 present（收据会 R701）。
- `REFUSED` / `DEGRADED` 直接发布（DEGRADED 需显式 `--allow-degraded` 并记录理由）。
- 把 `data_gaps` 里的字段写进断言（G2 会 F101X）。
