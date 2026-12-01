import { pool } from '../../../../db';

export interface AiV2Conversation {
  id: number;
  title: string;
  created_at: string;
}

export interface AiV2Turn {
  id: number;
  conversation_id: number;
  prompt: string;
  response_text: string;
  created_at: string;
}

export async function createConversation(title: string): Promise<AiV2Conversation> {
  const result = await pool.query<AiV2Conversation>(
    `INSERT INTO ai_v2_conversations (title)
     VALUES ($1)
     RETURNING id, title, created_at`,
    [title]
  );
  return result.rows[0];
}

export async function listConversations(): Promise<AiV2Conversation[]> {
  const result = await pool.query<AiV2Conversation>(
    `SELECT id, title, created_at
     FROM ai_v2_conversations
     ORDER BY id DESC`
  );
  return result.rows;
}

export async function findConversationById(id: number): Promise<AiV2Conversation | null> {
  const result = await pool.query<AiV2Conversation>(
    `SELECT id, title, created_at
     FROM ai_v2_conversations
     WHERE id = $1`,
    [id]
  );
  return result.rows[0] ?? null;
}

export async function getRecentTurnsAsc(conversationId: number, limit: number): Promise<AiV2Turn[]> {
  const result = await pool.query<AiV2Turn>(
    `SELECT id, conversation_id, prompt, response_text, created_at
     FROM (
       SELECT id, conversation_id, prompt, response_text, created_at
       FROM ai_v2_turns
       WHERE conversation_id = $1
       ORDER BY id DESC
       LIMIT $2
     ) sub
     ORDER BY id ASC`,
    [conversationId, limit]
  );
  return result.rows;
}

export async function createTurn(
  conversationId: number,
  prompt: string,
  responseText: string
): Promise<AiV2Turn> {
  const result = await pool.query<AiV2Turn>(
    `INSERT INTO ai_v2_turns (conversation_id, prompt, response_text)
     VALUES ($1, $2, $3)
     RETURNING id, conversation_id, prompt, response_text, created_at`,
    [conversationId, prompt, responseText]
  );
  return result.rows[0];
}