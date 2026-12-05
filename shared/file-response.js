export function fileResponseHeaders(
  upstream,
  { mime, download, privateStorage },
) {
  const playable = !download && /^(audio|video)\//.test(mime);
  const headers = new Headers({
    "Content-Type": download ? "application/octet-stream" : mime,
    "Cache-Control": privateStorage
      ? "private, no-store"
      : "public, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": playable
      ? "default-src 'none'; media-src 'self'"
      : "default-src 'none'; sandbox",
  });
  if (download) headers.set("Content-Disposition", "attachment");
  for (const name of ["Accept-Ranges", "Content-Range", "Content-Length"]) {
    const value = upstream.headers.get(name);
    if (!value || upstream.headers.has("Content-Encoding")) continue;
    if (name === "Content-Length" && upstream.status === 416) continue;
    headers.set(name, value);
  }
  return headers;
}

export function downloadPage(path, method) {
  const fileUrl = "/file/" + path.split("/").map(encodeURIComponent).join("/");
  const extension = path.split(".").pop().toUpperCase();
  const body = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>下载文件 · IMG</title>
  <style>
    :root { color-scheme: light dark; font-family: Inter, system-ui, sans-serif; }
    body { display: grid; place-items: center; min-height: 100dvh; margin: 0; padding: 20px; box-sizing: border-box; background: #f7f9fc; color: #24334a; }
    main { box-sizing: border-box; width: min(100%, 420px); padding: 36px 24px; border: 1px solid #e6ebf2; border-radius: 20px; background: #fff; text-align: center; }
    img { display: block; margin: 0 auto 20px; border-radius: 12px; }
    h1 { font-size: 22px; margin: 0; }
    p { color: #65748a; font-size: 14px; margin: 10px 0 24px; }
    .button { display: inline-block; padding: 12px 24px; border-radius: 10px; background: #2463de; color: #fff; font-weight: 600; text-decoration: none; }
    .button:hover { background: #1d51ba; }
    @media (prefers-color-scheme: dark) {
      body { background: #101722; color: #e4ecf8; }
      main { background: #1b2636; border-color: #2c3c53; }
      p { color: #aebdd3; }
    }
  </style>
</head>
<body>
  <main>
    <a href="/" aria-label="IMG 首页"><img src="/img-logo.svg" width="48" height="48" alt=""></a>
    <h1>下载文件</h1>
    <p>${extension} 文件</p>
    <a class="button" href="${fileUrl}?download=1">下载</a>
  </main>
</body>
</html>`;
  return new Response(method === "HEAD" ? null : body, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}
