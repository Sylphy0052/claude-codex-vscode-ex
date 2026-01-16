# CCCO VS Code Extension

CCCO は VS Code 拡張向けの **Codex 連携オーケストレーター**です。  
他拡張 UI の埋め込みは行わず、**安全制御・ログSSOT・handoff 生成**に専念します。

## 仕様概要（v3.0 確定）

- トリガは「Codex と 連携」の意図を検出（Claude は不要）
- 複数行にまたがる指示を検出
- dirty tree でも即実装（autoStash → 実装 → pop）
- Codex Terminal へ **1回の sendText** で指示投入
- handoff doc と handoff.log を SSOT として記録

詳細は `docs/spec.md` を参照してください。

## インストール（VSIX）

1. `cd ccco-extension`
2. `npm install`
3. `npm run compile`
4. `npx @vscode/vsce package`
5. `code --install-extension ccco-0.1.0.vsix`

`code` コマンドが使えない場合は、VS Code で
`Shell Command: Install 'code' command in PATH` を実行してください。

## 画面構成（解釈B）

- 左：Codex 拡張（Terminal UI）
- 右下：`handoff.log` tail 表示（Terminal）
- 左サイドバー（Activity Bar）：CCCO View
  - 状態表示（Idle/Running/Error）
  - Start / Stop
  - トリガ状態
  - 最新イベント要約

## トリガ検出

### 正規化（必須）

- Unicode 正規化（NFKC）
- 全角/半角統一
- 句読点・記号除去
- 連続空白の圧縮
- 大文字小文字無視
- 丁寧表現の吸収（してください／お願いします 等）

### マッチ条件

- 必須語：`codex` と `連携`
- 語順不問
- 直近 N 行（推奨 200 行）を連結して評価
- 否定語（`しない`, `不要`, `やめて`, `禁止`）が近傍なら抑止
- クールダウン 30 秒 + 重複抑止

## 実行フロー（即実装）

1. トリガ検出
2. Preflight 実行
3. dirty tree 検出
4. autoStash 実行
5. handoff doc 生成
6. handoff.log 追記
7. Codex Terminal 起動（または再利用）
8. **1回の sendText で指示投入**
9. Codex 実装実行
10. 実装完了検出
11. stash 自動 pop
12. 最終イベント記録

## dirty tree 即実装ポリシー

- dirty tree の場合は必ず stash を作成
- 実装完了後に stash を自動 pop
- 成否は handoff.log に記録

## handoff doc

- 出力先：`<workspaceRoot>/.ccco/handoff/<timestamp>_<id>.md`
- 収集対象（最大情報）
  - リポジトリ情報（branch, HEAD, diff, status 等）
  - 主要ファイル一覧（`ccco-extension/**`）
  - build / test / lint / lockfile
  - トリガ文脈（正規化前後 + 直前 N 行）

### 構成（必須）

1. Title / Timestamp
2. Trigger Intent
3. Objective / Scope
4. Constraints / Safety Rules
5. Repo Snapshot
6. Relevant Files
7. Diff Summary
8. Runbook
9. Acceptance Criteria
10. Risks & Notes

## Codex への投入ペイロード（1回）

1 つのテキストとして以下を送信します。

- handoff doc の絶対パス
- 「必ず doc を最初に読め」
- allowlist（自動生成）
- dirty tree / stash 状態
- 受入基準
- 実装開始命令（即時）

## allowlist ポリシー

- デフォルト：`ccco-extension/**`
- 生成ルール：既存変更ファイル + 関連依存 + ユーザー指定（最優先）
- 違反時：rollback 実行 → Error 遷移

## ログ（SSOT）

- `<workspaceRoot>/.ccco/handoff.log`（JSON Lines）
- 表示コマンド：

```bash
tail -n 200 -f .ccco/handoff.log
```

### 主なイベント

- TRIGGER_DETECTED
- PREFLIGHT_DONE
- DIRTY_TREE_DETECTED
- STASH_CREATED
- HANDOFF_DOC_WRITTEN
- CODEX_INVOKED
- IMPLEMENTATION_DONE
- STASH_POPPED
- ROLLBACK_FAILED
- ERROR

## 設定キー

- `ccco.trigger.regex`
- `ccco.trigger.cooldownSeconds`
- `ccco.trigger.terminalNames`
- `ccco.trigger.ignoreSelfPayload`
- `ccco.trigger.selfPayloadMarkers`
- `ccco.codex.terminalName`
- `ccco.handoff.dir`
- `ccco.handoff.maxDiffBytes`
- `ccco.autoStashOnDirtyTree`（default: true）
- `ccco.allowlist.default`

## 受入基準

- 複数行にまたがる「Codex と 連携」指示でトリガ発火
- dirty tree 状態でも stash → 即実装 → stash pop が行われる
- handoff doc が最大情報で生成される
- Codex Terminal に 1 回の sendText で指示が送られる
- handoff.log が SSOT として完全に再構成可能
- 拡張ホストが例外で落ちない
