const REPOSITORY_METADATA = new Set([
  "README.md",
  ".gitattributes",
  ".gitignore",
  ".huggingface",
]);

export function createFileCounter(fetcher = fetch) {
  let cached;
  let generation = 0;

  async function count({ repo, revision, token }) {
    const tree = new URL(
      `https://huggingface.co/api/datasets/${repo}/tree/${encodeURIComponent(revision)}`,
    );
    const signal = AbortSignal.timeout(8000);
    const visited = new Set();
    let next = new URL("?recursive=true&expand=false", tree);
    let total = 0;
    while (next) {
      if (
        next.origin !== tree.origin ||
        next.pathname !== tree.pathname ||
        next.username ||
        next.password ||
        visited.has(next.href) ||
        visited.size >= 45
      ) {
        throw new Error("Invalid or too long Hugging Face pagination");
      }
      visited.add(next.href);
      const response = await fetcher(next.href, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        redirect: "manual",
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Cannot list stored files");
      }
      const entries = await response.json();
      if (!Array.isArray(entries)) throw new Error("Invalid Hugging Face tree");
      for (const item of entries) {
        if (
          item?.type === "file" &&
          typeof item.path === "string" &&
          !REPOSITORY_METADATA.has(item.path)
        )
          total++;
      }
      const link = response.headers
        .get("Link")
        ?.match(/<([^>]+)>\s*;\s*rel="?next"?(?=\s*[,;]|\s*$)/i);
      next = link ? new URL(link[1], next) : null;
    }
    return total;
  }

  return {
    async read(config) {
      const key = `${config.repo}\0${config.revision}`;
      if (cached?.key === key && cached.until > Date.now()) return cached.total;
      const version = generation;
      const total = await count(config).catch(() => null);
      // Cache only values; Cloudflare cannot share an in-flight fetch across requests.
      if (version === generation) {
        if (total === null && cached?.key === key && cached.until > Date.now())
          return cached.total;
        cached = {
          key,
          total,
          until: Date.now() + (total === null ? 5000 : 30000),
        };
      }
      return total;
    },
    invalidate() {
      ++generation;
      cached = undefined;
    },
  };
}
