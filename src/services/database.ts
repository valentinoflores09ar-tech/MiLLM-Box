import * as SQLite from 'expo-sqlite';

export type ModelOrigin =
  | 'studio'
  | 'studio-official'
  | 'colab-live'
  | 'colab-custom'
  | 'huggingface'
  | 'local-file'
  | 'remote-api';

export interface ModelRow {
  id: string;
  name: string;
  version: string;
  origin: ModelOrigin;
  quant: string | null;
  file_path: string | null;
  mmproj_path: string | null;
  mmproj_size_bytes?: number;
  size_bytes: number;
  sha256: string | null;
  chat_template: string;
  recommended_params_json: string | null;
  created_at: number;
}

export interface ProfileRow {
  id: string;
  name: string;
  system_prompt: string;
  default_model_id: string | null;
  params_json: string | null;
  created_at: number;
}

export interface ConversationRow {
  id: string;
  title: string;
  model_id: string | null;
  profile_id: string | null;
  updated_at: number;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  image_uri: string | null;
  tok_per_sec: number | null;
  ttft_ms: number | null;
  created_at: number;
}

export interface BenchmarkRow {
  id: string;
  model_id: string;
  tok_per_sec: number;
  ttft_ms: number;
  ram_used_mb: number;
  n_ctx: number;
  created_at: number;
}

const DB_NAME = 'millm_box.db';
const LATEST_SCHEMA_VERSION = 2;

let dbInstance: SQLite.SQLiteDatabase | null = null;
let initPromise: Promise<SQLite.SQLiteDatabase> | null = null;

async function runMigrations(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.execAsync('PRAGMA foreign_keys = ON;');
  await db.execAsync('PRAGMA journal_mode = WAL;');

  const versionRow = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
  const currentVersion = versionRow?.user_version ?? 0;

  if (currentVersion < 1) {
    // Exact 6 tables defined in SPEC §8 (+ mmproj_size_bytes)
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS models (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version TEXT DEFAULT '1.0.0',
        origin TEXT NOT NULL,
        quant TEXT,
        file_path TEXT,
        mmproj_path TEXT,
        mmproj_size_bytes INTEGER DEFAULT 0,
        size_bytes INTEGER DEFAULT 0,
        sha256 TEXT,
        chat_template TEXT DEFAULT 'auto',
        recommended_params_json TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        system_prompt TEXT NOT NULL,
        default_model_id TEXT,
        params_json TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        model_id TEXT,
        profile_id TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        image_uri TEXT,
        tok_per_sec REAL,
        ttft_ms INTEGER,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS benchmarks (
        id TEXT PRIMARY KEY,
        model_id TEXT NOT NULL,
        tok_per_sec REAL NOT NULL,
        ttft_ms INTEGER NOT NULL,
        ram_used_mb INTEGER NOT NULL,
        n_ctx INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sync_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_benchmarks_model ON benchmarks(model_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_conversations_updated ON conversations(updated_at DESC);
    `);

    await seedDefaultProfiles(db);
  }

  if (currentVersion < 2) {
    const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(models);');
    const hasMmprojSize = cols.some((c) => c.name === 'mmproj_size_bytes');
    if (!hasMmprojSize) {
      await db.execAsync(
        'ALTER TABLE models ADD COLUMN mmproj_size_bytes INTEGER DEFAULT 0;'
      );
    }
    await db.execAsync(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION};`);
  }
}

async function seedDefaultProfiles(db: SQLite.SQLiteDatabase): Promise<void> {
  const existing = await db.getFirstAsync<{ cnt: number }>('SELECT COUNT(*) as cnt FROM profiles;');
  if ((existing?.cnt ?? 0) > 0) return;

  const now = Date.now();
  const defaults: ProfileRow[] = [
    {
      id: 'profile-general',
      name: 'Asistente MiLLM',
      system_prompt:
        'Eres MiLLM-Box, un asistente técnico preciso, claro y conciso ejecutándose en local. Responde en español salvo que se pida otro idioma.',
      default_model_id: null,
      params_json: JSON.stringify({ temperature: 0.7, top_p: 0.9, repeat_penalty: 1.1 }),
      created_at: now,
    },
    {
      id: 'profile-coder',
      name: 'Programador',
      system_prompt:
        'Eres un ingeniero de software senior. Entrega código limpio, seguro, sin dependencias innecesarias y con explicaciones directas al punto.',
      default_model_id: null,
      params_json: JSON.stringify({ temperature: 0.25, top_p: 0.85, repeat_penalty: 1.08 }),
      created_at: now + 1,
    },
    {
      id: 'profile-analyzer',
      name: 'Analizador',
      system_prompt:
        'Analiza documentos, código y datos de forma estructurada. Cita evidencia concreta de los fragmentos adjuntos y señala incógnitas o supuestos.',
      default_model_id: null,
      params_json: JSON.stringify({ temperature: 0.35, top_p: 0.9, repeat_penalty: 1.1 }),
      created_at: now + 2,
    },
    {
      id: 'profile-unfiltered',
      name: 'Sin Filtros',
      system_prompt:
        'Responde de forma directa, objetiva y sin sermones innecesarios, adaptándote al tono técnico del usuario.',
      default_model_id: null,
      params_json: JSON.stringify({ temperature: 0.8, top_p: 0.92, repeat_penalty: 1.12 }),
      created_at: now + 3,
    },
  ];

  for (const profile of defaults) {
    await db.runAsync(
      `INSERT OR IGNORE INTO profiles (id, name, system_prompt, default_model_id, params_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?);`,
      profile.id,
      profile.name,
      profile.system_prompt,
      profile.default_model_id,
      profile.params_json,
      profile.created_at
    );
  }
}

export async function initDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (dbInstance) return dbInstance;
  if (!initPromise) {
    initPromise = (async () => {
      const db = await SQLite.openDatabaseAsync(DB_NAME);
      await runMigrations(db);
      dbInstance = db;
      return db;
    })();
  }
  return initPromise;
}

async function getDb(): Promise<SQLite.SQLiteDatabase> {
  return initDatabase();
}

// ---------- Models CRUD ----------

export async function listModels(): Promise<ModelRow[]> {
  const db = await getDb();
  return db.getAllAsync<ModelRow>('SELECT * FROM models ORDER BY created_at DESC;');
}

export async function getModelById(id: string): Promise<ModelRow | null> {
  const db = await getDb();
  return db.getFirstAsync<ModelRow>('SELECT * FROM models WHERE id = ?;', id);
}

export async function upsertModel(model: ModelRow): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO models (
      id, name, version, origin, quant, file_path, mmproj_path, mmproj_size_bytes,
      size_bytes, sha256, chat_template, recommended_params_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      version = excluded.version,
      origin = excluded.origin,
      quant = excluded.quant,
      file_path = excluded.file_path,
      mmproj_path = excluded.mmproj_path,
      mmproj_size_bytes = excluded.mmproj_size_bytes,
      size_bytes = excluded.size_bytes,
      sha256 = excluded.sha256,
      chat_template = excluded.chat_template,
      recommended_params_json = excluded.recommended_params_json;`,
    model.id,
    model.name,
    model.version,
    model.origin,
    model.quant,
    model.file_path,
    model.mmproj_path,
    model.mmproj_size_bytes ?? 0,
    model.size_bytes,
    model.sha256,
    model.chat_template,
    model.recommended_params_json,
    model.created_at
  );
}

export async function updateModelParams(id: string, paramsJson: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('UPDATE models SET recommended_params_json = ? WHERE id = ?;', paramsJson, id);
}

export async function updateModelChatTemplate(id: string, chatTemplate: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('UPDATE models SET chat_template = ? WHERE id = ?;', chatTemplate, id);
}

export async function updateModelMmproj(
  id: string,
  mmprojPath: string | null,
  mmprojSizeBytes = 0
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    'UPDATE models SET mmproj_path = ?, mmproj_size_bytes = ? WHERE id = ?;',
    mmprojPath,
    mmprojSizeBytes,
    id
  );
}

export async function deleteModelRow(id: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM models WHERE id = ?;', id);
}

// ---------- Profiles CRUD ----------

export async function listProfiles(): Promise<ProfileRow[]> {
  const db = await getDb();
  return db.getAllAsync<ProfileRow>('SELECT * FROM profiles ORDER BY created_at ASC;');
}

export async function upsertProfile(profile: ProfileRow): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO profiles (id, name, system_prompt, default_model_id, params_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       system_prompt = excluded.system_prompt,
       default_model_id = excluded.default_model_id,
       params_json = excluded.params_json;`,
    profile.id,
    profile.name,
    profile.system_prompt,
    profile.default_model_id,
    profile.params_json,
    profile.created_at
  );
}

