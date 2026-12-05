import { test, expect } from "@playwright/test";

const MAX = 80 * 1024 * 1024;
const png = (size = 68) =>
  Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.alloc(Math.max(0, size - 8)),
  ]);
const config = { configured: true, maxFileSize: MAX };

// Playwright enforces a 50 MiB in-memory buffer cap; DataTransfer below creates the boundary file in-page.

async function mockConfig(page) {
  await page.route("**/api/config", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(config),
    }),
  );
}

async function openApp(page, initScript) {
  if (initScript) await page.addInitScript(initScript);
  await mockConfig(page);
  await page.route("**/api/stats", (route) =>
    route.fulfill({ json: { fileCount: 28, visitorIp: "2001:db8::2" } }),
  );
  await page.route("**/file/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pZ8AAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  );
  await page.route("**/api/health", (route) =>
    route.fulfill({ json: { status: "connected", message: "" } }),
  );
  await page.goto("/");
  await expect(page.getByRole("button", { name: "选择文件" })).toBeEnabled();
}

async function mockUpload(page, handler) {
  await page.route("**/api/upload", async (route) => handler(route));
}

function successPayload(name = "sunrise.png") {
  return {
    id: "upload-001",
    name,
    size: 68,
    type: "image/png",
    path: "images/2025/01/02/upload-001.png",
    url: "/file/2025/01/02/upload-001.png",
    createdAt: "2025-01-02T03:04:05.000Z",
  };
}

test.describe("IMG image hosting UI", () => {
  test("uploads a document and exposes all download link formats on the homepage", async ({
    page,
  }) => {
    await openApp(page);
    await expect(page.locator("footer")).toHaveCount(0);
    await expect(page.locator("header a[href*='huggingface']")).toHaveCount(0);
    await expect(page.locator(".storage-badge")).toHaveText("服务已连接");
    await expect(page.locator("input[type=file]")).not.toHaveAttribute(
      "accept",
    );
    await mockUpload(page, (route) =>
      route.fulfill({
        status: 201,
        json: {
          ...successPayload("notes.txt"),
          type: "application/octet-stream",
          url: "/file/2025/01/02/upload-001.txt",
        },
      }),
    );
    await page.locator("input[type=file]").setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("hello"),
    });
    const row = page.locator(".current-uploads .file-row").first();
    await expect(row.locator(".link-field")).toHaveCount(4);
    await expect(row).toBeVisible();
    await expect(row.locator(".thumbnail img")).toHaveCount(0);
    await expect(
      row.getByRole("button", { name: "预览 notes.txt" }),
    ).toHaveCount(0);
    await expect(
      row.getByRole("link", { name: "打开下载页 notes.txt" }),
    ).toHaveAttribute("href", "/file/2025/01/02/upload-001.txt");
    await expect(row.locator(".link-value").nth(1)).toHaveText(
      "[notes.txt](http://127.0.0.1:4173/file/2025/01/02/upload-001.txt)",
    );
    await expect(row.locator(".link-value").nth(2)).toHaveText(
      '<a href="http://127.0.0.1:4173/file/2025/01/02/upload-001.txt">notes.txt</a>',
    );
    await expect(row.locator(".link-value").nth(3)).toHaveText(
      "[url]http://127.0.0.1:4173/file/2025/01/02/upload-001.txt[/url]",
    );
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.screenshot({
      path: ".tmp/IMG-results-desktop.png",
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "切换深色模式" }).click();
    await expect(page.locator("html")).toHaveCSS(
      "background-color",
      "rgb(16, 23, 34)",
    );
    await page.screenshot({
      path: ".tmp/IMG-results-mobile.png",
      fullPage: true,
    });
    await page.reload();
    await expect(page.locator(".current-uploads")).toHaveCount(0);
    await page.getByRole("button", { name: "历史记录", exact: true }).click();
    const historyRow = page.locator(".history-dialog .file-row");
    await expect(historyRow).toHaveCount(1);
    await expect(historyRow).not.toHaveAttribute("open");
    await historyRow.locator("summary").click();
    await expect(historyRow.locator(".link-field").first()).toBeVisible();
  });

  test("checks storage, shows errors and retries without blocking first uploads", async ({
    page,
  }) => {
    await openApp(page);
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    let checks = 0;
    await page.route("**/api/health", async (route) => {
      checks++;
      if (checks === 1) {
        await pending;
        return route.fulfill({
          json: { status: "error", message: "存储仓库或分支尚未就绪。" },
        });
      }
      return route.fulfill({ json: { status: "connected", message: "" } });
    });
    await page.reload();
    await expect(page.locator(".storage-badge")).toHaveText("连接中…");
    await expect(page.getByRole("button", { name: "选择文件" })).toBeEnabled();
    release();
    await expect(page.locator(".storage-badge")).toHaveText("连接异常");
    await expect(page.getByRole("alert")).toContainText("仓库或分支");
    await expect(page.getByRole("button", { name: "选择文件" })).toBeEnabled();
    await page.getByRole("button", { name: "重试连接检查" }).click();
    await expect(page.locator(".storage-badge")).toHaveText("服务已连接");
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(checks).toBe(2);
  });

  test("shows current progress and queue, cancels active upload and continues", async ({
    page,
  }) => {
    await openApp(page);
    let firstRequest;
    await mockUpload(page, (route) => {
      if (
        route
          .request()
          .postDataBuffer()
          .includes(Buffer.from('name="file"; filename="first.png"'))
      ) {
        firstRequest = route;
        return;
      }
      return route.fulfill({ status: 201, json: successPayload("second.png") });
    });
    await page.locator("input[type=file]").setInputFiles([
      { name: "first.png", mimeType: "image/png", buffer: png() },
      { name: "second.png", mimeType: "image/png", buffer: png() },
    ]);
    const rows = page.locator(".current-uploads .file-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.first().getByRole("progressbar")).toBeVisible();
    await expect(rows.last()).toContainText("等待上传");
    await expect.poll(() => !!firstRequest).toBe(true);
    await rows
      .first()
      .getByRole("button", { name: "取消上传 first.png" })
      .click();
    await firstRequest.abort().catch(() => {});
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("second.png");
    await expect(rows.first().locator(".link-field")).toHaveCount(4);
    await expect(rows.first().locator(".link-field").first()).toBeVisible();
    await expect(page.locator(".session-count")).toHaveText("1 / 1 已完成");
  });
  test("Cloudflare direct-lfs uploads anonymously", async ({ page }) => {
    await openApp(page);
    await page.route("**/api/config", (route) =>
      route.fulfill({
        json: { ...config, uploadMode: "direct-lfs" },
      }),
    );
    await page.reload();
    await expect(page.getByRole("button", { name: "选择文件" })).toBeEnabled();
    await expect(page.locator(".site-stats")).toContainText("28 个文件");
    await expect(page.locator(".site-stats")).toContainText("2001:db8::2");
    let prepared = false,
      uploaded = false;
    await page.route("**/api/upload/prepare", (route) => {
      expect(route.request().headers().authorization).toBeUndefined();
      expect(route.request().postDataJSON().sha256).toMatch(/^[a-f0-9]{64}$/);
      prepared = true;
      return route.fulfill({
        json: {
          ticket: "ticket",
          mode: "lfs",
          uploadAction: { href: "https://lfs.example/put", header: {} },
        },
      });
    });
    await page.route("https://lfs.example/put", (route) => {
      expect(route.request().headers().authorization).toBeUndefined();
      uploaded = true;
      return route.fulfill({
        status: 200,
        headers: { "Access-Control-Allow-Origin": "*" },
        body: "",
      });
    });
    await page.route("**/api/upload/commit", (route) =>
      route.fulfill({ status: 201, json: successPayload("cloudflare.png") }),
    );
    await page.route("**/api/stats", (route) =>
      route.fulfill({ json: { fileCount: 29, visitorIp: "2001:db8::2" } }),
    );
    await page.locator("input[type=file]").setInputFiles({
      name: "cloudflare.png",
      mimeType: "image/png",
      buffer: png(),
    });
    await expect(page.locator(".current-uploads .link-field")).toHaveCount(4);
    await expect(page.locator(".site-stats")).toContainText("29 个文件");
    expect(prepared && uploaded).toBe(true);
  });

  test("toggles light/dark themes and persists the selected theme", async ({
    page,
  }) => {
    await openApp(page);
    const themeButton = page.getByRole("button", { name: "切换深色模式" });
    await themeButton.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(
      page.getByRole("button", { name: "切换浅色模式" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "切换浅色模式" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("img-theme")))
      .toBe("light");
  });

  test("shows all link formats and copies each with an inline checkmark", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openApp(page);
    await mockUpload(page, async (route) =>
      route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify(successPayload()),
      }),
    );
    await page.locator("input[type=file]").setInputFiles({
      name: "sunrise.png",
      mimeType: "image/png",
      buffer: png(),
    });
    const row = page.locator(".current-uploads .file-row").first();
    await expect(row).toContainText("sunrise.png");
    await expect(row).toBeVisible();
    const url = "http://127.0.0.1:4173/file/2025/01/02/upload-001.png";
    const expected = {
      URL: url,
      Markdown: `![sunrise.png](${url})`,
      HTML: `<img src="${url}" alt="sunrise.png" />`,
      BBCode: `[img]${url}[/img]`,
    };
    await expect(row.locator(".link-field")).toHaveCount(4);
    for (const [format, text] of Object.entries(expected)) {
      await expect(
        row.getByRole("button", { name: `sunrise.png · ${format} · 复制链接` }),
      ).toContainText(text);
    }
    for (const [format, text] of Object.entries(expected)) {
      const link = row.getByRole("button", {
        name: new RegExp(`sunrise.png · ${format} ·`),
      });
      await link.click();
      await expect(link.locator(".link-confirmation")).toHaveText("已复制");
      await expect(link.locator("path")).toHaveCSS(
        "animation-name",
        "draw-check",
      );
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        text,
      );
      await expect(link.locator(".link-value")).toBeHidden();
    }
    await expect(row.locator(".link-value").last()).toBeVisible();
    await expect(page.locator(".notice")).toBeEmpty();
  });

  test("uploads a dropped image", async ({ page }) => {
    await openApp(page);
    await mockUpload(page, async (route) =>
      route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify(successPayload("drop.png")),
      }),
    );
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(
        new File(
          [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])],
          "drop.png",
          { type: "image/png" },
        ),
      );
      return data;
    });
    await page
      .locator(".upload-panel")
      .dispatchEvent("dragover", { dataTransfer: transfer });
    await expect(page.locator(".upload-panel")).toHaveClass(/dragging/);
    await expect(page.locator(".upload-guide")).toHaveText("松开即可上传");
    await page
      .locator(".upload-panel")
      .dispatchEvent("drop", { dataTransfer: transfer });
    await expect(page.locator(".upload-panel")).not.toHaveClass(/dragging/);
    await expect(
      page.locator(".current-uploads .file-row").first(),
    ).toContainText("drop.png");
    await expect(page.locator(".current-uploads .link-field")).toHaveCount(4);
  });

  test("shows failure and retries the upload successfully", async ({
    page,
  }) => {
    await openApp(page);
    let attempts = 0;
    await mockUpload(page, async (route) => {
      attempts += 1;
      if (attempts === 1)
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "temporary failure" }),
        });
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify(successPayload("retry.png")),
      });
    });
    await page.locator("input[type=file]").setInputFiles({
      name: "retry.png",
      mimeType: "image/png",
      buffer: png(),
    });
    const row = page.locator(".current-uploads .file-row").first();
    await expect(row).toContainText("上传失败");
    await expect(row).toContainText("上传失败，请稍后重试");
    await row.getByRole("button", { name: "重试上传" }).click();
    await expect(row.locator(".link-field")).toHaveCount(4);
    expect(attempts).toBe(2);
  });

  test("clears completed uploads from the current queue while keeping history", async ({
    page,
  }) => {
    await openApp(page);
    await mockUpload(page, (route) =>
      route.fulfill({ status: 201, json: successPayload("clear.png") }),
    );
    await page.locator("input[type=file]").setInputFiles({
      name: "clear.png",
      mimeType: "image/png",
      buffer: png(),
    });
    await expect(page.locator(".current-uploads .file-row")).toHaveCount(1);
    await page.getByRole("button", { name: "清除已完成" }).click();
    await expect(page.locator(".current-uploads")).toHaveCount(0);
    await page.getByRole("button", { name: "历史记录", exact: true }).click();
    await expect(page.locator(".history-dialog .file-row")).toHaveCount(1);
  });

  test("batch retries failed items once and cancels queued files without starting them", async ({
    page,
  }) => {
    await openApp(page);
    let attempts = 0;
    let activeRequest;
    await mockUpload(page, (route) => {
      attempts++;
      if (attempts <= 2)
        return route.fulfill({ status: 500, json: { error: "temporary" } });
      if (attempts === 3) {
        activeRequest = route;
        return;
      }
      return route.fulfill({ status: 201, json: successPayload() });
    });
    await page.locator("input[type=file]").setInputFiles([
      { name: "first.png", mimeType: "image/png", buffer: png() },
      { name: "second.png", mimeType: "image/png", buffer: png() },
    ]);
    const rows = page.locator(".current-uploads .file-row");
    await expect(
      page.locator(".current-uploads .file-status.error"),
    ).toHaveCount(2);
    await page.getByRole("button", { name: "重试失败项", exact: true }).click();
    await expect.poll(() => !!activeRequest).toBe(true);
    await expect(rows.first().getByRole("progressbar")).toBeVisible();
    await expect(rows.last()).toContainText("等待上传");
    await page.setViewportSize({ width: 320, height: 900 });
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    await page.screenshot({ path: ".tmp/IMG-queue-320.png", fullPage: true });
    await page.getByRole("button", { name: "取消未完成", exact: true }).click();
    await activeRequest.abort().catch(() => {});
    await expect(rows).toHaveCount(0);
    expect(attempts).toBe(3);
    // A new batch must still start after cancellation.
    await page.locator("input[type=file]").setInputFiles({
      name: "next.png",
      mimeType: "image/png",
      buffer: png(),
    });
    await expect(rows.first().locator(".link-field")).toHaveCount(4);
    expect(attempts).toBe(4);
  });

  test("direct upload shows rate limits without leaking provider errors", async ({
    page,
  }) => {
    await openApp(page);
    await page.route("**/api/config", (route) =>
      route.fulfill({ json: { ...config, uploadMode: "direct-lfs" } }),
    );
    await page.route("**/api/upload/prepare", (route) =>
      route.fulfill({
        status: 429,
        json: { error: "private-provider-detail" },
      }),
    );
    await page.reload();
    await expect(page.getByRole("button", { name: "选择文件" })).toBeEnabled();
    await page.locator("input[type=file]").setInputFiles({
      name: "limited.png",
      mimeType: "image/png",
      buffer: png(),
    });
    const row = page.locator(".current-uploads .file-row");
    await expect(row).toContainText("上传过于频繁，请稍后重试");
    await expect(row).not.toContainText("private-provider-detail");
  });

  test("searches local history by filename and combines file type filters", async ({
    page,
  }) => {
    await page.addInitScript(
      (history) => localStorage.setItem("img-history", JSON.stringify(history)),
      [
        { ...successPayload("Sunrise.PNG"), id: "search-image" },
        {
          ...successPayload("sunrise-notes.txt"),
          id: "search-file",
          url: "/file/2025/01/02/notes.txt",
          type: "application/octet-stream",
        },
        { ...successPayload("other.png"), id: "other-image" },
      ],
    );
    await openApp(page);
    await page.getByRole("button", { name: "历史记录", exact: true }).click();
    const rows = page.locator(".history-dialog .file-row");
    await expect(rows).toHaveCount(3);
    await page
      .getByRole("searchbox", { name: "搜索历史文件名" })
      .fill(" SUNRISE ");
    await expect(rows).toHaveCount(2);
    await page
      .getByRole("combobox", { name: "历史文件类型" })
      .selectOption("files");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("sunrise-notes.txt");
    await page
      .getByRole("combobox", { name: "历史文件类型" })
      .selectOption("images");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Sunrise.PNG");
    await expect(rows.first()).not.toHaveAttribute("open");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: ".tmp/IMG-history-search-mobile.png",
      fullPage: true,
    });
    await page
      .getByRole("searchbox", { name: "搜索历史文件名" })
      .fill("missing");
    await expect(
      page.getByText("没有匹配的文件", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "重置筛选", exact: true }).click();
    await expect(rows).toHaveCount(3);
    expect(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem("img-history")).length,
      ),
    ).toBe(3);
    await page.getByRole("searchbox", { name: "搜索历史文件名" }).fill("notes");
    await page.getByRole("button", { name: "清空本地上传记录" }).click();
    await expect(
      page.getByText("还没有上传文件", { exact: true }),
    ).toBeVisible();
    await expect(rows).toHaveCount(0);
  });

  test("rejects files over 80 MiB on the client without calling upload API", async ({
    page,
  }) => {
    await openApp(page);
    let uploads = 0;
    await mockUpload(page, async (route) => {
      uploads += 1;
      await route.continue();
    });
    await page.locator("input[type=file]").evaluate((input, max) => {
      const dt = new DataTransfer();
      dt.items.add(
        new File([new Uint8Array(max + 1)], "too-large.png", {
          type: "image/png",
        }),
      );
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, MAX);
    await expect(page.locator(".notice")).toContainText("超过 80 MB");
    await expect(page.locator(".file-row")).toHaveCount(0);
    expect(uploads).toBe(0);
  });

  test("loads valid local history and keeps strict /file/YYYY/MM/DD path", async ({
    page,
  }) => {
    const history = [
      {
        id: "old-1",
        name: "historic.png",
        size: 68,
        type: "image/png",
        url: "/file/2024/12/31/old-1.png",
        path: "images/2024/12/31/old-1.png",
        createdAt: "2024-12-31T00:00:00.000Z",
      },
    ];
    await page.addInitScript(
      (value) => localStorage.setItem("img-history", JSON.stringify(value)),
      history,
    );
    await openApp(page);
    const row = page.locator(".history-dialog .file-row").first();
    await expect(row).toContainText("historic.png");
    const historyDialog = page.getByRole("dialog", { name: /历史记录/ });
    await expect(page.locator("main .file-row")).toHaveCount(0);
    await expect(row).toBeHidden();
    await page.getByRole("button", { name: "历史记录", exact: true }).click();
    await expect(historyDialog).toBeVisible();
    await expect(row).not.toHaveAttribute("open");
    await expect(row.locator(".link-value").first()).toBeHidden();
    await expect(row.locator(".remove")).toBeHidden();
    await row.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(row).toHaveAttribute("open");
    await expect(row.locator(".link-value").first()).toBeVisible();
    await expect(row.locator(".link-value").first()).toHaveText(
      "http://127.0.0.1:4173/file/2024/12/31/old-1.png",
    );
    await row.getByRole("button", { name: "预览 historic.png" }).click();
    await expect(page.getByRole("dialog", { name: "图片预览" })).toBeVisible();
    await page.getByRole("button", { name: "关闭预览" }).click();
    await row.locator("summary").click();
    await expect(row.locator(".link-value").first()).toBeHidden();
    await page.getByRole("button", { name: "关闭历史记录" }).click();
    await expect(historyDialog).toBeHidden();
    await expect(
      page.getByRole("button", { name: "历史记录", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(historyDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(historyDialog).toBeHidden();
  });

  test("has no horizontal overflow at 320, 390 and 1440 pixels", async ({
    page,
  }) => {
    await openApp(page, () =>
      localStorage.setItem(
        "img-history",
        JSON.stringify([
          {
            id: "wide",
            name: "long-" + "x".repeat(200) + ".png",
            size: 68,
            url: "/file/2025/01/02/" + "x".repeat(128) + ".png",
          },
        ]),
      ),
    );
    await expect(page.locator(".link-field")).toHaveCount(4);
    await page.getByRole("button", { name: "历史记录", exact: true }).click();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator(".file-row summary").click();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              document.documentElement.scrollWidth <= window.innerWidth &&
              document.querySelector(".history-dialog").scrollWidth <=
                document.querySelector(".history-dialog").clientWidth,
          ),
        )
        .toBe(true);
      await page.locator(".file-row summary").click();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              document.documentElement.scrollWidth <= window.innerWidth &&
              document.querySelector(".history-dialog").scrollWidth <=
                document.querySelector(".history-dialog").clientWidth,
          ),
        )
        .toBe(true);
    }
  });

  test("captures the requested light desktop and dark mobile screenshots", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page);
    await page.screenshot({ path: ".tmp/IMG-1440-light.png", fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "切换深色模式" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator("html")).toHaveCSS(
      "background-color",
      "rgb(16, 23, 34)",
    );
    await page.screenshot({ path: ".tmp/IMG-390-dark.png", fullPage: true });
  });
});
