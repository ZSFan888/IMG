import { MAX_UPLOAD_MIB } from "../shared/upload-limits.js";

// Show actionable messages without displaying raw provider responses or secrets.
export function uploadErrorMessage(error, status = error?.status) {
  const text = String(error?.message || "");
  if (status === 413 || /单文件不得超过|文件超过|文件过大/i.test(text))
    return `上传请求被拒绝，文件可能超过当前服务的大小限制。本站单文件上限为 ${MAX_UPLOAD_MIB} MB。`;
  if (status === 502 && text.includes("仓库未启用 LFS"))
    return "当前存储不支持大文件上传，请检查 Hugging Face 仓库的 LFS 设置";
  if (status === 429 || /频繁|rate limit/i.test(text))
    return "上传过于频繁，请稍后重试";
  if (error?.name === "TimeoutError" || /timeout|超时/i.test(text))
    return "上传超时，请检查网络后重试";
  if (/network|网络|连接|failed to fetch|load failed/i.test(text))
    return "网络连接失败，请重试";
  if (status === 401 || /过期/i.test(text)) return "上传凭据已过期，请重试";
  if (status === 403 && error?.stage === "storage")
    return "存储上传授权失败，请重试；持续失败请检查存储权限";
  if (status === 403) return "上传请求被拒绝，请从本站重新打开页面后重试";
  if (status === 404) return "上传服务或存储地址不存在，请检查部署配置";
  return "上传失败，请稍后重试";
}
