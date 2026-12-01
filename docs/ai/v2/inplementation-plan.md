# AI質問アプリV2 実装手順書

## 1. 文書情報
- **対象システム**: AI質問アプリ V2
- **保存先パス**: `docs/ai/v2/implementation-plan.md`
- **参照ドキュメント**:
  - 要件定義書: `docs/ai/v2/requirements.md`（`REQ-V2-01` 〜 `REQ-V2-08`）
  - 設計書: `docs/ai/v2/design.md`（`DES-V2-01` 〜 `DES-V2-06`）
- **進め方のルール**:
  - 本手順書は `TASK-V2-01` から順番に実行すること。
  - 各タスクの「次へ進む条件」をすべて満たしてから次のタスクへ進むこと。
  - 本環境から直接参照できないコマンド・ファイル・RDBMS仕様については「**要確認**」と記載しているため、作業前に各自のリポジトリ内で該当ファイルを開いて確認すること。

---

## 2. 全体作業フロー（5フェーズ）

1. **フェーズ1: V1の疎通確認とブランチ作成**（`TASK-V2-01` 〜 `TASK-V2-02`）
2. **フェーズ2: V2テーブル・会話作成・一覧・履歴API**（`TASK-V2-03` 〜 `TASK-V2-05`）
3. **フェーズ3: 文脈付き送信と保存**（`TASK-V2-06` 〜 `TASK-V2-07`）
4. **フェーズ4: 画面（HTML / クライアントJS）**（`TASK-V2-08` 〜 `TASK-V2-09`）
5. **フェーズ5: テストと提出**（`TASK-V2-10` 〜 `TASK-V2-12`）

---

## 3. 実装タスク詳細

### フェーズ1：V1の疎通確認とブランチ作成

#### TASK-V2-01: 既存環境の確認とV1・TODOの疎通確認
- **対応REQ / DES**: `REQ-V2-07` / `DES-V2-01`
- **変更ファイルまたは確認先**:
  - 確認先: `package.json`、`index.ts`、`db.ts`、`src/apps/ai/` 配下、`sql/README.md`、`sql/todo/020_create_todo_tasks.sql`
  - 変更ファイル: なし
- **具体的な操作**:
  1. `package.json` を開き、開発サーバーの起動コマンド（**要確認**: `npm run dev` や `npm start` 等）と使用パッケージ（Express、Gemini SDK、DBドライバ）を確認する。
  2. `db.ts` と `sql/todo/020_create_todo_tasks.sql` を開き、使用中のRDBMS（**要確認**: MySQL / PostgreSQL / SQLite のいずれか）とSQLの書き方を確認する。
  3. `src/apps/ai/` 配下および `index.ts` を開き、V1のURLパス、使用中のGeminiモデル名、APIキーの環境変数名、最大文字数制限を確認する。
  4. サーバーを起動し、ブラウザでTOP画面（`/`）、TODO画面（`/todo` 等、**要確認**）、V1画面（`/ai` 等、**要確認**）にアクセスして正常に動作することを確認する。
- **期待する結果**:
  - 既存アプリがエラーなく起動し、TODOの操作およびV1の単発質問が正常に完了する。
  - V2のSQL作成やGemini呼び出しに必要な前提情報（RDBMS種別・モデル名・環境変数名）が把握できている。
- **次へ進む条件**:
  - [ ] サーバー起動コマンドとRDBMS種別を確認した。
  - [ ] TOP・TODO・V1がすべて正常に動作することを確認した。

#### TASK-V2-02: V2開発用Gitブランチの作成
- **対応REQ / DES**: `REQ-V2-07` / `DES-V2-01`
- **変更ファイルまたは確認先**:
  - 確認先: Gitリポジトリ状態（`git status`, `git branch`）
  - 変更ファイル: なし（ブランチ切り替えのみ）
- **具体的な操作**:
  1. ターミナルで `git status` を実行し、未コミットの不要な変更がないことを確認する。
  2. 最新のメインブランチからV2用の作業ブランチを作成する（例: `git checkout -b feature/ai-v2` ※ブランチ命名規則がある場合は**要確認**）。
- **期待する結果**:
  - 新しい作業ブランチに切り替わり、`git branch` で現在のブランチがV2用になっていることが確認できる。
- **次へ進む条件**:
  - [ ] 作業ブランチが作成され、そのブランチ上にいることを `git branch` で確認した。

---

### フェーズ2：V2テーブル・会話作成・一覧・履歴API

