import { test, expect } from "@playwright/test";

const initialSettings = {
  repo: "acme/images",
  revision: "main",
  private: true,
  hasToken: true,
};
const rows = {
  files: [
    {
      id: "file-1",
      name: "sunrise.png",
      size: 2048,
      type: "image/png",
      path: "images/sunrise.png",
      url: "/file/2026/01/sunrise.png",
      createdAt: "2026-01-02T03:04:05Z",
      uploadIp: "203.0.113.9",
    },
  ],
  total: 1,
  page: 1,
  pageSize: 20,
};

async function mockAdmin(page, options = {}) {
  let authenticated = Boolean(options.authenticated);
  let setup = Boolean(options.needsSetup);
  await page.route("**/api/admin/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const endpoint = url.pathname.split("/api/admin/")[1];
    if (endpoint === "session")
      return route.fulfill({ json: { authenticated, needsSetup: setup } });
    if (endpoint === "setup") {
      authenticated = true;
      setup = false;
      return route.fulfill({ status: 201, json: { ok: true } });
    }
    if (endpoint === "login") {
      authenticated = true;
      return route.fulfill({ json: { ok: true } });
    }
    if (endpoint === "logout") {
      authenticated = false;
      return route.fulfill({ json: {} });
    }
    if (endpoint === "settings")
      return route.fulfill({ json: initialSettings });
    if (endpoint === "stats")
      return route.fulfill({
        json: {
          totalFiles: 1,
          totalBytes: 2048,
          todayFiles: 1,
          todayBytes: 2048,
        },
      });
    if (endpoint === "files") {
      const query = url.searchParams.get("q")?.toLowerCase() || "";
      const type = url.searchParams.get("type") || "all";
      const files = rows.files.filter(
        (file) =>
          file.name.toLowerCase().includes(query) &&
          (type === "all" ||
            (type === "images"
              ? file.type.startsWith("image/")
              : !file.type.startsWith("image/"))),
      );
      return route.fulfill({ json: { ...rows, files, total: files.length } });
    }
    return route.fulfill({ json: {} });
  });
}

test.describe("admin dashboard", () => {
  test("shows first setup and validates password length", async ({ page }) => {
    await mockAdmin(page, { needsSetup: true });
    await page.goto("/admin");
    await expect(
      page.getByRole("heading", { name: "首次初始化" }),
    ).toBeVisible();
    await page.getByLabel("初始化口令").fill("setup-token");
    await page.getByLabel("用户名").fill("admin");
    await page.getByLabel("管理员密码").fill("short");
    await page.getByRole("button", { name: "创建管理员" }).click();
    await expect(page.getByRole("alert")).toContainText("至少");
  });

  test("renders settings, stats, file records and safe links", async ({
    page,
  }) => {
    await mockAdmin(page, { authenticated: true });
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "管理后台" })).toBeVisible();
    await expect(page.getByText("sunrise.png")).toBeVisible();
    await expect(page.getByText("203.0.113.9")).toBeVisible();
    await expect(page.getByRole("link", { name: /查看/ })).toHaveAttribute(
      "href",
      "/file/2026/01/sunrise.png",
    );
    await page.getByLabel("HF Token").fill("new-secret");
    await page.getByRole("button", { name: "保存配置" }).click();
    await expect(page.getByLabel("HF Token")).toHaveValue("");
  });

  test("returns to login after logout without storing a password", async ({
    page,
  }) => {
    await mockAdmin(page, { authenticated: true });
    await page.goto("/admin");
    await page.getByRole("button", { name: "退出登录" }).click();
    await expect(
      page.getByRole("heading", { name: "登录管理后台" }),
    ).toBeVisible();
    expect(await page.evaluate(() => Object.keys(localStorage))).not.toContain(
      "admin-password",
    );
  });

  test("filters file records from the admin dashboard", async ({ page }) => {
    await mockAdmin(page, { authenticated: true });
    await page.goto("/admin");
    await expect(page.getByText("sunrise.png")).toBeVisible();
    await page.getByLabel("搜索文件名").fill("missing");
    await expect(
      page.getByText("暂无文件记录，上传后的文件将在这里显示。"),
    ).toBeVisible();
    await page.getByRole("button", { name: "重置筛选" }).click();
    await expect(page.getByText("sunrise.png")).toBeVisible();
    await page.getByLabel("文件类型筛选").selectOption("files");
    await expect(
      page.getByText("暂无文件记录，上传后的文件将在这里显示。"),
    ).toBeVisible();
  });
});
