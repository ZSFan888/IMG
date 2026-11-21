import test from "node:test";
import assert from "node:assert/strict";
import { createD1 } from "./helpers/d1.js";
import { handleAdmin } from "../worker/admin.js";
import {
  hashPassword,
  loadConfig,
  verifyPassword,
  recordUpload,
  fileConfig,
  totalFiles,
  getRecordedUpload,
  masterKeyValid,
  recordPublicUpload,
} from "../worker/db.js";

const KEY = Buffer.alloc(32, 7).toString("base64");
function env() {
  return {
    DB: createD1(),
    ENCRYPTION_KEY: KEY,
    ADMIN_SETUP_TOKEN: "setup-token",
  };
}
async function call(
  e,
  path,
  {
    method = "GET",
    body,
    cookie,
    origin = "http://localhost",
    requestOrigin = "http://localhost",
  } = {},
) {
  const headers = origin === null ? {} : { Origin: origin };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (cookie) headers.Cookie = cookie;
  const response = await handleAdmin(
    new Request(requestOrigin + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    e,
  );
  return { response, data: await response.json() };
}
test("master key validates and PBKDF2 admin password is non-reversible", async () => {
  assert.equal(masterKeyValid({ ENCRYPTION_KEY: KEY }), true);
  const hash = await hashPassword("test-admin-password");
  assert.notEqual(hash, "test-admin-password");
  assert.equal(await verifyPassword("test-admin-password", hash), true);
  assert.equal(await verifyPassword("wrong-password", hash), false);
});
test("setup is one-time, CSRF protected and session cookie is HttpOnly", async () => {
  const e = env();
  assert.deepEqual((await call(e, "/api/admin/session")).data, {
    authenticated: false,
    needsSetup: true,
  });
  assert.equal(
    (
      await call(e, "/api/admin/setup", {
        method: "POST",
        body: {
          setupToken: "setup-token",
          username: "admin",
          password: "a-strong-admin-password",
        },
        origin: "https://evil.example",
      })
    ).response.status,
    403,
  );
  const first = await call(e, "/api/admin/setup", {
    method: "POST",
    body: {
      setupToken: "setup-token",
      username: "admin",
      password: "a-strong-admin-password",
    },
  });
  assert.equal(first.response.status, 201);
  const cookie = first.response.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.doesNotMatch(cookie, /Secure/);
  const second = await call(e, "/api/admin/setup", {
    method: "POST",
    body: {
      setupToken: "setup-token",
      username: "admin2",
      password: "a-strong-admin-password",
    },
  });
  assert.equal(second.response.status, 409);
  assert.deepEqual((await call(e, "/api/admin/session", { cookie })).data, {
    authenticated: true,
    needsSetup: false,
  });
});
test("settings version tokens and preserve blank secrets", async () => {
  const e = env();
  const setup = await call(e, "/api/admin/setup", {
    method: "POST",
    body: {
      setupToken: "setup-token",
      username: "admin",
      password: "a-strong-admin-password",
    },
  });
  const cookie = setup.response.headers.get("set-cookie").split(";")[0];
  let result = await call(e, "/api/admin/settings", {
    method: "PUT",
    cookie,
    body: {
      repo: "owner/images",
      revision: "main",
      private: true,
      token: "hf-secret",
    },
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.hasToken, true);
  result = await call(e, "/api/admin/settings", { method: "GET", cookie });
  assert.deepEqual(result.data, {
    repo: "owner/images",
    revision: "main",
    private: true,
    hasToken: true,
    source: "database",
  });
  const c1 = await loadConfig(e);
  assert.equal(c1.token, "hf-secret");
  const id1 = c1.id;
  await recordUpload(e, {
    id: "f1",
    path: "2026/01/01/a.png",
    name: "a.png",
    size: 3,
    type: "image/png",
    configId: id1,
    uploadIp: "1.2.3.4",
  });
  await call(e, "/api/admin/settings", {
    method: "PUT",
    cookie,
    body: {
      repo: "owner/images",
      revision: "dev",
      private: false,
      token: "",
    },
  });
  const c2 = await loadConfig(e);
  assert.equal(c2.token, "hf-secret");
  assert.notEqual(c2.id, id1);
  assert.equal((await fileConfig(e, "2026/01/01/a.png")).token, "hf-secret");
  assert.equal(await totalFiles(e), 1);
  assert.equal((await getRecordedUpload(e, "f1")).uploadIp, "1.2.3.4");
  await assert.rejects(
    () =>
      recordUpload(e, {
        id: "f1",
        path: "different",
        name: "a.png",
        size: 3,
        type: "image/png",
        configId: id1,
      }),
    /冲突/,
  );
});
test("login and admin file/stats endpoints", async () => {
  const e = env();
  await call(e, "/api/admin/setup", {
    method: "POST",
    body: {
      setupToken: "setup-token",
      username: "admin",
      password: "a-strong-admin-password",
    },
  });
  const login = await call(e, "/api/admin/login", {
    method: "POST",
    body: { username: "admin", password: "a-strong-admin-password" },
  });
  assert.equal(login.response.status, 200);
  const cookie = login.response.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (await call(e, "/api/admin/stats", { cookie })).data.totalFiles,
    0,
  );
  assert.equal(
    (await call(e, "/api/admin/files?page=1&pageSize=20", { cookie })).data
      .files.length,
    0,
  );
  assert.equal(
    (
      await call(e, "/api/admin/stats", {
        cookie,
        method: "GET",
        origin: "http://evil.example",
      })
    ).response.status,
    200,
  );
});

test("Cloudflare Hugging Face variables drive admin settings and upload records", async () => {
  const e = {
    ...env(),
    HF_REPO: "owner/cloudflare-dataset",
    HF_TOKEN: "hf-runtime-secret",
    HF_REVISION: "main",
  };
  const cookie = await signedIn(e);
  await recordPublicUpload(e, {
    id: "runtime-upload-1",
    path: "2026/11/22/runtime-upload-1.png",
    name: "photo.png",
    size: 1234,
    type: "image/png",
    createdAt: new Date().toISOString(),
    uploadIp: "203.0.113.8",
  });

  const settings = await call(e, "/api/admin/settings", { cookie });
  assert.equal(settings.response.status, 200);
  assert.deepEqual(settings.data, {
    repo: "owner/cloudflare-dataset",
    revision: "main",
    private: true,
    hasToken: true,
    source: "cloudflare",
  });
  assert.doesNotMatch(JSON.stringify(settings.data), /hf-runtime-secret/);
  assert.equal(
    (
      await call(e, "/api/admin/settings", {
        method: "PUT",
        cookie,
        body: settingsBody,
      })
    ).response.status,
    409,
  );

  const listing = await call(e, "/api/admin/files?page=1&pageSize=20", {
    cookie,
  });
  assert.equal(listing.data.total, 1);
  assert.equal(listing.data.files[0].name, "photo.png");
  assert.equal(listing.data.files[0].uploadIp, "203.0.113.8");
  const stats = await call(e, "/api/admin/stats", { cookie });
  assert.equal(stats.data.totalFiles, 1);
  assert.equal(stats.data.totalBytes, 1234);
});

const setupBody = {
  setupToken: "setup-token",
  username: "admin",
  password: "a-strong-admin-password",
};
const settingsBody = {
  repo: "owner/images",
  revision: "main",
  private: true,
  token: "hf-sensitive-token",
};
async function signedIn(e, extra = {}) {
  const result = await call(e, "/api/admin/setup", {
    method: "POST",
    body: setupBody,
    ...extra,
  });
  assert.equal(result.response.status, 201, JSON.stringify(result.data));
  return result.response.headers.get("set-cookie").split(";")[0];
}

test("D1 and a valid master key are required; empty databases return empty config", async (t) => {
  const e = env();
  t.after(() => e.DB.close());
  assert.deepEqual(await loadConfig(e), {
    id: null,
    repo: "",
    token: "",
    revision: "main",
    private: true,
  });
  for (const key of [
    undefined,
    "",
    "plain-secret",
    Buffer.alloc(16).toString("base64"),
    Buffer.alloc(33).toString("base64"),
    KEY + "\n",
  ])
    assert.equal(masterKeyValid({ ENCRYPTION_KEY: key }), false);
  assert.equal(
    (await call({ ENCRYPTION_KEY: KEY }, "/api/admin/session")).response.status,
    503,
  );
  assert.equal(
    (await call({ ...e, ENCRYPTION_KEY: "invalid" }, "/api/admin/session"))
      .response.status,
    503,
  );
  const uninitialized = createD1({ migrate: false });
  t.after(() => uninitialized.close());
  const result = await call({ ...e, DB: uninitialized }, "/api/admin/session");
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.data, { authenticated: false, needsSetup: true });
});