#### TASK-V2-03: V2専用テーブルのSQL作成と適用
- **対応REQ / DES**: `REQ-V2-03`, `REQ-V2-04`, `REQ-V2-07` / `DES-V2-03`
- **変更ファイルまたは確認先**:
  - 確認先: `sql/README.md`、`sql/todo/020_create_todo_tasks.sql`、`docs/ai/v2/design.md`（DES-V2-03）
  - 新規作成: `sql/ai/030_create_ai_v2_tables.sql`（※`sql/ai/` 配下の既存番号は**要確認**）
- **具体的な操作**:
  1. `sql/README.md` に記載されたSQL実行手順を確認する。
  2. `sql/ai/030_create_ai_v2_tables.sql` を新規作成し、`DES-V2-03` に従って以下2テーブルの `CREATE TABLE` 文を記述する（データ型は `TASK-V2-01` で確認したRDBMSに合わせる）。
     - `ai_v2_conversations`（`id`, `title`, `created_at`, `updated_at`）
     - `ai_v2_turns`（`id`, `conversation_id`, `user_prompt`, `model_response`, `created_at`、外部キー `conversation_id -> ai_v2_conversations(id)`、インデックス `(conversation_id, id)`）
  3. データベースに対して作成したSQLを実行し、テーブルを作成する（コマンドは `sql/README.md` を参照、**要確認**）。
- **期待する結果**:
  - `ai_v2_conversations` と `ai_v2_turns` の2テーブルがエラーなく作成され、既存の `todo` テーブル等に影響がない。
- **次へ進む条件**:
  - [ ] SQLファイルが保存され、DB上に2テーブルが存在することを確認した。

#### TASK-V2-04: 会話操作のModel実装（作成・一覧・存在確認・履歴取得）
- **対応REQ / DES**: `REQ-V2-02`, `REQ-V2-03`, `REQ-V2-04` / `DES-V2-01`, `DES-V2-03`
- **変更ファイルまたは確認先**:
  - 確認先: `db.ts`、`src/apps/todo/todoModel.ts`、`src/apps/ai/` 配下のModel
  - 新規作成: `src/apps/ai/v2/aiV2Model.ts`
- **具体的な操作**:
  1. `db.ts` のエクスポート形式と `todoModel.ts` のクエリ記述方法を確認する。
  2. `src/apps/ai/v2/aiV2Model.ts` を作成し、以下の関数を実装する。
     - `createConversation(title)`: `ai_v2_conversations` に1件追加し、作成した会話レコードを返す。
     - `listConversations()`: `ai_v2_conversations` を `ORDER BY updated_at DESC, id DESC` で全件取得する。
     - `findConversationById(id)`: 指定 `id` の会話を1件取得する（存在しない場合は `null` / `undefined`）。
     - `getRecentTurnsForDisplay(conversationId, limit = 20)`: `WHERE conversation_id = ?` で最新20件（`ORDER BY id DESC LIMIT 20`）を取得し、配列を反転させて古い順（`id ASC`）で返す。
- **期待する結果**:
  - TypeScriptのコンパイルエラーがなく、会話のCRUDおよび並び順（一覧は新しい順、履歴は古い順）のロジックが実装されている。
- **次へ進む条件**:
  - [ ] TypeScriptのビルド／型チェック（`npx tsc --noEmit` 等、**要確認**）でエラーが出ない。

#### TASK-V2-05: 会話作成・一覧・履歴取得APIと公開停止ミドルウェアの実装
- **対応REQ / DES**: `REQ-V2-02`, `REQ-V2-03`, `REQ-V2-04`, `REQ-V2-08` / `DES-V2-01`, `DES-V2-04`, `DES-V2-06`
- **変更ファイルまたは確認先**:
  - 確認先: `index.ts`、`src/apps/todo/todoRouter.ts`、`src/apps/todo/todoController.ts`
  - 新規作成: `src/apps/ai/v2/aiV2Controller.ts`、`src/apps/ai/v2/aiV2Router.ts`
  - 変更ファイル: `index.ts`
