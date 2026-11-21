import { test, expect } from "@playwright/test";

const MAX = 50 * 1024 * 1024;
const png = (size = 68) =>
  Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.alloc(Math.max(0, size - 8)),
  ]);
const config = { configured: true, maxFileSize: MAX, requiresAuth: false };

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
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "轻松存储，自在分享。" }),
  ).toBeVisible();
  await expect(page.getByText("Hugging Face 已配置")).toBeVisible();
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
  test("Cloudflare direct-lfs uploads with site password but never sends it to storage", async ({
    page,
  }) => {
    await openApp(page);
    await page.route("**/api/config", (route) =>
      route.fulfill({
        json: { ...config, requiresAuth: true, uploadMode: "direct-lfs" },
      }),
    );
    await page.reload();
    await page.getByRole("button", { name: "上传设置" }).click();
    await page.getByLabel("上传访问口令").fill("site-secret");
    await page.getByRole("button", { name: "应用设置" }).click();
    let prepared = false,
      uploaded = false;
    await page.route("**/api/upload/prepare", (route) => {
      expect(route.request().headers().authorization).toBe(
        "Bearer site-secret",
      );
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
    await page.locator("input[type=file]").setInputFiles({
      name: "cloudflare.png",
      mimeType: "image/png",
      buffer: png(),
    });
    await expect(page.locator(".file-row").first()).toContainText("已完成");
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

  test("opens upload settings, focuses token field, closes on Escape and restores focus", async ({
    page,
  }) => {
    await openApp(page);
    const trigger = page.getByRole("button", { name: "上传设置" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "上传设置" });
    await expect(dialog).toBeVisible();
    await page.locator("#upload-token").focus();
    await expect(page.locator("#upload-token")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();
  });

  test("uploads a valid image and exposes URL and Markdown links", async ({
    page,
  }) => {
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
    const row = page.locator(".file-row").first();
    await expect(row).toContainText("sunrise.png");
    await expect(row.getByText("已完成")).toBeVisible();
    const link = row.locator("input[readonly]");
    await expect(link).toHaveValue(
      "http://127.0.0.1:4173/file/2025/01/02/upload-001.png",
    );
    await page.getByLabel("链接格式").selectOption("Markdown");
    await expect(link).toHaveValue(
      "![sunrise.png](http://127.0.0.1:4173/file/2025/01/02/upload-001.png)",
    );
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
      .dispatchEvent("drop", { dataTransfer: transfer });
    await expect(page.locator(".file-row").first()).toContainText("drop.png");
    await expect(page.locator(".file-row").first()).toContainText("已完成");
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
    const row = page.locator(".file-row").first();
    await expect(row).toContainText("上传失败");
    await row.getByRole("button", { name: "重试上传" }).click();
    await expect(row).toContainText("已完成");
    expect(attempts).toBe(2);
  });

  test("rejects files over 50 MiB on the client without calling upload API", async ({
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
    await expect(page.getByRole("status")).toContainText("超过 50 MB");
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
    const row = page.locator(".file-row").first();
    await expect(row).toContainText("historic.png");
    await expect(row.locator("input[readonly]")).toHaveValue(
      "http://127.0.0.1:4173/file/2024/12/31/old-1.png",
    );
  });

  test("has no horizontal overflow at 320, 390 and 1440 pixels", async ({
    page,
  }) => {
    await openApp(page);
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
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
    await page.screenshot({ path: ".tmp/IMG-390-dark.png", fullPage: true });
  });
});