test("concurrent setup has exactly one winner and wrong setup tokens never create users", async (t) => {
  const e = env();
  t.after(() => e.DB.close());
  const wrong = await call(e, "/api/admin/setup", {
    method: "POST",
    body: { ...setupBody, setupToken: "incorrect" },
  });
  assert.equal(wrong.response.status, 401);
  const results = await Promise.all(
    ["admin", "other-admin"].map((username) =>
      call(e, "/api/admin/setup", {
        method: "POST",
        body: { ...setupBody, username },
      }),
    ),
  );
  assert.deepEqual(results.map((r) => r.response.status).sort(), [201, 409]);
  assert.equal(
    e.DB.raw.prepare("SELECT COUNT(*) AS count FROM admin_users").get().count,
    1,
  );
  assert.equal(
    e.DB.raw.prepare("SELECT COUNT(*) AS count FROM admin_sessions").get()
      .count,
    1,
  );
  const user = e.DB.raw.prepare("SELECT * FROM admin_users").get();
  assert.match(user.password_hash, /^pbkdf2-sha256\$100000\$/);
  assert.equal(
    await verifyPassword(setupBody.password, user.password_hash),
    true,
  );
  assert.notEqual(user.password_hash, await hashPassword(setupBody.password));
  assert.equal(
    await verifyPassword(
      setupBody.password,
      user.password_hash.replace("100000", "100001"),
    ),
    false,
  );
});