- **具体的な操作**:
  1. `aiV2Controller.ts` に以下のハンドラを実装する。
     - `getConversations`: 会話一覧を取得し `200 OK` でJSON返却。
     - `postConversation`: 新規会話を作成し `201 Created` でJSON返却。
     - `getConversationTurns`: `:id` の数値検証（不正なら `400`）、会話の存在確認（なければ `404`）を行い、直近20往復を `200 OK` でJSON返却。
  2. `aiV2Router.ts` を作成し、公開停止チェックミドルウェア（`process.env.AI_V2_ENABLED === 'false'` または `!process.env.GEMINI_API_KEY` の場合にAPIへ `503 Service Unavailable` を返す）を先頭に設定した上で、以下のルートを定義する。
     - `GET /conversations`
     - `POST /conversations`
     - `GET /conversations/:id/turns`
  3. `index.ts` に `/api/ai/v2` として `aiV2Router` をマウントする（既存の `/todo` や `/ai` の記述は変更しない）。
  4. `curl` またはブラウザ・RESTクライアントで以下を確認する：
     - `POST /api/ai/v2/conversations` で `201` が返ること。
     - `GET /api/ai/v2/conversations` で作成した会話一覧が返ること。
     - `GET /api/ai/v2/conversations/1/turns` で `200`（空配列 `turns: []`）が返り、存在しないID（例: `9999`）で `404`、不正ID（例: `abc`）で `400` が返ること。
- **期待する結果**:
  - 会話の作成・一覧取得・履歴取得の各APIが設計書 `DES-V2-04` 通りのステータスコードとJSON形式で応答する。
- **次へ進む条件**:
  - [ ] `POST` / `GET` の各APIが想定通りのJSONとHTTPステータス（`201`, `200`, `400`, `404`）を返すことを実測で確認した。

---

### フェーズ3：文脈付き送信と保存

#### TASK-V2-06: 文脈取得（直近5往復）と1往復保存のModel・Service実装
- **対応REQ / DES**: `REQ-V2-01`, `REQ-V2-03`, `REQ-V2-06` / `DES-V2-03`, `DES-V2-05`
- **変更ファイルまたは確認先**:
  - 確認先: `src/apps/ai/` 配下のGemini呼び出しコード、`docs/ai/v2/design.md`（DES-V2-05）
  - 変更ファイル: `src/apps/ai/v2/aiV2Model.ts`
  - 新規作成: `src/apps/ai/v2/aiV2Service.ts`
- **具体的な操作**:
  1. `aiV2Model.ts` に以下の関数を追加する。
     - `getRecentTurnsForContext(conversationId, limit = 5)`: `WHERE conversation_id = ?` で最新5件（`ORDER BY id DESC LIMIT 5`）を取得し、古い順（`id ASC`）に反転して返す。
     - `saveTurnAndTouchConversation(conversationId, userPrompt, modelResponse, newTitleIfDefault)`: `ai_v2_turns` に1往復を `INSERT` し、`ai_v2_conversations` の `updated_at`（および初回質問時は `title`）を更新する。
  2. `aiV2Service.ts` を作成し、V1のGemini SDK呼び出し方法を参考に、文脈付き質問関数を実装する。
     - 過去履歴（最大5往復）を古い順に `{ role: 'user', parts: [{ text: userPrompt }] }`、`{ role: 'model', parts: [{ text: modelResponse }] }` へ変換する。
     - 配列の最後に今回の質問 `{ role: 'user', parts: [{ text: currentPrompt }] }` を追加してGemini APIへ送信し、応答テキストを返す。
- **期待する結果**:
  - 同一会話の過去履歴のみが `user` / `model` 交互の配列として組み立てられ、Gemini APIから文脈を踏まえた応答テキストを取得できる。
- **次へ進む条件**:
  - [ ] TypeScriptのビルド／型チェックエラーがなく、履歴組み立てロジックが `DES-V2-05` の仕様（直近5往復＋今回の質問）と一致している。

#### TASK-V2-07: 質問送信・1往復生成API（`POST /api/ai/v2/conversations/:id/turns`）の実装
- **対応REQ / DES**: `REQ-V2-01`, `REQ-V2-03`, `REQ-V2-05`, `REQ-V2-06` / `DES-V2-04`, `DES-V2-05`, `DES-V2-06`
- **変更ファイルまたは確認先**:
  - 変更ファイル: `src/apps/ai/v2/aiV2Controller.ts`、`src/apps/ai/v2/aiV2Router.ts`
