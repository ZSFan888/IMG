import test from "node:test";
import assert from "node:assert/strict";
import { uploadErrorMessage } from "../src/upload-errors.js";

test("direct upload errors use HTTP status without exposing upstream details", () => {
  for (const [status, stage, expected] of [
    [413, "api", /80 MB/],
    [429, "api", /频繁/],
    [401, "api", /凭据已过期/],
    [403, "api", /从本站重新打开/],
    [403, "storage", /存储上传授权失败/],
    [404, "api", /部署配置/],
    [502, "api", /上传失败，请稍后重试/],
  ]) {
    const error = Object.assign(new Error("hf_private-secret"), {
      status,
      stage,
    });
    const message = uploadErrorMessage(error);
    assert.match(message, expected);
    assert.doesNotMatch(message, /hf_private-secret/);
  }
  assert.match(
    uploadErrorMessage(new TypeError("Failed to fetch")),
    /网络连接失败/,
  );
  assert.match(
    uploadErrorMessage(new DOMException("Timed out", "TimeoutError")),
    /上传超时/,
  );
  assert.match(uploadErrorMessage(new Error("上传超时")), /上传超时/);
  assert.match(
    uploadErrorMessage(new Error("仓库未启用 LFS，请检查 .gitattributes"), 502),
    /检查 Hugging Face 仓库的 LFS 设置/,
  );
});
