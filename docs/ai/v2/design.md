# AI質問アプリV2 設計書

## 1. 文書情報
- **対象システム**: AI質問アプリ V2
- **保存先パス**: `docs/ai/v2/design.md`
- **参照ドキュメント**: `docs/ai/v2/requirements.md`（要件ID: `REQ-V2-01` 〜 `REQ-V2-08`）
- **設計方針**:
  - 既存のTODOアプリおよびAI質問アプリV1（`src/apps/ai/` 直下）とはファイル・ルーティング・DBテーブルを完全に分離し、破壊的変更を行わない。
  - V1の具体的なファイル構成（`views/ai/` や `public/ai/` の詳細構成、使用RDBMS等）のうち、本環境から直接参照できない箇所は「**要確認**」として明記する。

---

## 2. 設計項目一覧（トレーサビリティ）

各設計セクションには `DES-V2-01` から連番を付与し、要件定義書の `REQ-V2-xx` と対応づける。

| 設計ID | 設計項目 | 対応要件ID | 概要 |
| :--- | :--- | :--- | :--- |
| **DES-V2-01** | ファイル構成と役割分担 | `REQ-V2-07`, `REQ-V2-08` | V1と干渉しないV2専用のディレクトリ・ファイル配置と責務分離 |
| **DES-V2-02** | 画面設計（UI・状態遷移） | `REQ-V2-01`, `REQ-V2-02`, `REQ-V2-03`, `REQ-V2-04`, `REQ-V2-05` | 会話一覧・チャット履歴（直近20往復）・送信フォーム・ローディング制御の画面仕様 |
| **DES-V2-03** | データベース設計（テーブル・制約・並び順） | `REQ-V2-01`, `REQ-V2-03`, `REQ-V2-04` | V2専用の会話テーブルと往復（ターン）テーブルの分離、外部キー・インデックス・取得順 |
| **DES-V2-04** | API設計（エンドポイント・入出力仕様） | `REQ-V2-01`, `REQ-V2-02`, `REQ-V2-03`, `REQ-V2-04`, `REQ-V2-05` | `/ai/v2/`、`/api/ai/v2/conversations`、`/api/ai/v2/conversations/:id/turns` のI/F定義 |
| **DES-V2-05** | 質問送信・文脈組み立て処理設計 | `REQ-V2-01`, `REQ-V2-03`, `REQ-V2-05` | 検証 → 履歴取得 → `user`/`model` 組み立て（直近5往復）→ Gemini呼出 → 1往復保存 → 201応答の流れ |
| **DES-V2-06** | 失敗時および公開停止時の動作設計 | `REQ-V2-06`, `REQ-V2-07`, `REQ-V2-08` | API/DBエラー時のロールバック・画面通知と、環境変数・停止フラグによる公開停止制御 |

---

## 3. 詳細設計

### DES-V2-01: ファイル構成と役割分担
- **対応要件**: `REQ-V2-07`（既存機能への非干渉）、`REQ-V2-08`（機密情報保護・停止制御）

TODOアプリ（`src/apps/todo/`、`views/todo/`、`public/todo/`）およびAI V1の配置規則を踏襲し、V2専用ファイルとして以下を配置する。

