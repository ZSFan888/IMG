// D1 is the source of truth. No secrets are persisted outside encrypted config tokens.
import { DATABASE_SCHEMA } from "./schema.js";

const encoder = new TextEncoder();
const ITERATIONS = 100000;
const databaseInitializations = new WeakMap();
export class DatabaseError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function requireDatabase(env) {
  if (!env?.DB?.prepare || !env.DB.batch)
    throw new DatabaseError(503, "请先绑定名为 DB 的 D1 数据库");
  return env.DB;
}
export function initializeDatabase(env) {
  const db = requireDatabase(env);
  let initialization = databaseInitializations.get(db);
  if (!initialization) {
    initialization = Promise.resolve()
      .then(() => db.batch(DATABASE_SCHEMA.map((sql) => db.prepare(sql))))
      .then((results) => {
        if (results.some((result) => !result.success))
          throw new Error("Schema initialization failed");
        return db;
      })
      .catch(() => {
        databaseInitializations.delete(db);
        throw new DatabaseError(
          503,
          "数据库初始化失败，请稍后重试并检查 D1 绑定",
        );
      });
    databaseInitializations.set(db, initialization);
  }
  return initialization;
}
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
function unb64(value) {
  if (
    typeof value !== "string" ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      value,
    )
  )
    throw new Error("Invalid Base64");
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}
export function masterKeyValid(env) {
  try {
    return unb64(env?.ENCRYPTION_KEY).length === 32;
  } catch {
    return false;
  }
}
export function requireMasterKey(env) {
  if (!masterKeyValid(env))
    throw new DatabaseError(503, "请配置有效的 32 字节 Base64 ENCRYPTION_KEY");
}
async function masterKey(env) {
  requireMasterKey(env);
  return crypto.subtle.importKey(
    "raw",
    unb64(env.ENCRYPTION_KEY),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
}
export async function encryptToken(env, value, configId) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(configId) },
    await masterKey(env),
    encoder.encode(value),
  );
  return "v1." + b64(iv) + "." + b64(new Uint8Array(encrypted));
}
async function decryptToken(env, value, configId) {
  try {
    const [version, iv, ciphertext, extra] = value.split(".");
    if (version !== "v1" || extra || unb64(iv).length !== 12)
      throw new Error("Invalid ciphertext");
    return new TextDecoder().decode(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: unb64(iv),
          additionalData: encoder.encode(configId),
        },
        await masterKey(env),
        unb64(ciphertext),
      ),
    );
  } catch {
    throw new DatabaseError(503, "存储凭证解密失败，请检查主密钥和数据库配置");
  }
}
export function constantTimeEqual(a, b) {
  const left = encoder.encode(a),
    right = encoder.encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++)
    diff |= (left[i] || 0) ^ (right[i] || 0);
  return diff === 0;
}
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const hash = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
    key,
    256,
  );
  return [
    "pbkdf2-sha256",
    ITERATIONS,
    b64(salt),
    b64(new Uint8Array(hash)),
  ].join("$");
}
export async function verifyPassword(password, stored) {
  if (
    typeof password !== "string" ||
    !password ||
    password.length > 1024 ||
    typeof stored !== "string"
  )
    return false;
  try {
    const [algorithm, iterations, salt64, hash64, extra] = stored.split("$");
    if (
      algorithm !== "pbkdf2-sha256" ||
      iterations !== String(ITERATIONS) ||
      extra
    )
      return false;
    const salt = unb64(salt64),
      expected = unb64(hash64);
    if (salt.length !== 16 || expected.length !== 32) return false;
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(password),
      "PBKDF2",
      false,
      ["deriveBits"],
    );
    const hash = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
      key,
      256,
    );
    return constantTimeEqual(b64(new Uint8Array(hash)), hash64);
  } catch {
    return false;
  }
}
export async function hashSession(token) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", encoder.encode(token)),
    ),
  ]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
}
const emptyConfig = () => ({
  id: null,
  repo: "",
  token: "",
  revision: "main",
  private: true,
});
async function decodeConfig(env, row) {
  return {
    id: row.id,
    repo: row.repo,
    token: await decryptToken(env, row.token_encrypted, row.id),
    revision: row.revision,
    private: !!row.private,
  };
}
export async function loadConfig(env) {
  const db = requireDatabase(env);
  requireMasterKey(env);
  const row = await db
    .prepare(
      "SELECT c.* FROM site_settings s JOIN storage_configs c ON c.id = s.current_config_id WHERE s.id = 1",
    )
    .first();
  return row ? decodeConfig(env, row) : emptyConfig();
}
export async function fileConfig(env, path) {
  const db = requireDatabase(env);
  requireMasterKey(env);
  const row = await db
    .prepare(
      "SELECT c.* FROM files f JOIN storage_configs c ON c.id = f.config_id WHERE f.path = ?",
    )
    .bind(path)
    .first();
  return row ? decodeConfig(env, row) : null;
}
export async function getRecordedUpload(env, id) {
  return requireDatabase(env)
    .prepare(
      "SELECT id, path, name, size, type, created_at AS createdAt, upload_ip AS uploadIp, config_id AS configId FROM files WHERE id = ?",
    )
    .bind(id)
    .first();
}
export async function recordUpload(env, p) {
  const db = requireDatabase(env);
  if (
    !p ||
    !p.id ||
    !p.path ||
    !p.configId ||
    !p.name ||
    !Number.isSafeInteger(p.size) ||
    p.size <= 0 ||
    !p.type
  )
    throw new DatabaseError(400, "上传记录信息无效");
  const config = await db
    .prepare("SELECT id FROM storage_configs WHERE id = ?")
    .bind(p.configId)
    .first();
  if (!config) throw new DatabaseError(409, "上传对应的存储配置不存在");
  await db
    .prepare(
      "INSERT OR IGNORE INTO files (id, path, name, size, type, created_at, upload_ip, config_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      p.id,
      p.path,
      p.name,
      p.size,
      p.type,
      p.createdAt || new Date().toISOString(),
      p.uploadIp || "unknown",
      p.configId,
    )
    .run();
  const existing = await getRecordedUpload(env, p.id);
  if (
    !existing ||
    existing.path !== p.path ||
    existing.configId !== p.configId ||
    existing.size !== p.size ||
    existing.type !== p.type ||
    existing.name !== p.name
  )
    throw new DatabaseError(409, "上传记录标识冲突");
  return existing;
}
export async function totalFiles(env) {
  const row = await requireDatabase(env)
    .prepare("SELECT COUNT(*) AS total FROM files")
    .first();
  return Number(row.total);
}

export async function recordPublicUpload(env, p) {
  const db = requireDatabase(env);
  if (
    !p?.id ||
    !p.path ||
    !p.name ||
    !Number.isSafeInteger(p.size) ||
    p.size <= 0 ||
    !p.type
  )
    throw new DatabaseError(400, "上传记录信息无效");
  await db
    .prepare(
      "INSERT OR IGNORE INTO upload_records (id, path, name, size, type, created_at, upload_ip) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      p.id,
      p.path,
      p.name,
      p.size,
      p.type,
      p.createdAt || new Date().toISOString(),
      p.uploadIp || "unknown",
    )
    .run();
}