- **具体的な操作**:
  1. `aiV2Controller.ts` に `postConversationTurn` を実装する。処理順序は必ず `DES-V2-05` の6ステップに従うこと。
     - ステップ1: `:id` の数値検証（不正なら `400`）、`prompt` の空文字・文字数上限検証（不正なら `400`）、会話の存在確認（なければ `404`）。
     - ステップ2: `getRecentTurnsForContext(id, 5)` で同じ会話の直近5往復を取得。
     - ステップ3 & 4: `aiV2Service` で履歴＋今回の質問を組み立ててGemini APIを呼び出す（失敗時はDB保存せず `502` または `500` を返す）。
     - ステップ5: `saveTurnAndTouchConversation` で1往復を保存し、会話の `updated_at` を更新する（失敗時は `500` を返す）。
     - ステップ6: 保存した `turn` と更新後の `conversation` を `201 Created` で返却する。
  2. `aiV2Router.ts` に `POST /conversations/:id/turns` を登録する。
  3. `curl` 等で同じ会話IDに対して2回連続で質問を送信し、2回目の回答が1回目の内容を踏まえていること、および `201` が返ることを確認する。
- **期待する結果**:
  - 1回目の質問と2回目の追加質問で文脈が引き継がれ、DBの `ai_v2_turns` に2レコードが保存される。
  - APIエラーや不正入力時にサーバーが落ちず、適切なエラーJSONが返る。
- **次へ進む条件**:
  - [ ] API単体テストで文脈継続・DB保存・`201` 応答・エラー応答を確認した。

---

### フェーズ4：画面（HTML / クライアントJS）

#### TASK-V2-08: V2画面テンプレート（`views/ai/v2/index.ejs`）と画面ルートの実装
- **対応REQ / DES**: `REQ-V2-02`, `REQ-V2-04`, `REQ-V2-07`, `REQ-V2-08` / `DES-V2-01`, `DES-V2-02`, `DES-V2-04`
- **変更ファイルまたは確認先**:
  - 確認先: `views/todo/index.ejs`、V1の `views/` 配下ファイル、`index.ts`（`views` ディレクトリ設定）
  - 新規作成: `views/ai/v2/index.ejs`
  - 変更ファイル: `src/apps/ai/v2/aiV2Controller.ts`、`src/apps/ai/v2/aiV2Router.ts`、`index.ts`
- **具体的な操作**:
  1. `views/ai/v2/index.ejs` を作成し、`DES-V2-02` に基づく以下のUI要素を配置する。
     - ヘッダー（タイトル、停止中バナー表示領域）
     - 左ペイン：「＋ 新しい会話」ボタン、会話一覧リスト領域
     - 右ペイン：チャット履歴表示領域、エラーメッセージ表示領域、質問入力テキストエリア、送信ボタン
     - クライアントJS（`/ai/v2/ai_v2.js` ※静的配信パスは `index.ts` の `express.static` 設定を確認、**要確認**）の読み込みタグ
  2. `aiV2Controller.ts` に `getIndexPage`（`res.render('ai/v2/index', ...)`）を追加し、`GET /ai/v2/` で画面が表示されるようにルーティングを接続する。
  3. ブラウザで `http://localhost:<ポート>/ai/v2/`（ポート番号は**要確認**）を開き、画面が表示されることを確認する。
- **期待する結果**:
  - ブラウザにV2の2ペイン画面（会話一覧とチャットエリア）が崩れなく表示され、コンソールに404エラー（JS読み込み失敗等）が出ていない。
- **次へ進む条件**:
  - [ ] `GET /ai/v2/` で画面が表示され、静的JSファイルが正常に読み込まれることを確認した。

#### TASK-V2-09: クライアントJS（`public/ai/v2/ai_v2.js`）の実装
- **対応REQ / DES**: `REQ-V2-01`, `REQ-V2-02`, `REQ-V2-03`, `REQ-V2-04`, `REQ-V2-05`, `REQ-V2-06` / `DES-V2-02`
- **変更ファイルまたは確認先**:
  - 確認先: `public/todo/todo.js`、V1の `public/` 配下ファイル
  - 新規作成: `public/ai/v2/ai_v2.js`
- **具体的な操作**:
  1. `public/ai/v2/ai_v2.js` に以下のクライアント処理を実装する（XSS対策としてユーザー入力やAI応答は `textContent` 等で安全にDOM描画すること）。
     - **初期表示・再読み込み時**: `GET /api/ai/v2/conversations` を取得して左ペインに一覧描画。会話があれば先頭を選択して `GET /api/ai/v2/conversations/:id/turns` で直近20往復を描画する。
     - **新規会話作成**: 「＋ 新しい会話」押下で `POST /api/ai/v2/conversations` を呼び出し、一覧を再描画して新しい会話を選択状態にし、右ペインの履歴をクリアする。
     - **会話切り替え**: 一覧の会話クリック時に右ペインをクリアし、選択した会話の `GET /api/ai/v2/conversations/:id/turns` を取得して描画する。
     - **質問送信と二重送信防止**: 送信前に `trim()` で空入力チェックを行い、送信中は入力欄・送信ボタンを無効化してローディング表示を行う。`POST /api/ai/v2/conversations/:id/turns` の成功時は履歴に1往復を追加し、失敗時はエラーメッセージを表示して入力欄のテキストを保持したままロックを解除する。