| パス（想定） | 役割・責務 | 備考 / 確認状況 |
| :--- | :--- | :--- |
| `index.ts`（既存改修） | `/ai/v2`（画面ルーター）および `/api/ai/v2`（APIルーター）のマウント追加。既存ルート（`/todo`、`/ai` 等）は変更しない。 | **要確認**: 既存V1のマウントパスとルーター登録方法 |
| `src/apps/ai/v2/aiV2Router.ts` | V2の画面ルート（`GET /`）およびAPIルート（`/conversations`、`/conversations/:id/turns`）の定義と、公開停止チェックミドルウェアの適用。 | 新規作成 |
| `src/apps/ai/v2/aiV2Controller.ts` | リクエストパラメータのバリデーション、HTTPステータスコード制御、サービス／モデル層の呼び出し、JSON/HTMLレスポンス返却。 | 新規作成 |
| `src/apps/ai/v2/aiV2Service.ts` | 文脈履歴（直近5往復）の組み立て、Gemini APIの呼び出し、エラーハンドリング（またはV1のGemini呼び出し共通モジュールの利用）。 | **要確認**: V1のGemini呼び出し実装が分離されている場合は再利用可否を確認 |
| `src/apps/ai/v2/aiV2Model.ts` | `db.ts` を利用したV2専用テーブル（会話・往復）へのSQLクエリ実行（CRUD・件数制限・並び順制御）。 | 新規作成 |
| `views/ai/v2/index.ejs` | V2の対話画面テンプレート（左：会話一覧ペイン、右：チャット表示・入力ペイン）。 | **要確認**: V1の `views/` 配下のディレクトリ構成・レイアウト共通化の有無 |
| `public/ai/v2/ai_v2.js` | クライアントサイド処理（会話一覧取得、新規会話作成、会話切り替え、質問送信 `fetch`、送信中UIロック、エラー表示）。 | **要確認**: V1の `public/` 配下の命名規則（`ai.js` 等） |
| `sql/ai/030_create_ai_v2_tables.sql` | V2専用の会話テーブル・往復テーブルの `CREATE TABLE` 文。 | **要確認**: 既存 `sql/ai/` 配下の連番状況と使用RDBMSの方言 |

---

### DES-V2-02: 画面設計（UI・状態遷移）
- **対応要件**: `REQ-V2-01`、`REQ-V2-02`、`REQ-V2-03`、`REQ-V2-04`、`REQ-V2-05`

#### 3.2.1 画面レイアウト構成（`GET /ai/v2/`）
1画面（SPA風の非同期更新UI）で構成し、ページ再読み込みなしに対話と会話切り替えを行えるようにする。

1. **ヘッダー領域**:
   - アプリタイトル（「AI質問アプリ V2」）、V1やTODOアプリへの戻りリンク（任意）、公開停止中バナー表示領域。
2. **左ペイン（会話一覧エリア）**:
   - 「＋ 新しい会話」ボタン。
   - 保存済み会話の一覧リスト（更新日時の新しい順に表示）。選択中の会話はハイライト表示する。
3. **右ペイン（対話メインエリア）**:
   - **メッセージ表示領域**: 選択中会話の履歴を古い順（時系列順）に表示する。初期表示および会話切り替え時は **直近20往復** までを描画する。
   - **エラー通知領域**: APIエラーやバリデーションエラー発生時にメッセージを表示する領域。
   - **質問入力フォーム**: テキストエリア（質問入力欄）と「送信」ボタン。

#### 3.2.2 画面状態遷移と操作挙動
- **初期表示 / ブラウザ再読み込み時 (`REQ-V2-04`)**:
  1. `GET /api/ai/v2/conversations` を呼び出し、会話一覧を取得・描画する。
  2. 会話が1件以上存在する場合は先頭（最新更新）の会話を自動選択し、`GET /api/ai/v2/conversations/:id/turns` で直近20往復を取得して描画する。
  3. 会話が0件の場合は空状態メッセージ（「新しい会話を開始してください」等）を表示する（または自動で新規会話を1件作成する）。
- **新規会話作成時 (`REQ-V2-02`, `REQ-V2-03`)**:
  1. 「＋ 新しい会話」押下で `POST /api/ai/v2/conversations` を実行する。
  2. 返却された新規会話IDを現在の選択状態（`currentConversationId`）にセットし、右ペインの履歴表示を完全にクリアする。
- **会話切り替え時 (`REQ-V2-02`, `REQ-V2-03`)**:
  1. 一覧から別会話をクリックした際、進行中の表示をクリアし、`GET /api/ai/v2/conversations/:id/turns` を取得して描画する。クライアント側の保持変数も新しい `conversationId` に即時上書きし、別会話のデータ混入を防ぐ。