test("sessions store only hashes, expire, rotate on login and revoke on logout", async (t) => {
  const e = env();
  t.after(() => e.DB.close());
  let cookie = await signedIn(e);
  const rawToken = cookie.split("=")[1];
  const sessions = e.DB.raw.prepare("SELECT * FROM admin_sessions").all();
  assert.equal(sessions.length, 1);
  assert.match(sessions[0].token_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(sessions[0].token_hash, rawToken);
  for (const path of [
    "/api/admin/settings",
    "/api/admin/files",
    "/api/admin/stats",
  ])
    assert.equal((await call(e, path)).response.status, 401);
  assert.equal(
    (
      await call(e, "/api/admin/settings", {
        cookie: "d1_admin_session=made-up",
      })
    ).response.status,
    401,
  );
  assert.equal(
    (await call(e, "/api/admin/settings", { cookie: cookie + "; " + cookie }))
      .response.status,
    401,
  );
  assert.equal(
    (
      await call(e, "/api/admin/login", {
        method: "POST",
        body: { username: "admin", password: "wrong-password" },
      })
    ).response.status,
    401,
  );
  assert.equal(
    (
      await call(e, "/api/admin/login", {
        method: "POST",
        body: { username: "wrong-name", password: setupBody.password },
      })
    ).response.status,
    401,
  );
  // Initialization secret can be removed after setup; password login remains usable.
  delete e.ADMIN_SETUP_TOKEN;
  const login = await call(e, "/api/admin/login", {
    method: "POST",
    cookie,
    body: setupBody,
  });
  assert.equal(login.response.status, 200);
  const newCookie = login.response.headers.get("set-cookie").split(";")[0];
  assert.notEqual(newCookie, cookie);
  assert.equal(
    (await call(e, "/api/admin/settings", { cookie })).response.status,
    401,
  );
  cookie = newCookie;
  const logout = await call(e, "/api/admin/logout", { method: "POST", cookie });
  assert.equal(logout.response.status, 200);
  assert.match(logout.response.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal(
    (await call(e, "/api/admin/settings", { cookie })).response.status,
    401,
  );
  const again = await call(e, "/api/admin/login", {
    method: "POST",
    body: setupBody,
  });
  cookie = again.response.headers.get("set-cookie").split(";")[0];
  e.DB.raw
    .prepare("UPDATE admin_sessions SET expires_at = ?")
    .run(Date.now() - 1);
  assert.deepEqual((await call(e, "/api/admin/session", { cookie })).data, {
    authenticated: false,
    needsSetup: false,
  });
});

test("all writes reject missing/cross-site Origin; HTTPS cookies are Secure", async (t) => {
  const e = env();
  t.after(() => e.DB.close());
  const cookie = await signedIn(e, {
    origin: "https://images.example",
    requestOrigin: "https://images.example",
  });
  const login = await call(e, "/api/admin/login", {
    method: "POST",
    body: setupBody,
    origin: "https://images.example",
    requestOrigin: "https://images.example",
  });
  assert.match(login.response.headers.get("set-cookie"), /; Secure/);
  for (const [path, method] of [
    ["setup", "POST"],
    ["login", "POST"],
    ["logout", "POST"],
    ["settings", "PUT"],
  ]) {
    for (const origin of [null, "null", "https://evil.example"]) {
      const result = await call(e, "/api/admin/" + path, {
        method,
        cookie,
        body: {},
        origin,
      });
      assert.equal(result.response.status, 403, path + ":" + origin);
    }
  }
  const insecure = await call(e, "/api/admin/login", {
    method: "POST",
    body: setupBody,
    origin: "http://images.example",
    requestOrigin: "http://images.example",
  });
  assert.equal(insecure.response.status, 400);
});

test("encrypted credentials use fresh IVs and archived repository config serves old files", async (t) => {
  const e = env();
  t.after(() => e.DB.close());
  const cookie = await signedIn(e);
  assert.equal(
    (
      await call(e, "/api/admin/settings", {
        method: "PUT",
        cookie,
        body: settingsBody,
      })
    ).response.status,
    200,
  );
  const original = await loadConfig(e);
  const upload = {
    id: "old-file",
    path: "2026/01/02/old.png",
    name: "旧图片.png",
    size: 42,
    type: "image/png",
    configId: original.id,
    uploadIp: "203.0.113.25",
    createdAt: "2026-01-02T03:04:05.000Z",
  };
  await Promise.all([recordUpload(e, upload), recordUpload(e, upload)]);
  assert.equal(await totalFiles(e), 1);
  assert.equal(
    (
      await call(e, "/api/admin/settings", {
        method: "PUT",
        cookie,
        body: { ...settingsBody, token: "" },
      })
    ).response.status,
    200,
  );
  const repeated = await loadConfig(e);
  assert.notEqual(repeated.id, original.id);
  const encryptedRows = e.DB.raw
    .prepare("SELECT token_encrypted FROM storage_configs")
    .all();
  assert.notEqual(
    encryptedRows[0].token_encrypted,
    encryptedRows[1].token_encrypted,
  );
  const serialized = JSON.stringify({
    configs: encryptedRows,
    settings: e.DB.raw.prepare("SELECT * FROM site_settings").get(),
  });
  assert.doesNotMatch(serialized, /hf-sensitive-token/);
  const changed = {
    ...settingsBody,
    repo: "other-owner/new-repository",
    revision: "images",
    private: false,
    token: "hf-new-token",
  };
  assert.equal(
    (
      await call(e, "/api/admin/settings", {
        method: "PUT",
        cookie,
        body: changed,
      })
    ).response.status,
    200,
  );
  const current = await loadConfig(e),
    historic = await fileConfig(e, upload.path);
  assert.equal(current.repo, changed.repo);
  assert.equal(current.token, changed.token);
  assert.equal(historic.repo, original.repo);
  assert.equal(historic.token, original.token);
  assert.equal(historic.private, true);
  assert.equal(historic.revision, "main");
  assert.equal(await fileConfig(e, "missing.png"), null);
  const listing = await call(e, "/api/admin/files?page=1&pageSize=1", {
    cookie,
  });
  assert.deepEqual(listing.data, {
    files: [
      {
        id: upload.id,
        name: upload.name,
        size: 42,
        type: upload.type,
        path: upload.path,
        url: "http://localhost/file/" + upload.path,
        createdAt: upload.createdAt,
        uploadIp: upload.uploadIp,
      },
    ],
    total: 1,
    page: 1,
    pageSize: 1,
  });
  assert.deepEqual((await call(e, "/api/admin/stats", { cookie })).data, {
    totalFiles: 1,
    totalBytes: 42,
    todayFiles: 0,
    todayBytes: 0,
  });
  assert.equal(
    (await call(e, "/api/admin/files?page=2&pageSize=1", { cookie })).data.files
      .length,
    0,
  );
  await assert.rejects(
    recordUpload(e, { ...upload, id: "path-collision" }),
    /冲突/,
  );
  await assert.rejects(
    recordUpload(e, { ...upload, path: "other.png" }),
    /冲突/,
  );
  await assert.rejects(
    recordUpload(e, { ...upload, configId: current.id }),
    /冲突/,
  );
  assert.equal(await totalFiles(e), 1);
  await assert.rejects(
    loadConfig({
      ...e,
      ENCRYPTION_KEY: Buffer.alloc(32, 8).toString("base64"),
    }),
    /解密失败/,
  );
  e.DB.raw
    .prepare("UPDATE storage_configs SET token_encrypted = ? WHERE id = ?")
    .run("v1.broken.cipher", current.id);
  const corrupt = await call(e, "/api/admin/settings", { cookie });
  assert.equal(corrupt.response.status, 503);
  assert.doesNotMatch(JSON.stringify(corrupt.data), /hf-new-token|v1.broken/);
});

test("settings and pagination validation fail without changing current config", async (t) => {
  const e = env();
  t.after(() => e.DB.close());
  const cookie = await signedIn(e);
  assert.equal(
    (
      await call(e, "/api/admin/settings", {
        method: "PUT",
        cookie,
        body: { repo: "owner/images", revision: "main", private: true },
      })
    ).response.status,
    400,
  );
  await call(e, "/api/admin/settings", {
    method: "PUT",
    cookie,
    body: settingsBody,
  });
  const original = await loadConfig(e);
  for (const change of [
    { repo: "../bad" },
    { repo: "https://evil.example" },
    { revision: "../main" },
    { private: "false" },
    { token: null },
    { token: "hf token" },
  ]) {
    const result = await call(e, "/api/admin/settings", {
      method: "PUT",
      cookie,
      body: { ...settingsBody, ...change },
    });
    assert.equal(result.response.status, 400, JSON.stringify(change));
    assert.equal((await loadConfig(e)).id, original.id);
  }
  for (const query of [
    "page=0",
    "page=-1",
    "page=1.5",
    "page=1e2",
    "pageSize=101",
    "pageSize=0",
    "page=9007199254740993",
    "type=unknown",
    "sort=unknown",
    "q=" + "x".repeat(101),
  ])
    assert.equal(
      (await call(e, "/api/admin/files?" + query, { cookie })).response.status,
      400,
    );
  const large = await call(e, "/api/admin/settings", {
    method: "PUT",
    cookie,
    body: { ...settingsBody, token: "a".repeat(17000) },
  });
  assert.equal(large.response.status, 413);
  const malformed = await handleAdmin(
    new Request("http://localhost/api/admin/settings", {
      method: "PUT",
      headers: {
        Origin: "http://localhost",
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: "{",
    }),
    e,
  );
  assert.equal(malformed.status, 400);
  const response = await call(e, "/api/admin/settings", { cookie });
  assert.equal(response.response.headers.get("cache-control"), "no-store");
  assert.equal(
    response.response.headers.get("x-content-type-options"),
    "nosniff",
  );
});

test("admin file listing supports safe filename search and type filters", async (t) => {
  const e = env();
  t.after(() => e.DB.close());
  const cookie = await signedIn(e);
  await call(e, "/api/admin/settings", {
    method: "PUT",
    cookie,
    body: settingsBody,
  });
  const config = await loadConfig(e);
  for (const upload of [
    {
      id: "img-1",
      path: "2026/01/01/img.png",
      name: "Sunrise.PNG",
      size: 3,
      type: "image/png",
    },
    {
      id: "doc-1",
      path: "2026/01/02/notes.txt",
      name: "sunrise-notes.txt",
      size: 4,
      type: "text/plain",
    },
    {
      id: "img-2",
      path: "2026/01/03/other.png",
      name: "other.png",
      size: 5,
      type: "image/png",
    },
  ])
    await recordUpload(e, {
      ...upload,
      configId: config.id,
      uploadIp: "127.0.0.1",
    });
  let result = await call(
    e,
    "/api/admin/files?page=1&pageSize=20&q=%20SUNRISE%20",
    { cookie },
  );
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.data.files.map((file) => file.id).sort(), [
    "doc-1",
    "img-1",
  ]);
  result = await call(
    e,
    "/api/admin/files?page=1&pageSize=20&q=sunrise&type=files",
    { cookie },
  );
  assert.deepEqual(
    result.data.files.map((file) => file.id),
    ["doc-1"],
  );
  result = await call(e, "/api/admin/files?page=1&pageSize=20&type=images", {
    cookie,
  });
  assert.equal(result.data.total, 2);
});
