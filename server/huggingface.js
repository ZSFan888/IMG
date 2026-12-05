import { createRepo, uploadFile } from "@huggingface/hub";
import { openAsBlob } from "node:fs";

// The Hub SDK performs preupload -> LFS batch/storage -> commit, as in
// MarSeventh/CloudFlare-ImgBed/functions/utils/storage/huggingfaceAPI.js.
export function createHuggingFaceStorage(
  config,
  { fetchImpl = fetch, hub = { createRepo, uploadFile } } = {},
) {
  const repo = { type: "dataset", name: config.repo };
  let ready;
  async function ensureRepo(signal) {
    if (!ready)
      ready = (async () => {
        const info = await fetchImpl(
          "https://huggingface.co/api/datasets/" + config.repo,
          { headers: { Authorization: "Bearer " + config.token }, signal },
        );
        if (info.ok) {
          await info.body?.cancel();
          return;
        }
        const status = info.status;
        await info.body?.cancel();
        if (status !== 404) throw new Error("Cannot access dataset");
        try {
          await hub.createRepo({
            repo,
            accessToken: config.token,
            private: config.private,
            fetch: (input, init = {}) =>
              fetchImpl(input, { ...init, signal: init.signal ?? signal }),
          });
        } catch (error) {
          if (error.statusCode !== 409 && error.status !== 409) throw error;
        }
      })().catch((error) => {
        ready = undefined;
        throw error;
      });
    await ready;
  }
  return {
    async upload({ path, filePath, type, signal }) {
      await ensureRepo(signal);
      await hub.uploadFile({
        repo,
        accessToken: config.token,
        file: { path, content: await openAsBlob(filePath, { type }) },
        commitTitle: "Upload image",
        branch: config.revision,
        useXet: false,
        abortSignal: signal,
        fetch: (input, init = {}) =>
          fetchImpl(input, { ...init, signal: init.signal ?? signal }),
      });
    },
    async read(path, { method = "GET", range, signal } = {}) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      // Only this fixed dataset origin is reachable; never accept a caller URL.
      const url =
        "https://huggingface.co/datasets/" +
        config.repo +
        "/resolve/" +
        encodeURIComponent(config.revision) +
        "/" +
        encoded;
      return fetchImpl(url, {
        method,
        headers: {
          Authorization: "Bearer " + config.token,
          "Accept-Encoding": "identity",
          ...(range ? { Range: range } : {}),
        },
        signal,
        redirect: "follow",
      });
    },
  };
}