- **送信中制御 (`REQ-V2-05`)**:
  1. 入力文字列の前後空白を除去（`trim()`）し、空文字の場合はAPIを呼ばずエラー表示して中断する。
  2. 送信開始と同時にテキストエリアと送信ボタンを `disabled` にし、ローディング表示（「AIが回答を生成中...」）を出す。応答（成功または失敗）後に解除する。

---

### DES-V2-03: データベース設計（テーブル・制約・並び順）
- **対応要件**: `REQ-V2-01`、`REQ-V2-03`、`REQ-V2-04`

会話単位の管理と、1往復（質問＋回答）単位の保存を明確に分離するため、V2専用の2テーブルを作成する。
※ データ型はRDBMS（MySQL / PostgreSQL / SQLite）に応じて調整する（**要確認**: `db.ts` の接続先RDBMS）。

#### 3.3.1 会話テーブル：`ai_v2_conversations`
話題ごとのスレッドを管理するテーブル。

| 列名 | 型（論理型） | NULL | キー / 制約 | 説明 |
| :--- | :--- | :--- | :--- | :--- |
| `id` | INTEGER (AUTO_INCREMENT / SERIAL) | NOT NULL | **PRIMARY KEY** | 会話ID（一意識別子） |
| `title` | VARCHAR(100) | NOT NULL | DEFAULT `'新しい会話'` | 会話タイトル（初回質問送信時に質問文の先頭文字等へ更新可） |
| `created_at` | TIMESTAMP / DATETIME | NOT NULL | DEFAULT CURRENT_TIMESTAMP | 作成日時 |
| `updated_at` | TIMESTAMP / DATETIME | NOT NULL | DEFAULT CURRENT_TIMESTAMP | 最終更新日時（新規作成時および往復追加時に更新） |

- **一覧取得時の並び順**: `ORDER BY updated_at DESC, id DESC`（最近やり取りした会話が上に来る順）

#### 3.3.2 往復テーブル：`ai_v2_turns`
1回の「ユーザーの質問（`user`）」と「AIの回答（`model`）」のペア（1往復）を1レコードとして管理するテーブル。

| 列名 | 型（論理型） | NULL | キー / 制約 | 説明 |
| :--- | :--- | :--- | :--- | :--- |
| `id` | INTEGER (AUTO_INCREMENT / SERIAL) | NOT NULL | **PRIMARY KEY** | 往復ID（作成順序を一意に保証） |
| `conversation_id` | INTEGER | NOT NULL | **FOREIGN KEY** (`ai_v2_conversations.id`) | 所属する会話ID（`ON DELETE CASCADE` 推奨） |
| `user_prompt` | TEXT | NOT NULL | - | ユーザーの質問文（`user` ロール相当） |
| `model_response` | TEXT | NOT NULL | - | Geminiの回答文（`model` ロール相当） |
| `created_at` | TIMESTAMP / DATETIME | NOT NULL | DEFAULT CURRENT_TIMESTAMP | 往復の記録日時 |

- **インデックス**: `idx_ai_v2_turns_conversation_id_id` (`conversation_id`, `id`)
- **取得件数と並び順のルール**:
  - 必ず `WHERE conversation_id = ?` を指定し、他会話のレコード混入を防ぐ。
  - **画面表示用（直近20往復）**:
    1. サブクエリまたは降順取得で最新20件を取得: `SELECT * FROM ai_v2_turns WHERE conversation_id = ? ORDER BY id DESC LIMIT 20`
    2. アプリケーション側（または外側クエリ）で `id ASC`（古い順）に並び替えて返却する。
  - **Gemini文脈組み立て用（直近5往復）**:
    1. 最新5件を取得: `SELECT user_prompt, model_response FROM ai_v2_turns WHERE conversation_id = ? ORDER BY id DESC LIMIT 5`
    2. アプリケーション側で `id ASC`（古い順）に反転させて履歴配列を構築する。