- **期待する結果**:
  - ページ全体の再読み込みなしで、新規会話作成・会話切り替え・連続質問・再読み込み後の履歴復元が一通り動作する。
- **次へ進む条件**:
  - [ ] ブラウザ上での基本操作（作成・送信・追加質問・切り替え・リロード）がすべて動作することを確認した。

---

### フェーズ5：テストと提出

#### TASK-V2-10: 総合動作確認テストの実施と結果記録
- **対応REQ / DES**: `REQ-V2-01` 〜 `REQ-V2-08` / `DES-V2-01` 〜 `DES-V2-06`
- **変更ファイルまたは確認先**:
  - 新規作成（提出用テスト結果記録）: `docs/ai/v2/04_test_results.md`（または本手順書末尾の記録欄）
- **具体的な操作**:
  1. 後述「4. テスト項目一覧（学生記録用）」の `TEST-V2-01` 〜 `TEST-V2-10` を上から順にすべて実行する。
  2. 各テスト項目の「実測結果」と「判定（OK / NG）」を記録する。NGが出た場合は原因を修正し、再度全項目を確認する。
- **期待する結果**:
  - すべてのテスト項目が `OK` となり、要件定義書の受入条件をすべて満たしている。
- **次へ進む条件**:
  - [ ] 全テスト項目（10項目）が `OK` であることを確認した。

#### TASK-V2-11: 公開停止手順の確認とセキュリティチェック
- **対応REQ / DES**: `REQ-V2-08` / `DES-V2-06`
- **変更ファイルまたは確認先**:
  - 確認先: `.gitignore`、`.env`、`git diff`、`git status`
- **具体的な操作**:
  1. `git status` および `git diff` を実行し、APIキーの実値や `.env` ファイルがステージング・コミット対象に含まれていないことを確認する。
  2. ブラウザの開発者ツール（Network / Sources）を開き、フロントエンドにAPIキーが露出していないことを確認する。
  3. 公開停止時の動作（`AI_V2_ENABLED=false` 設定時、またはサーバー停止時）にV2のAI実行APIが停止することを再確認し、確認後は開発環境の設定を元に戻す。
- **期待する結果**:
  - 機密情報の漏洩リスクがなく、停止手順が確実に機能する。
- **次へ進む条件**:
  - [ ] `.env` やAPIキーがGit管理対象外であることを確認した。

#### TASK-V2-12: ドキュメント整理と提出（コミット・プッシュ）
- **対応REQ / DES**: `REQ-V2-07`, `REQ-V2-08` / `DES-V2-01`
- **変更ファイルまたは確認先**:
  - 確認先: `docs/ai/v2/` 配下のドキュメント、実装ファイル一式
- **具体的な操作**:
  1. テスト結果記録を `docs/ai/v2/04_test_results.md`（または授業指定の提出ファイル）へ反映する。
  2. 作業ブランチ上で必要なファイルをコミットし、授業指定の方法（GitHubへのプッシュ・プルリクエスト作成等、**要確認**）で提出する。
- **期待する結果**:
  - 必要なソースコード・SQL・ドキュメント一式が過不足なく提出されている。
- **次へ進む条件**:
  - [ ] リモートリポジトリまたは指定提出先に変更が反映されたことを確認した。

---

## 4. テスト項目一覧（学生記録用）

学生は実装完了後、以下のテストを順に実行し、**「実測結果」** と **「判定（OK / NG）」** を記入すること。

