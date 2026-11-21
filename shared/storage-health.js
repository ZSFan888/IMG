// Read-only probe of the exact Dataset branch; never creates a repository.
export async function checkStorage(config, configured, fetcher = fetch) {
  if (!configured)
    return { status: "unconfigured", message: "文件存储尚未配置。" };
  try {
    const response = await fetcher(
      `https://huggingface.co/api/datasets/${config.repo}/revision/${encodeURIComponent(config.revision)}`,
      {
        headers: { Authorization: `Bearer ${config.token}` },
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
      },
    );
    await response.body?.cancel();
    if (response.status === 200) return { status: "connected", message: "" };
    return {
      status: "error",
      message:
        response.status === 404
          ? "存储仓库或分支尚未就绪。新仓库可尝试上传首个文件；已有仓库请检查仓库和分支设置。"
          : "暂时无法访问存储，请检查访问权限或稍后重试。",
    };
  } catch {
    return { status: "error", message: "存储连接超时或网络异常，请稍后重试。" };
  }
}