---

### DES-V2-04: API設計（エンドポイント・入出力仕様）
- **対応要件**: `REQ-V2-01`、`REQ-V2-02`、`REQ-V2-03`、`REQ-V2-04`、`REQ-V2-05`

#### 1. V2画面表示
- **Method / URL**: `GET /ai/v2/`
- **概要**: AI質問アプリV2のメイン画面（HTML）を返す。
- **応答**: `200 OK`（`views/ai/v2/index.ejs` をレンダリング）

#### 2. 会話一覧取得
- **Method / URL**: `GET /api/ai/v2/conversations`
- **概要**: 保存済みの全会話一覧を最終更新日時の降順で取得する。
- **応答 (`200 OK`)**:
  ```json
  {
    "conversations": [
      {
        "id": 2,
        "title": "TypeScriptの型定義について",
        "createdAt": "2026-12-01T13:30:00.000Z",
        "updatedAt": "2026-12-01T13:35:00.000Z"
      },
      {
        "id": 1,
        "title": "新しい会話",
        "createdAt": "2026-12-01T13:00:00.000Z",
        "updatedAt": "2026-12-01T13:00:00.000Z"
      }
    ]
  }
  ```

#### 3. 新規会話作成
- **Method / URL**: `POST /api/ai/v2/conversations`
- **入力（Request Body）**: なし（または任意の `{ "title": "..." }`、未指定時はデフォルトタイトル `'新しい会話'`）
- **応答 (`201 Created`)**:
  ```json
  {
    "conversation": {
      "id": 3,
      "title": "新しい会話",
      "createdAt": "2026-12-01T13:40:00.000Z",
      "updatedAt": "2026-12-01T13:40:00.000Z"
    }
  }
  ```

#### 4. 特定会話の履歴取得（直近20往復）
- **Method / URL**: `GET /api/ai/v2/conversations/:id/turns`
- **パスパラメータ**: `:id`（会話ID、正の整数）
- **処理**: 会話の存在確認後、`ai_v2_turns` から該当会話の直近20往復を取得し、古い順（`id ASC`）で返す。
- **応答 (`200 OK`)**:
  ```json
  {
    "conversation": {
      "id": 2,
      "title": "TypeScriptの型定義について"
    },
    "turns": [
      {
        "id": 10,
        "userPrompt": "interfaceとtypeの違いは何ですか？",
        "modelResponse": "主な違いは拡張方法とユニオン型の表現可否です...",
        "createdAt": "2026-12-01T13:31:00.000Z"
      }
    ]
  }
  ```
- **エラー応答**:
  - `400 Bad Request`: `:id` が不正な数値形式の場合
  - `404 Not Found`: 指定された `:id` の会話が存在しない場合

#### 5. 質問送信・1往復生成
- **Method / URL**: `POST /api/ai/v2/conversations/:id/turns`
- **パスパラメータ**: `:id`（会話ID、正の整数）
- **入力（Request Body）**:
  ```json
  {
    "prompt": "具体的なコード例を教えてください。"
  }
  ```
  - バリデーション: `prompt` が文字列であり、`trim()` 後の長さが 1文字以上、かつ最大文字数上限（例: 2,000文字以内 ※V1の上限に準拠、**要確認**）以内であること。
- **応答 (`201 Created`)**:
  ```json
  {
    "turn": {
      "id": 11,
      "conversationId": 2,
      "userPrompt": "具体的なコード例を教えてください。",
      "modelResponse": "以下がinterfaceとtypeの比較例です...",
      "createdAt": "2026-12-01T13:35:00.000Z"
    },
    "conversation": {
      "id": 2,
      "title": "TypeScriptの型定義について",
      "updatedAt": "2026-12-01T13:35:00.000Z"
    }
  }
  ```
