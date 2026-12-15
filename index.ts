import express, { Request, Response } from 'express';
import { createServer } from 'http';
import path from 'path';
import { pool } from './db';
import { aiV2Router } from './src/apps/ai/v2/aiV2Router';
import { chatApiRouter, chatPageRouter } from './src/apps/chat/chatRouter';
import { initChatSocket } from './src/apps/chat/chatService';
import { chatV2Router } from './src/apps/chat_v2/routes/chatV2Router';
import { initChatV2Socket } from './src/apps/chat_v2/sockets/chatV2Socket';

const app = express(); // Expressアプリケーションを作成
const port: number = Number(process.env.PORT) || 3000; // ローカルで使用するポート番号


// ------------------------------
// Expressの基本設定
// ------------------------------
app.use(express.urlencoded({ extended: true })); // フォームから送信されたデータを受け取れるようにする
app.use(express.json({ limit: '16kb' }));
app.use(express.static(path.join(process.cwd(), 'public'))); // CSSや画像などの静的ファイルを公開する
app.use('/api/ai/v2', aiV2Router);
app.use('/api/chat', chatApiRouter);
app.set('view engine', 'ejs'); // テンプレートエンジンにEJSを設定
app.set('views', path.join(process.cwd(), 'views')); // EJSファイルを保存するフォルダーを指定


// ------------------------------
// ルーティング
// ------------------------------


// 「/」にアクセスされたときの処理
app.get('/', (req: Request, res: Response): void => {
  res.send('20261215 Hello World! test');
});

app.get('/api/db-check', async (_req, res) => {
  try {
    const result = await pool.query('SELECT 1 AS connection_test');
    res.json({
      status: 'ok',
      database: result.rows[0].connection_test === 1 ? 'connected' : 'error',
    });
  } catch (error) {
    console.error('DB接続確認に失敗しました', error);
    res.status(503).json({ status: 'error', database: 'unavailable' });
  }
});

app.get('/ai/v2', (_req: Request, res: Response): void => {
  res.render('ai/v2/index');
});
app.get('/ai/v2/', (_req: Request, res: Response): void => {
  res.render('ai/v2/index');
});

// チャットV2画面・APIルーティング（/chat より前に登録）
app.use('/chat/v2', chatV2Router);

// チャット画面ルーティング
app.use('/chat', chatPageRouter);

// ------------------------------
// サーバー起動（HTTP + Socket.IO）
// ------------------------------
const httpServer = createServer(app);
const io = initChatSocket(httpServer);
initChatV2Socket(io);

httpServer.listen(port, (): void => {
  console.log(`Server started: http://localhost:${port}`);
});