import { Request, Response } from 'express';
import {
  createConversation,
  createTurn,
  findConversationById,
  getRecentTurnsAsc,
  listConversations,
} from './aiV2Model';

interface GeminiContent {
  role: 'user' | 'model';
  parts: Array<{ text: string }>;
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
      }>;
    };
  }>;
}

function isDisabledInProduction(): boolean {
  return process.env.DISABLE_AI_V2 === 'true' || process.env.VERCEL === '1';
}

function parsePositiveIntId(rawId: string): number | null {
  if (!/^\d+$/.test(rawId)) return null;
  const num = Number(rawId);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  return num;
}

function countCodePoints(str: string): number {
  return Array.from(str).length;
}

function buildContents(
  recentTurnsAsc: Array<{ prompt: string; response_text: string }>,
  currentPrompt: string
): GeminiContent[] {
  const contents: GeminiContent[] = [];

  for (const turn of recentTurnsAsc) {
    contents.push({
      role: 'user',
      parts: [{ text: turn.prompt }],
    });
    contents.push({
      role: 'model',
      parts: [{ text: turn.response_text }],
    });
  }

  contents.push({
    role: 'user',
    parts: [{ text: currentPrompt }],
  });

  return contents;
}

async function callGemini(contents: GeminiContent[]): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY が設定されていません。');
  }

  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ contents }),
  });

  if (!res.ok) {
    const errorText = await res.text().catch(() => '');
    throw new Error(`Gemini API エラー (HTTP ${res.status}): ${errorText}`);
  }

  const data = (await res.json()) as GeminiGenerateContentResponse;
  const replyText = data?.candidates?.[0]?.content?.parts?.[0]?.text;

  if (typeof replyText !== 'string' || replyText.trim().length === 0) {
    throw new Error('Gemini API から空の回答が返されました。');
  }

  return replyText;
}

export async function handleListConversations(_req: Request, res: Response): Promise<void> {
  if (isDisabledInProduction()) {
    res.status(503).json({ error: 'AI V2 API is currently disabled.' });
    return;
  }

  try {
    const items = await listConversations();
    res.status(200).json({ items });
  } catch (err) {
    console.error('会話一覧の取得に失敗しました:', err);
    res.status(500).json({ error: '会話一覧の取得に失敗しました。' });
  }
}

export async function handleCreateConversation(req: Request, res: Response): Promise<void> {
  if (isDisabledInProduction()) {
    res.status(503).json({ error: 'AI V2 API is currently disabled.' });
    return;
  }

  const rawTitle = req.body?.title;
  if (typeof rawTitle !== 'string') {
    res.status(400).json({ error: '会話名（title）を文字列で指定してください。' });
    return;
  }

  const trimmed = rawTitle.trim();
  const len = countCodePoints(trimmed);
  if (len < 1 || len > 50) {
    res.status(400).json({ error: '会話名は前後空白を除いて1〜50文字以内で入力してください。' });
    return;
  }

  try {
    const item = await createConversation(trimmed);
    res.status(201).json({ item });
  } catch (err) {
    console.error('会話の作成に失敗しました:', err);
    res.status(500).json({ error: '会話の作成に失敗しました。' });
  }
}

export async function handleListTurns(req: Request, res: Response): Promise<void> {
  if (isDisabledInProduction()) {
    res.status(503).json({ error: 'AI V2 API is currently disabled.' });
    return;
  }

  const rawId = req.params.id;
  if (typeof rawId !== 'string') {
    res.status(400).json({ error: '不正な会話IDです。' });
    return;
  }

  const conversationId = parsePositiveIntId(rawId);
  if (!conversationId) {
    res.status(400).json({ error: '不正な会話IDです。' });
    return;
  }

  try {
    const conversation = await findConversationById(conversationId);
    if (!conversation) {
      res.status(404).json({ error: '指定された会話が見つかりません。' });
      return;
    }

    const items = await getRecentTurnsAsc(conversationId, 20);
    res.status(200).json({ items });
  } catch (err) {
    console.error('会話履歴の取得に失敗しました:', err);
    res.status(500).json({ error: '会話履歴の取得に失敗しました。' });
  }
}

export async function handleCreateTurn(req: Request, res: Response): Promise<void> {
  if (isDisabledInProduction()) {
    res.status(503).json({ error: 'AI V2 API is currently disabled.' });
    return;
  }

  const rawId = req.params.id;
  if (typeof rawId !== 'string') {
    res.status(400).json({ error: '不正な会話IDです。' });
    return;
  }

  const conversationId = parsePositiveIntId(rawId);
  if (!conversationId) {
    res.status(400).json({ error: '不正な会話IDです。' });
    return;
  }

  const rawPrompt = req.body?.prompt;
  if (typeof rawPrompt !== 'string') {
    res.status(400).json({ error: '質問（prompt）を文字列で指定してください。' });
    return;
  }

  const trimmedPrompt = rawPrompt.trim();
  const promptLen = countCodePoints(trimmedPrompt);
  if (promptLen < 1 || promptLen > 2000) {
    res.status(400).json({ error: '質問は1〜2000文字以内で入力してください。' });
    return;
  }

  try {
    const conversation = await findConversationById(conversationId);
    if (!conversation) {
      res.status(404).json({ error: '指定された会話が見つかりません。' });
      return;
    }

    const recentTurnsAsc = await getRecentTurnsAsc(conversationId, 5);
    const contents = buildContents(recentTurnsAsc, trimmedPrompt);
    const replyText = await callGemini(contents);
    const item = await createTurn(conversationId, trimmedPrompt, replyText);

    res.status(201).json({ item });
  } catch (err) {
    console.error('質問の送信または保存に失敗しました:', err);
    res.status(502).json({ error: '回答の取得または保存に失敗しました。時間をおいて再度お試しください。' });
  }
}