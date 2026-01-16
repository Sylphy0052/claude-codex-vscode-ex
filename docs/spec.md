# Codex 実装指示書【最終確定版】

VS Code拡張「CCCO」
（WSL + tmux外部起動 / TreeView / Codex直接編集 / 自動ロールバック）

---

## 0. 本書の位置づけ（重要）

- 本書は **Codexにそのまま渡して実装させるための最終仕様**である
- 曖昧解釈・実装裁量を極力排除している
- 本書に書かれていない挙動は **実装しない**

---

## 1. 基本方針（不変）

- tmuxは **外部起動**
- Claude Code / Codex は **CLI**
- UIは **TreeViewのみ**
- ログファイルを **Single Source of Truth**
- Codexは **直接編集**
- 危険動作はすべて **自動ロールバック**

---

## 2. 状態モデル（明示定義）

### 2.1 状態一覧

| 状態 | 意味 |
|---|---|
| Idle | tmux未起動 |
| Running | tmux起動済・監視中 |
| Blocked | 自動処理停止（人間介入待ち） |
| Error | 実行失敗・自動復旧不能 |

### 2.2 状態遷移ルール（厳守）

- Idle → Running : `ccco.start`
- Running → Blocked :
  - dirty tree 検出
  - STOP_QUESTION 検出
- Running → Error :
  - allowlist違反
  - acceptance失敗
  - ロールバック失敗
- Blocked → Running :
  - ユーザがClaude側で修正し、新しい IMPLEMENTATION_REQUEST が来た場合のみ
- Error → Idle :
  - ユーザが手動で復旧後 `ccco.stop`

---

## 3. IMPLEMENTATION_REQUEST 仕様（確定）

### 3.1 抽出ルール（安全側）

- `## IMPLEMENTATION_REQUEST` 行を検出
- **その直後の行から、最初の空行 or EOF まで**を YAML とする
- YAML parse に失敗した場合：
  - 何もしない
  - 状態変更しない
  - Codexを起動しない

### 3.2 必須キー

```yaml
id: string            # 必須・一意
files:                # 必須・allowlist
  - path: string
acceptance: string[]  # 任意
goal: string           # 任意
```

---

## 4. allowlist 正規化ルール（必須）

比較前に **必ず正規化**すること：

1. workspace root からの相対パスに変換
2. 先頭の `./` を除去
3. パス区切りを `/` に統一

### 4.1 allowlist違反定義

```
normalized(changed_files) - normalized(allowlist)
```

が **1つでも存在したら即違反**

---

## 5. Codex 起動仕様（確定）

### 5.1 Codex コマンドテンプレート（MUST）

設定キー：

```
ccco.codexCommandTemplate
default: codex exec --prompt {{PROMPT_JSON}}
```

- `{{PROMPT_JSON}}` は **JSON.stringify(prompt)** で置換
- Codex実装時は **必ずこのテンプレを使う**

### 5.2 Codex PROMPT 必須内容

- ALLOWLIST
- STOPルール
- REQUEST YAML

---

## 6. STOP_QUESTION 仕様（確定）

### 6.1 検出

- `logs/codex.log` の最後から
- `STOP_QUESTION:` を含む行を検出

### 6.2 動作

- 差分が存在する場合：
  - `ccco.rollbackOnStopQuestion == true` → 即ロールバック
- 状態を **Blocked** に遷移
- TreeViewに STOP_QUESTION 内容を表示
- 自動処理は再開しない

---

## 7. ロールバック仕様（確定）

### 7.1 実行順

1. `git restore --source=HEAD --staged --worktree .`
2. 失敗時のみ `git reset --hard HEAD`

### 7.2 ロールバック失敗時

- 状態を Error
- ユーザへ手動復旧を指示

---

## 8. dirty tree ブロック（厳格）

- 以下のタイミングで必ず実行：
  - Codex起動前
- `git status --porcelain` が非空なら：
  - 状態 = Blocked
  - Codex起動しない

---

## 9. 受入基準（Codex完了条件）

- TypeScript strict でビルド成功
- 上記状態遷移がすべて実装されている
- allowlist / acceptance / STOP_QUESTION がすべて機能する
- 拡張ホストが例外で落ちない

---

## 10. Codex 実装制約（再掲）

- 編集可能範囲：`ccco-extension/**` のみ
- それ以外は一切変更禁止
- 不明点があれば：

```
STOP_QUESTION: <質問内容>
```

を出して **即停止**