export async function deleteProfileRow(id: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM profiles WHERE id = ?;', id);
}

// ---------- Conversations CRUD ----------

export async function listConversations(): Promise<ConversationRow[]> {
  const db = await getDb();
  return db.getAllAsync<ConversationRow>(
    'SELECT * FROM conversations ORDER BY updated_at DESC;'
  );
}

export async function upsertConversation(conversation: ConversationRow): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO conversations (id, title, model_id, profile_id, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       title = excluded.title,
       model_id = excluded.model_id,
       profile_id = excluded.profile_id,
       updated_at = excluded.updated_at;`,
    conversation.id,
    conversation.title,
    conversation.model_id,
    conversation.profile_id,
    conversation.updated_at
  );
}

export async function deleteConversationRow(id: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM conversations WHERE id = ?;', id);
}

// ---------- Messages CRUD ----------

export async function listMessages(conversationId: string): Promise<MessageRow[]> {
  const db = await getDb();
  return db.getAllAsync<MessageRow>(
    'SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC;',
    conversationId
  );
}

export async function insertMessage(message: MessageRow): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO messages (
      id, conversation_id, role, content, image_uri, tok_per_sec, ttft_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
    message.id,
    message.conversation_id,
    message.role,
    message.content,
    message.image_uri,
    message.tok_per_sec,
    message.ttft_ms,
    message.created_at
  );
}

export async function deleteMessageRow(messageId: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM messages WHERE id = ?;', messageId);
}

export async function deleteMessagesForConversation(conversationId: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM messages WHERE conversation_id = ?;', conversationId);
}

// ---------- Benchmarks CRUD ----------

export async function listBenchmarks(limit = 30): Promise<BenchmarkRow[]> {
  const db = await getDb();
  return db.getAllAsync<BenchmarkRow>(
    'SELECT * FROM benchmarks ORDER BY created_at DESC LIMIT ?;',
    limit
  );
}

export async function insertBenchmark(benchmark: BenchmarkRow): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO benchmarks (id, model_id, tok_per_sec, ttft_ms, ram_used_mb, n_ctx, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?);`,
    benchmark.id,
    benchmark.model_id,
    benchmark.tok_per_sec,
    benchmark.ttft_ms,
    benchmark.ram_used_mb,
    benchmark.n_ctx,
    benchmark.created_at
  );
}

// ---------- Sync Meta CRUD ----------

export async function getSyncMeta(key: string): Promise<string | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM sync_meta WHERE key = ?;',
    key
  );
  return row?.value ?? null;
}

export async function setSyncMeta(key: string, value: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO sync_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
    key,
    value
  );
}

export async function deleteSyncMeta(key: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM sync_meta WHERE key = ?;', key);
}