| テストID | テスト観点 | 操作手順 | 期待される結果 | 実測結果（実行後に記入） | 判定 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TEST-V2-01** | **同じ会話での追加質問（文脈継続）**<br>(`REQ-V2-01`) | 1. 新しい会話を作成し「私の好きな動物はペンギンです」と送信する。<br>2. 同じ会話で「私の好きな動物は何ですか？」と追加質問する。 | 2回目の回答に「ペンギン」が含まれ、前のやり取りを踏まえた応答になる。 | （ここに実測結果を記入） | [ ] OK<br>[ ] NG |
| **TEST-V2-02** | **文脈送信上限の確認（5往復）**<br>(`REQ-V2-01`) | 1. 同じ会話で1往復目に「合言葉は『さくら』です」と送信する。<br>2. 続けて無関係な質問を5往復分（計6往復目まで）送信する。<br>3. 7往復目に「最初の合言葉は何ですか？」と質問する。 | 直近5往復のみがGeminiに渡るため、1往復目の「さくら」は文脈に含まれず、答えられない（またはログ/ payload で直近5往復のみ送信されている）。 | （ここに実測結果を記入） | [ ] OK<br>[ ] NG |
| **TEST-V2-03** | **別会話への文脈混入防止**<br>(`REQ-V2-02`, `REQ-V2-03`) | 1. 会話Aで「プロジェクト名は『アポロ』です」と送信する。<br>2. 「＋ 新しい会話」で会話Bを作成し、「プロジェクト名は何ですか？」と送信する。<br>3. 一覧から会話Aと会話Bを切り替える。 | 会話Bでは「アポロ」と回答せず、画面表示上も会話Aと会話Bの履歴が混ざらない。 | （ここに実測結果を記入） | [ ] OK<br>[ ] NG |
| **TEST-V2-04** | **再読み込み後の再開と表示件数（20往復）**<br>(`REQ-V2-04`) | 1. 会話Aでやり取りを行った状態でブラウザを再読み込み（F5）する。<br>2. 一覧から会話Aを選択し、続きの質問を送信する。（※20往復超のデータがある場合は表示上限も確認） | リロード後も会話一覧が残り、選択すると直近20往復までが古い順に表示され、続きの質問も文脈を引き継いで応答する。 | （ここに実測結果を記入） | [ ] OK<br>[ ] NG |
| **TEST-V2-05** | **空入力・二重送信の防止**<br>(`REQ-V2-05`) | 1. 入力欄が空またはスペースのみで送信ボタンを押す。<br>2. 通常の質問を送信し、応答が返る前に送信ボタンを連打する。 | 空入力時は送信されずエラー表示になる。送信中はボタンが無効化され、重複リクエストが発生しない。 | （ここに実測結果を記入） | [ ] OK<br>[ ] NG |
| **TEST-V2-06** | **不正または存在しないIDの指定**<br>(`DES-V2-04`, `DES-V2-05`) | 1. `GET /api/ai/v2/conversations/abc/turns` にアクセスする。<br>2. `POST /api/ai/v2/conversations/99999/turns` に質問を送信する。 | 不正IDは `400 Bad Request`、存在しないIDは `404 Not Found` のJSONエラーが返り、サーバーが落ちない。 | （ここに実測結果を記入） | [ ] OK<br>[ ] NG |
| **TEST-V2-07** | **AI API失敗時の動作**<br>(`REQ-V2-06`) | 1. 一時的に無効な `GEMINI_API_KEY` を設定してサーバーを再起動する。<br>2. 画面から質問を送信する。 | サーバーがクラッシュせず画面にエラー通知が表示される。DBの `ai_v2_turns` に応答なしの不完全レコードが保存されない。 | （ここに実測結果を記入） | [ ] OK<br>[ ] NG |
| **TEST-V2-08** | **DB保存失敗時の動作**<br>(`REQ-V2-06`) | 1. 一時的にDB接続情報を誤った値にする（またはDBを停止する）等して質問を送信する。 | サーバープロセスが異常終了せず、`500` エラー応答と画面上のエラーメッセージ表示が行われる。 | （ここに実測結果を記入） | [ ] OK<br>[ ] NG |
| **TEST-V2-09** | **既存機能（V1・TOP・TODO）への影響確認**<br>(`REQ-V2-07`) | 1. TOP画面（`/`）を開く。<br>2. TODOアプリでタスクの追加・完了・削除を行う。<br>3. AI質問アプリV1（`/ai` 等）で質問を送信する。 | TOP・TODO・V1のすべてがV2実装前と変わらず正常に動作する。 | （ここに実測結果を記入） | [ ] OK<br>[ ] NG |
| **TEST-V2-10** | **V2 API停止時の動作**<br>(`REQ-V2-08`) | 1. 環境変数 `AI_V2_ENABLED=false` を設定（またはAPIキーを未設定に）してサーバーを再起動する。<br>2. V2画面から質問送信（`POST /api/ai/v2/conversations/:id/turns`）を行う。 | Gemini APIが呼び出されず、`503 Service Unavailable`（停止中メッセージ）が返却される。TODOアプリは引き続き動作する。 | （ここに実測結果を記入） | [ ] OK<br>[ ] NG |