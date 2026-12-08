-- sql/chat/040_create_chat_messages.sql
CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  room_id VARCHAR(50) NOT NULL DEFAULT 'general',
  username VARCHAR(20) NOT NULL,
  comment VARCHAR(200) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_room_id_id
  ON chat_messages (room_id, id DESC);

CREATE TABLE IF NOT EXISTS chat_room_members (
  socket_id VARCHAR(64) PRIMARY KEY,
  room_id VARCHAR(50) NOT NULL DEFAULT 'general',
  instance_id VARCHAR(64) NOT NULL,
  join_token VARCHAR(64) NOT NULL,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_room_members_room_id
  ON chat_room_members (room_id);