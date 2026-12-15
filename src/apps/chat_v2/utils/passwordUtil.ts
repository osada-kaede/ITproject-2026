import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { pool } from '../../../../db';

const scryptAsync = promisify(crypto.scrypt);
const MAX_AUTH_FAILURES = 5;
const LOCK_DURATION_SECONDS = 60;

export async function hashSecret(plain: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = (await scryptAsync(plain, salt, 64)) as Buffer;
  return `${salt}:${derivedKey.toString('hex')}`;
}

export async function verifySecret(plain: string, storedHash: string): Promise<boolean> {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derivedKey = (await scryptAsync(plain, salt, 64)) as Buffer;
  const keyBuffer = Buffer.from(keyHex, 'hex');
  if (derivedKey.length !== keyBuffer.length) return false;
  return crypto.timingSafeEqual(derivedKey, keyBuffer);
}

export function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

/**
 * パスワード試行制限中か確認する（ロック中なら残り秒数を返す）
 */
export async function checkAuthAttemptLocked(attemptKey: string): Promise<number> {
  const res = await pool.query<{ remaining_sec: number }>(
    `SELECT CEIL(EXTRACT(EPOCH FROM (locked_until - NOW())))::int AS remaining_sec
     FROM chat_v2_auth_attempts
     WHERE attempt_key = $1 AND locked_until > NOW()`,
    [attemptKey]
  );
  return res.rows[0]?.remaining_sec ?? 0;
}

/**
 * パスワード不一致時に失敗回数を記録し、上限到達時は60秒ロックする
 */
export async function recordAuthFailure(attemptKey: string): Promise<void> {
  await pool.query(
    `INSERT INTO chat_v2_auth_attempts (attempt_key, fail_count, locked_until)
     VALUES ($1, 1, NULL)
     ON CONFLICT (attempt_key) DO UPDATE SET
       fail_count = CASE
         WHEN chat_v2_auth_attempts.locked_until IS NOT NULL AND chat_v2_auth_attempts.locked_until <= NOW() THEN 1
         ELSE chat_v2_auth_attempts.fail_count + 1
       END,
       locked_until = CASE
         WHEN (
           CASE
             WHEN chat_v2_auth_attempts.locked_until IS NOT NULL AND chat_v2_auth_attempts.locked_until <= NOW() THEN 1
             ELSE chat_v2_auth_attempts.fail_count + 1
           END
         ) >= $2 THEN NOW() + make_interval(secs => $3)
         ELSE NULL
       END`,
    [attemptKey, MAX_AUTH_FAILURES, LOCK_DURATION_SECONDS]
  );
}

/**
 * 入室成功時に失敗回数をリセットする
 */
export async function clearAuthFailures(attemptKey: string): Promise<void> {
  await pool.query(`DELETE FROM chat_v2_auth_attempts WHERE attempt_key = $1`, [attemptKey]);
}