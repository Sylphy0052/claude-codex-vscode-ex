# CCCO 仕様書 v3.0（確定版）

## 0. 本仕様の位置づけ

本仕様書は、VS Code 拡張 **CCCO** の **実装可能な最終仕様**である。  
解釈B（ワークベンチ並置）を採用し、**他拡張UIは埋め込まず**、CCCO は **オーケストレーター / 安全制御 / ログSSOT** に専念する。

---

## 1. 合意済み前提（ユーザー確定事項）

- トリガは **「Codex と 連携」**（Claude は不要）
- トリガは **複数行にまたがっても検出**
- 表記ゆれは吸収（全角/半角、句読点、敬語、語順）
- Codex は **Terminal型**
- トリガ検出後は **即実装**
- dirty tree 検出時も **止めずに即実装**
- dirty tree 対策として **autoStash を行い、実装完了後に自動 pop**
- Codex への指示は **1回の sendText でまとめて投入**
- 必要情報は **可能な限り多く収集**し、handoff doc にまとめる

---

## 2. 全体アーキテクチャ（解釈B）

### 2.1 画面構成（ワークベンチ並置）

- 左：Codex 拡張（Terminal UI）
- 右下：handoff.log の tail 表示（Terminal）
- 左サイドバー（Activity Bar）：CCCO View
  - 状態表示
  - Start / Stop
  - 連携トリガ状態
  - 最新イベント要約

※ CCCO は他拡張UIを埋め込まない。  
※ レイアウトは初回のみ半自動配置、以降は VS Code の復元機構に任せる。

---

## 3. 状態モデル

### 3.1 状態

- **Idle**：監視停止
- **Running**：監視中
- **Error**：自動復旧不能

※ dirty tree による Blocked 状態は廃止（即実装優先のため）

### 3.2 状態遷移

| From | To | 条件 |
|---|---|---|
| Idle | Running | CCCO Start |
| Running | Error | rollback 失敗 / 致命的例外 |
| Error | Idle | CCCO Stop |

---

## 4. トリガ仕様（Codex連携）

### 4.1 トリガ文の意味

ユーザーが Codex との連携・実装開始を意図した指示。

例（すべて発火対象）：

- 「Codexと連携してください」
- 「この作業、Codexと連携して進めたい」
- 「次は Codex と連携して実装をお願いします」

### 4.2 正規化（必須）

検出前に以下を適用する。

- Unicode 正規化（NFKC）
- 全角/半角統一
- 句読点・記号除去
- 連続空白の圧縮
- 大文字小文字無視
- 丁寧表現の吸収（してください／お願いします 等）

### 4.3 マッチ条件（確定）

- **必須語**：
  - `codex`
  - `連携`
- **語順不問**
- **複数行にまたがっても可**
  - 直近 N 行（推奨：200行）を連結して評価
- **否定語が近傍にあれば抑止**
  - `しない`, `不要`, `やめて`, `禁止`

### 4.4 誤爆防止

- クールダウン：30秒
- 正規化後トリガ文の重複抑止

---

## 5. 実行フロー（即実装）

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

---

## 6. dirty tree 即実装ポリシー

### 6.1 autoStash（必須）

- トリガ発火時に dirty tree の場合：

```bash
git stash push -u -m "ccco pre-handoff <timestamp>"
```

### 6.2 実装完了後

- 自動で以下を実行：

```bash
git stash pop
```

### 6.3 記録

- stash 実行・pop 実行の成否を handoff.log に必ず記録

---

## 7. handoff doc 仕様（最大情報）

### 7.1 出力先

- `<workspaceRoot>/.ccco/handoff/<timestamp>_<id>.md`

### 7.2 収集情報

#### A. リポジトリ

- workspace root（WSLパス）
- branch 名
- HEAD SHA
- `git status --porcelain`
- `git diff --name-only`
- `git diff --stat`
- diff 本文（サイズ上限あり）

#### B. コード構造

- `ccco-extension/**` 内主要ファイル
- entry point（extension.ts 等）
- 状態管理・ログ関連ファイル
- package.json（scripts / contributes）

#### C. 実行・検証

- build / test / lint コマンド
- lockfile 種別

#### D. トリガ文脈

- トリガ検出行（正規化前/後）
- 直前 N 行ログ

### 7.3 handoff doc 構成（必須）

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

---

## 8. Codex への自動投入仕様

### 8.1 Terminal 操作

- `vscode.window.createTerminal`
- `terminal.sendText(<payload>, true)`

### 8.2 投入ペイロード（1回）

以下を **1つのテキスト**として送信する。

- handoff doc の絶対パス
- 「必ず doc を最初に読め」
- allowlist（自動生成）
- dirty tree / stash 状態
- 受入基準
- 実装開始命令（即時）

---

## 9. allowlist ポリシー

### 9.1 デフォルト

- `ccco-extension/**`

### 9.2 生成ルール

- 既存変更ファイル
- 関連依存ファイル
- ユーザー指定 allowlist（あれば最優先）

### 9.3 違反時

- allowlist 違反検出時：
  - rollback 実行
  - Error 遷移

---

## 10. ログ（SSOT）

### 10.1 ファイル

- `<workspaceRoot>/.ccco/handoff.log`
- JSON Lines

### 10.2 主なイベント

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

### 10.3 表示

- VS Code Terminal で

```bash
tail -n 200 -f .ccco/handoff.log
```

---

## 11. 設定キー

- `ccco.trigger.regex`
- `ccco.trigger.cooldownSeconds`
- `ccco.codex.terminalName`
- `ccco.handoff.dir`
- `ccco.handoff.maxDiffBytes`
- `ccco.autoStashOnDirtyTree`（default: true）
- `ccco.allowlist.default`

---

## 12. 受入基準（Acceptance）

- 複数行にまたがる「Codex と 連携」指示でトリガ発火
- dirty tree 状態でも stash → 即実装 → stash pop が行われる
- handoff doc が最大情報で生成される
- Codex Terminal に 1 回の sendText で指示が送られる
- handoff.log が SSOT として完全に再構成可能
- 拡張ホストが例外で落ちない

---

## 13. 実装上の最重要注意

- 即実装 × dirty tree は **高リスク設計**であるため、
  - stash
  - ログSSOT
  - ロールバック
を三点セットで必須とする。
- この3点を外す場合、本仕様は成立しない。

---

## 14. 次工程

- extension.ts の責務分割
- トリガ検出器（Normalizer + Regex）
- GitAdapter（stash/pop/rollback）
- HandoffBuilder
- CodexTerminalController
- LogWriter（JSONL）