- **エラー応答**:
  - `400 Bad Request`: `:id` 不正、または `prompt` の空文字・長さ超過
  - `404 Not Found`: 指定された `:id` の会話が存在しない場合
  - `502 Bad Gateway` / `500 Internal Server Error`: Gemini API呼び出し失敗、またはDB保存失敗
  - `503 Service Unavailable`: 公開停止設定が有効な場合

---

### DES-V2-05: 質問送信・文脈組み立て処理設計
- **対応要件**: `REQ-V2-01`（直近5往復の文脈継続）、`REQ-V2-03`（別会話への混入防止）、`REQ-V2-05`（入力検証）

`POST /api/ai/v2/conversations/:id/turns` のリクエスト受信時、サーバー側では必ず以下の **6ステップの順序** で処理を実行する。

```text
[1. 入力と会話の存在確認]
       │
       ▼
[2. 同じ会話の履歴取得（直近5往復）]
       │
       ▼
[3. Gemini送信データの組み立て（user / model / 今回のuser）]
       │
       ▼
[4. Gemini API 呼び出し]
       │
       ▼
[5. 1往復の保存（ai_v2_turns 登録 & 会話 updated_at 更新）]
       │
       ▼
[6. 201 Created 応答返却]
```

1. **ステップ1：入力と会話の存在確認**
   - パスパラメータ `:id` が正の整数であることを検証する（不正なら `400`）。
   - リクエストボディの `prompt` が空文字・空白のみでないこと、および長さ上限内であることを検証する（不正なら `400`）。
   - `ai_v2_conversations` テーブルから `id = :id` のレコードを検索し、存在しない場合は `404 Not Found` を返して処理を終了する。
2. **ステップ2：同じ会話の履歴取得**
   - `ai_v2_turns` テーブルから `WHERE conversation_id = :id` の条件で、最新 **5往復**（`ORDER BY id DESC LIMIT 5`）を取得する。
   - 取得結果を時系列順（`id ASC`、古い順）に並び替える。過去のやり取りが0件（初回質問）の場合は空配列となる。
3. **ステップ3：Gemini送信データの組み立て**
   - 取得した過去履歴（最大5往復）を古い順に走査し、各往復を以下の2要素に展開する：
     - 過去の質問 → `{ role: "user", parts: [{ text: turn.user_prompt }] }`
     - 過去の回答 → `{ role: "model", parts: [{ text: turn.model_response }] }`
   - 配列の末尾に、今回の新しい質問を追加する：
     - 今回の質問 → `{ role: "user", parts: [{ text: sanitizedPrompt }] }`
   - これにより、最大 `5往復 × 2 + 1 = 11メッセージ`（直近5往復＋今回の質問）の配列が構築される。
4. **ステップ4：Gemini API 呼び出し**
   - ステップ3で組み立てた履歴配列（`contents`）をGemini APIへ送信し、生成された応答テキスト（`modelResponse`）を取得する。
   - タイムアウトやAPIエラーが発生した場合は、ステップ5へ進まずエラーハンドリングへ移行する（未完了の質問だけがDBに残るのを防ぐ）。
5. **ステップ5：1往復の保存**
   - Geminiからの応答取得に成功した後、`ai_v2_turns` に `(conversation_id, user_prompt, model_response)` を1レコードとして `INSERT` する。
   - あわせて `ai_v2_conversations` の `updated_at` を現在時刻に更新する（もしタイトルがデフォルトの `'新しい会話'` のままであれば、`user_prompt` の先頭20文字程度へ自動更新する ※**要確認**）。
6. **ステップ6：201応答返却**
   - 保存されたターン情報と更新後の会話情報を含むJSONを、HTTPステータス `201 Created` で返却する。

---

### DES-V2-06: 失敗時および公開停止時の動作設計
- **対応要件**: `REQ-V2-06`（失敗時の適切な扱い）、`REQ-V2-07`（V1への非干渉）、`REQ-V2-08`（公開時の停止制御）

