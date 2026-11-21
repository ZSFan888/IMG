// Show actionable messages without displaying raw provider responses or secrets.
export function uploadErrorMessage(error, status = error?.status) {
  const text = String(error?.message || "");
  if (status === 413 || /50 ?M(?:B|iB)|过大/i.test(text))
    return "文件超过 50 MB 上限";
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
