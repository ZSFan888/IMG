import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorker } from "../worker/index.js";
import { initializeDatabase } from "../worker/db.js";
import { DATABASE_SCHEMA } from "../worker/schema.js";
import { createD1 } from "./helpers/d1.js";

function fixture(t) {
  const DB = createD1({ migrate: false });
  t.after(() => DB.close());
  const env = {
    DB,
    ASSETS: { fetch: async () => new Response("homepage") },
  };
  const worker = createWorker(() => {
    throw new Error("Initialization must not call Hugging Face");
  });
  return {
    DB,
    env,
    visit: (path = "/", method = "GET") =>
      worker.fetch(new Request("https://img.example" + path, { method }), env),
  };
}

test("first homepage visit initializes all D1 tables without secrets or an admin account", async (t) => {
  const f = fixture(t);
  assert.equal(
    f.DB.raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all().length,
    0,
  );
  const response = await f.visit();
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "homepage");
  assert.deepEqual(
    f.DB.raw
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      )
      .all()
      .map((row) => row.name),
    [
      "admin_sessions",
      "admin_users",
      "files",
      "site_settings",
      "storage_configs",
      "upload_records",
    ],
  );
  assert.deepEqual(
    { ...f.DB.raw.prepare("SELECT * FROM site_settings").get() },
    { id: 1, current_config_id: null, upload_password_hash: "" },
  );
  assert.equal(
    f.DB.raw.prepare("SELECT COUNT(*) AS n FROM admin_users").get().n,
    0,
  );
});

test("index, admin and public config requests also initialize an empty database", async (t) => {
  for (const [path, method] of [
    ["/index.html", "GET"],
    ["/admin", "GET"],
    ["/admin/", "GET"],
    ["/", "HEAD"],
    ["/api/config", "GET"],
  ]) {
    const f = fixture(t);
    assert.equal((await f.visit(path, method)).status, 200);
    assert.equal(f.DB.raw.prepare("SELECT id FROM site_settings").get().id, 1);
  }
});

test("parallel first visits share one initialization and warm visits skip schema writes", async (t) => {
  const f = fixture(t);
  const batch = f.DB.batch.bind(f.DB);
  let batches = 0;
  f.DB.batch = async (statements) => {
    batches++;
    return batch(statements);
  };
  const responses = await Promise.all([
    f.visit(),
    f.visit(),
    f.visit("/api/config"),
  ]);
  assert.deepEqual(
    responses.map((response) => response.status),
    [200, 200, 200],
  );
  assert.equal(batches, 1);
  await f.visit();
  await f.visit("/admin");
  assert.equal(batches, 1);
});

test("fresh binding initialization preserves existing settings accounts sessions and files", async (t) => {
  const f = fixture(t);
  await f.visit();
  f.DB.raw.exec(`
    INSERT INTO storage_configs VALUES ('config-1', 'owner/images', 'main', 1, 'encrypted-token', '2026-11-21');
    UPDATE site_settings SET current_config_id = 'config-1', upload_password_hash = 'password-hash' WHERE id = 1;
    INSERT INTO admin_users VALUES (1, 'admin', 'admin-hash', '2026-11-21');
    INSERT INTO admin_sessions VALUES ('session-hash', 1, 9999999999999, '2026-11-21');
    INSERT INTO files VALUES ('file-1', 'image.png', 'image.png', 68, 'image/png', '2026-11-21', '127.0.0.1', 'config-1');
  `);
  const snapshot = () =>
    Object.fromEntries(
      [
        "storage_configs",
        "site_settings",
        "admin_users",
        "admin_sessions",
        "files",
        "upload_records",
      ].map((table) => [
        table,
        f.DB.raw.prepare("SELECT * FROM " + table).all(),
      ]),
    );
  const before = snapshot();
  const freshBinding = {
    prepare: f.DB.prepare.bind(f.DB),
    batch: f.DB.batch.bind(f.DB),
  };
  await initializeDatabase({ DB: freshBinding });
  assert.deepEqual(snapshot(), before);
});

test("failed homepage initialization hides database errors and retries on the next visit", async (t) => {
  const f = fixture(t);
  const batch = f.DB.batch.bind(f.DB);
  let batches = 0;
  f.DB.batch = async (statements) => {
    if (++batches === 1) throw new Error("SQLITE internal-sensitive-detail");
    return batch(statements);
  };
  const failed = await f.visit();
  assert.equal(failed.status, 503);
  const message = (await failed.json()).error;
  assert.match(message, /数据库初始化失败/);
  assert.doesNotMatch(message, /SQLITE|internal-sensitive-detail/);
  assert.equal((await f.visit()).status, 200);
  assert.equal(batches, 2);
});

test("unsuccessful D1 results do not poison the initialization cache", async (t) => {
  const f = fixture(t);
  const batch = f.DB.batch.bind(f.DB);
  let batches = 0;
  f.DB.batch = async (statements) =>
    ++batches === 1 ? [{ success: false }] : batch(statements);
  assert.equal((await f.visit()).status, 503);
  assert.equal((await f.visit()).status, 200);
});

test("unrelated static assets do not trigger database initialization", async (t) => {
  const f = fixture(t);
  assert.equal((await f.visit("/assets/app.js")).status, 200);
  assert.equal(
    f.DB.raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all().length,
    0,
  );
});

test("automatic bootstrap matches the existing manual migration", () => {
  const migration = readFileSync(
    new URL("../migrations/0001_admin.sql", import.meta.url),
    "utf8",
  )
    .replace(/--[^\r\n]*/g, "")
    .split(";")
    .map((sql) => sql.trim())
    .filter((sql) => sql && !/^PRAGMA /i.test(sql));
  const normalize = (sql) => sql.replace(/\s+/g, " ").trim();
  assert.deepEqual(DATABASE_SCHEMA.map(normalize), migration.map(normalize));
});
