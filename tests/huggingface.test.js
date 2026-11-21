import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createHuggingFaceStorage } from "../server/huggingface.js";

test("Hugging Face adapter checks Dataset, commits with LFS-compatible SDK options, and proxies fixed URLs", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "img-hf-adapter-"));
  const file = path.join(dir, "tiny.bin");
  await writeFile(file, Buffer.from("tiny-image-bytes"));
  const calls = { repoChecks: [], create: [], upload: [], fetch: [] };
  const storage = createHuggingFaceStorage(
    {
      token: "hf-secret",
      repo: "owner/images",
      revision: "main",
      private: true,
    },
    {
      fetchImpl: async (input, init = {}) => {
        calls.fetch.push({ input: String(input), init });
        if (String(input).includes("/api/datasets/"))
          return new Response(null, { status: 200 });
        return new Response(Buffer.from("stored"), {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      },
      hub: {
        createRepo: async (options) => calls.create.push(options),
        uploadFile: async (options) => calls.upload.push(options),
      },
    },
  );
  try {
    await storage.upload({
      path: "2026/11/21/id.png",
      filePath: file,
      type: "image/png",
    });
    assert.equal(
      calls.create.length,
      0,
      "existing repository should not be recreated",
    );
    assert.equal(calls.upload.length, 1);
    assert.deepEqual(calls.upload[0].repo, {
      type: "dataset",
      name: "owner/images",
    });
    assert.equal(calls.upload[0].accessToken, "hf-secret");
    assert.equal(calls.upload[0].branch, "main");
    assert.equal(calls.upload[0].useXet, false);
    assert.equal(calls.upload[0].file.path, "2026/11/21/id.png");
    const response = await storage.read("2026/11/21/id.png");
    assert.equal(response.status, 200);
    assert.match(
      calls.fetch.at(-1).input,
      /^https:\/\/huggingface\.co\/datasets\/owner\/images\/resolve\/main\/2026\/11\/21\/id\.png$/,
    );
    assert.equal(
      calls.fetch.at(-1).init.headers.Authorization,
      "Bearer hf-secret",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Hugging Face adapter creates missing Dataset once and accepts an idempotent conflict", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "img-hf-adapter-"));
  const file = path.join(dir, "tiny.bin");
  await writeFile(file, Buffer.from("tiny-image-bytes"));
  let checked = 0,
    created = 0;
  try {
    const storage = createHuggingFaceStorage(
      {
        token: "hf-secret",
        repo: "owner/images",
        revision: "main",
        private: false,
      },
      {
        fetchImpl: async (input) => {
          checked++;
          return new Response(null, { status: 404 });
        },
        hub: {
          createRepo: async () => {
            created++;
            throw Object.assign(new Error("Already exists"), {
              statusCode: 409,
            });
          },
          uploadFile: async () => {},
        },
      },
    );
    await storage.upload({ path: "x.png", filePath: file, type: "image/png" });
    await storage.upload({ path: "y.png", filePath: file, type: "image/png" });
    assert.equal(checked, 1);
    assert.equal(created, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
