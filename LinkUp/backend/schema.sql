-- PostgreSQL schema. Application startup applies this idempotently.
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  username TEXT NOT NULL CHECK (char_length(username) BETWEEN 3 AND 30),
  username_key TEXT NOT NULL CONSTRAINT users_username_key_key UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
-- Updating this row inside the message transaction serializes cursor allocation.
-- Unlike a sequence, a later ID cannot commit before an earlier ID and get skipped.
CREATE TABLE IF NOT EXISTS message_clock (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  value BIGINT NOT NULL CHECK (value BETWEEN 0 AND 9007199254740991)
);
INSERT INTO message_clock(singleton, value) VALUES (1, 0) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS messages (
  id BIGINT PRIMARY KEY CHECK (id BETWEEN 1 AND 9007199254740991),
  sender_id UUID NOT NULL REFERENCES users(id),
  recipient_id UUID NOT NULL REFERENCES users(id),
  message_id TEXT NOT NULL CHECK (char_length(message_id) BETWEEN 1 AND 128),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(sender_id, message_id)
);
CREATE INDEX IF NOT EXISTS messages_recipient_cursor_idx ON messages(recipient_id, id);
CREATE INDEX IF NOT EXISTS messages_sender_cursor_idx ON messages(sender_id, id);

-- One row per unordered pair; only the recipient may accept a pending request.
CREATE TABLE IF NOT EXISTS friendships (
  id UUID NOT NULL UNIQUE,
  user_low UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_high UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requester_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_low, user_high),
  CHECK (user_low < user_high),
  CHECK (requester_id = user_low OR requester_id = user_high)
);
CREATE INDEX IF NOT EXISTS friendships_high_status_idx ON friendships(user_high, status);

-- Voice metadata stays in message history; binary audio is fetched separately.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'voice'));
CREATE TABLE IF NOT EXISTS voice_media (
  message_row_id BIGINT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  audio_data BYTEA NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('audio/webm', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/mpeg')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  duration_ms INTEGER NOT NULL CHECK (duration_ms BETWEEN 0 AND 120000),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  CHECK (octet_length(audio_data) = size_bytes)
);

-- Group chat storage. Group messages share message_clock with private messages
-- so reconnects, inbox pagination and cursors keep one global commit order.
CREATE TABLE IF NOT EXISTS group_chats (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS group_chats_owner_idx ON group_chats(owner_id);
CREATE TABLE IF NOT EXISTS group_members (
  group_id UUID NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS group_members_user_idx ON group_members(user_id, group_id);
CREATE TABLE IF NOT EXISTS group_messages (
  id BIGINT PRIMARY KEY CHECK (id BETWEEN 1 AND 9007199254740991),
  group_id UUID NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES users(id),
  message_id TEXT NOT NULL CHECK (char_length(message_id) BETWEEN 1 AND 128),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'voice')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(sender_id, message_id)
);
CREATE INDEX IF NOT EXISTS group_messages_group_cursor_idx ON group_messages(group_id, id);
CREATE TABLE IF NOT EXISTS group_voice_media (
  message_row_id BIGINT PRIMARY KEY REFERENCES group_messages(id) ON DELETE CASCADE,
  audio_data BYTEA NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('audio/webm', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/mpeg')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  duration_ms INTEGER NOT NULL CHECK (duration_ms BETWEEN 0 AND 120000),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  CHECK (octet_length(audio_data) = size_bytes)
);