#### 3.6.1 失敗時の動作設計（`REQ-V2-06`）
| 失敗パターン | HTTPステータス | サーバー・DB側の挙動 | クライアント（画面）側の挙動 |
| :--- | :--- | :--- | :--- |
| **入力不正**（空送信・文字数超過・ID不正） | `400 Bad Request` | DB・Geminiともに呼び出さない。 | エラーメッセージを表示し、入力欄のテキストは消去せず保持する。 |
| **会話不存在**（削除済み・不正な会話ID） | `404 Not Found` | Geminiを呼び出さない。 | 「指定された会話が見つかりません」と表示し、会話一覧の再取得を促す。 |
| **Gemini API呼び出し失敗**（認証エラー・レート制限・タイムアウト・ネットワーク断） | `502 Bad Gateway`（または `500`） | ステップ5を実行しないため、DBに不完全なレコードを保存しない。サーバープロセスは落とさずエラーログのみ出力する。 | 「AIからの応答取得に失敗しました。時間をおいて再度お試しください」と表示し、送信ボタンのロックを解除する（入力文は保持）。 |
| **DB保存失敗**（接続断・制約違反） | `500 Internal Server Error` | トランザクション失敗時はロールバックし、エラーログを出力する。 | 「会話の保存に失敗しました」と表示し、操作ロックを解除する。 |

#### 3.6.2 公開停止時の動作設計（`REQ-V2-08`）
演習終了後や一般公開環境での意図しないAPI課金・利用を防止するため、以下の2段階で停止できるように設計する。

1. **アプリケーションレベルの停止スイッチ（環境変数による制御）**:
   - 環境変数 `AI_V2_ENABLED`（または `GEMINI_API_KEY` の未設定）を判定するミドルウェアを `aiV2Router.ts` の先頭に配置する。
   - `AI_V2_ENABLED=false`（または `GEMINI_API_KEY` が空）の場合：
     - APIリクエスト（`/api/ai/v2/*`）に対しては Gemini API を一切呼び出さず、`503 Service Unavailable`（`{ "error": "現在AI質問アプリV2は公開を停止しています。" }`）を即時返却する。
     - 画面アクセス（`GET /ai/v2/`）に対しては、停止中である旨のメッセージを表示（または送信フォームを無効化）する。
     - この停止制御は `aiV2Router.ts` 内に閉じるため、TODOアプリ（`/todo`）の動作には影響しない。
2. **プロセスレベルの停止（サーバー停止）**:
   - サーバープロセス自体を停止（Node.jsプロセスの終了）することで、全エンドポイントの外部公開を完全に遮断する。

---

## 4. 要確認事項一覧（実装着手前の確認ポイント）

V1のソースコードおよびプロジェクト設定ファイルが本環境から直接参照できないため、実装計画（`03_implementation_plan.md`）作成前に以下の点を確認する。

1. **V1のファイル構成・ディレクトリパス**:
   - `src/apps/ai/` 直下のファイル名（`aiRouter.ts`, `aiController.ts`, `aiModel.ts` 等）および `views/ai/`・`public/ai/` の実際の配置と命名規則。
2. **使用しているRDBMSとSQL方言**:
   - `db.ts` および `sql/todo/020_create_todo_tasks.sql` で使用されているDB種別（MySQL / PostgreSQL / SQLite）と、主キー自動採番・日時型の記述方法。
3. **入力文字数上限・モデル名・SDKの統一**:
   - V1で設定しているプロンプトの最大文字数制限、使用中のGeminiモデル名（例: `gemini-2.5-flash` 等）、および `@google/genai` または `@google/generative-ai` のSDKバージョン。
4. **会話タイトルの更新仕様**:
   - 新規会話作成時は `'新しい会話'` とし、1往復目の質問送信時に `user_prompt` の先頭（例: 20文字）へ自動更新する仕様でよいか。