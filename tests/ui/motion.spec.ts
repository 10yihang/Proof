import { test, expect, type Locator } from "@playwright/test";

async function presentation(surface: Locator) {
  return surface.evaluate((element) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return {
      scale: style.scale,
      transition: style.transitionDuration,
      animations: element.getAnimations().length,
      centerX: box.x + box.width / 2,
      centerY: box.y + box.height / 2,
      viewportX: innerWidth / 2,
      viewportY: innerHeight / 2,
      background: style.backgroundColor,
      blur: style.backdropFilter,
    };
  });
}

for (const width of [1440, 1024]) {
  test(`在 ${width}px 窗口快速切页时，正文使用短入场动效`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/?demo=1");
    await expect(page.locator(".diff-panel")).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Worktree" });
    for (const view of ["commit", "history", "files", "changes"]) {
      const tab = nav.locator(`[data-workspace-view="${view}"]`);
      await tab.click();
      await expect(tab).toHaveAttribute("aria-current", "page");
      const panel = page.locator(".workspace-page:not([hidden])");
      await expect(
        panel.locator(":scope > :not(.workspace-pending)").first(),
      ).toBeVisible();
      await expect(panel).toHaveCSS("animation-name", /^workspace-enter/);
      await expect(panel).toHaveCSS("animation-duration", "0.34s");
      await expect(panel).toHaveCSS(
        "--page-offset",
        view === "changes" ? "-22px 0" : "22px 0",
      );
    }
  });
}

test("首次打开 History 在模块就绪后直接显示内容", async ({ page }) => {
  await page.route("**/src/components/RepositoryView.tsx*", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body:
        (await response.text()) + "\nperformance.mark('history-module-ready');",
    });
  });
  await page.goto("/?demo=1");
  await page.getByRole("tab", { name: "History", exact: true }).click();
  const panel = page.locator(".history-page:not([hidden])");
  const delay = await panel.evaluate(
    (el) =>
      new Promise<number>((resolve) => {
        const check = () => {
          if (!el.querySelector(".repository-view"))
            return requestAnimationFrame(check);
          resolve(
            performance.now() -
              performance.getEntriesByName("history-module-ready")[0].startTime,
          );
        };
        check();
      }),
  );
  expect(delay).toBeLessThan(200);
});

test("a failed History load leaves Local changes usable", async ({ page }) => {
  let failHistory!: () => void;
  const historyModule = new Promise<void>((resolve) => {
    failHistory = resolve;
  });
  await page.route("**/src/components/RepositoryView.tsx*", async (route) => {
    await historyModule;
    await route.abort();
  });

  try {
    await page.goto("/?demo=1");
    const historyTab = page.getByRole("tab", { name: "History", exact: true });
    const changesTab = page.getByRole("tab", { name: /^本地变更/ });
    const history = page.locator(".history-page");
    const changes = page.locator(".changes-page .diff-panel");
    await expect(changes).toBeVisible();
    await historyTab.click();
    await expect(history.locator(".workspace-pending")).toBeVisible();
    await changesTab.click();
    await expect(changes).toBeVisible();

    failHistory();
    await expect(history).toContainText("无法显示此页面。");
    await expect(changes).toBeVisible();
    await historyTab.click();
    await expect(history.getByRole("alert")).toBeVisible();
    await changesTab.click();
    await expect(changes).toBeVisible();
  } finally {
    failHistory();
  }
});

test("press feedback starts before activation and cancelling a press keeps the workspace open", async ({
  page,
}) => {
  await page.goto("/?demo=1");
  await expect(page.locator(".diff-panel")).toBeVisible();
  const settings = page.getByRole("button", { name: "设置", exact: true });
  const box = (await settings.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect
    .poll(async () => Number((await presentation(settings)).scale))
    .toBeLessThan(1);
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  await expect(dialog).toBeHidden();
  await page.mouse.move(box.x - 60, box.y + box.height + 60);
  await page.mouse.up();
  await expect(dialog).toBeHidden();

  await settings.click();
  await expect(dialog).toBeVisible();
  await expect.poll(async () => (await presentation(dialog)).scale).toBe("1");
  const position = await presentation(dialog);
  expect(position.centerX).toBeCloseTo(position.viewportX, 0);
  expect(position.centerY).toBeCloseTo(position.viewportY, 0);
  await page.screenshot({ path: ".artifacts/ui-polish/settings-light.png" });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(settings).toBeFocused();
  await settings.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "深色", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({ path: ".artifacts/ui-polish/settings-dark.png" });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("tab", { name: /^本地变更/ }).click();
  await expect(page.locator(".monaco-editor .view-lines")).toContainText(
    "validateRequest",
  );
  await page.mouse.move(800, 20);
  await page.screenshot({ path: ".artifacts/ui-polish/changes-dark.png" });
});

test("指针打开设置时弹窗从远处进入并回弹到原尺寸", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?demo=1");
  await expect(page.locator(".diff-scroll .view-line").first()).toBeVisible();
  await page.evaluate(() => {
    document.addEventListener("transitionstart", (event) => {
      if (
        event.propertyName !== "scale" ||
        !(event.target instanceof Element) ||
        !event.target.matches(".proof-dialog")
      )
        return;
      const animation = event.target
        .getAnimations()
        .find(
          (a) => a instanceof CSSTransition && a.transitionProperty === "scale",
        );
      if (animation) animation.pause();
    });
  });
  await page.locator("#settings-toggle").click();
  const dialog = page.locator(".proof-dialog");
  await expect
    .poll(() =>
      dialog.evaluate((el) =>
        el.getAnimations().some((a) => a.playState === "paused"),
      ),
    )
    .toBe(true);
  const values = await dialog.evaluate((el) => {
    const scale = el.getAnimations().find((a) => a.playState === "paused")!;
    const duration = Number(scale.effect!.getTiming().duration);
    return [0, 0.47, 1].map((progress) => {
      scale.currentTime = duration * progress;
      return Number(getComputedStyle(el).scale);
    });
  });
  expect(values[0]).toBeLessThan(0.95);
  expect(values[1]).toBeGreaterThan(1);
  expect(values[2]).toBe(1);
});

test("keyboard navigation aligns the sidebar and opens dialogs immediately", async ({
  page,
}) => {
  await page.goto("/?demo=1");
  await expect(page.locator(".diff-panel")).toBeVisible();
  await page.keyboard.press("Meta+3");
  const history = page.getByRole("tab", { name: "History", exact: true });
  await expect(history).toHaveAttribute("aria-current", "page");
  const indicator = await page
    .locator(".workspace-tab-indicator:visible")
    .evaluate(
      (element) =>
        new Promise<{
          x: number;
          y: number;
          width: number;
          tabX: number;
          tabY: number;
          transition: string;
        }>((resolve) => {
          requestAnimationFrame(() => {
            const box = element.getBoundingClientRect();
            const tab = element
              .parentElement!.querySelector('[aria-current="page"]')!
              .getBoundingClientRect();
            resolve({
              x: box.x,
              y: box.y,
              width: box.width,
              tabX: tab.x,
              tabY: tab.y,
              transition: getComputedStyle(element).transitionDuration,
            });
          });
        }),
    );
  expect(indicator.x).toBeCloseTo(indicator.tabX, 0);
  expect(indicator.y).toBeCloseTo(indicator.tabY, 0);
  expect(indicator.width).toBeGreaterThan(0);
  expect(indicator.transition).toBe("0s");

  const settings = page.getByRole("button", { name: "设置", exact: true });
  await settings.press("Enter");
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  await expect(dialog).toBeVisible();
  const position = await presentation(dialog);
  expect(position.transition).toBe("0s");
  expect(position.animations).toBe(0);
  expect(position.centerX).toBeCloseTo(position.viewportX, 0);
  expect(position.centerY).toBeCloseTo(position.viewportY, 0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(settings).toBeFocused();

  await page.getByRole("button", { name: "打开命令面板", exact: true }).click();
  const commands = page.getByRole("dialog", { name: "命令面板", exact: true });
  await expect(commands).toBeVisible();
  const commandMotion = await presentation(commands);
  expect(commandMotion.transition).toBe("0s");
  expect(commandMotion.animations).toBe(0);
  await expect(
    page.getByRole("combobox", { name: "搜索命令", exact: true }),
  ).toBeFocused();
});

test("reduced motion and increased contrast keep both themes centered and opaque in a narrow window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.emulateMedia({ reducedMotion: "reduce", contrast: "more" });
  await page.goto("/?demo=1");
  await expect(page.locator(".diff-panel")).toBeVisible();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  await expect(dialog).toBeVisible();
  for (const theme of ["深色", "浅色"]) {
    await dialog.getByRole("button", { name: theme, exact: true }).click();
    const position = await presentation(dialog);
    expect(position.scale).toBe("1");
    expect(position.blur).toBe("none");
    expect(position.background).toMatch(/^rgb\(/);
    expect(position.centerX).toBeCloseTo(position.viewportX, 0);
    expect(position.centerY).toBeCloseTo(position.viewportY, 0);
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1024);
    expect(box.y + box.height).toBeLessThanOrEqual(720);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator(".diff-panel")).toBeVisible();
  await page.getByRole("tab", { name: "History", exact: true }).click();
  await expect(page.locator(".history-page:not([hidden])")).toBeVisible();
  expect(
    await presentation(page.locator(".history-page:not([hidden])")),
  ).toMatchObject({ animations: 0 });
  expect(
    await presentation(page.locator(".workspace-tab-indicator:visible")),
  ).toMatchObject({ transition: "0s", animations: 0 });
});

test("code font size has a stable accessible name and keyboard adjustment", async ({
  page,
}) => {
  await page.goto("/?demo=1");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  const slider = dialog.getByRole("slider", { name: "代码字号", exact: true });
  await expect(slider).toBeVisible();
  const before = Number(await slider.inputValue());
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue(String(before + 1));
  await expect(dialog.locator("#font-size-label")).toContainText(
    String(before + 1),
  );
  await expect(slider).toHaveAccessibleName("代码字号");
  await expect(dialog.locator(".font-preview")).toHaveCSS(
    "font-size",
    `${before + 1}px`,
  );
  await expect(dialog.locator(".theme-sample")).toHaveCount(3);
});

test("reduced motion preserves pointer opacity feedback and immediate keyboard dialogs", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?demo=1");
  const settings = page.getByRole("button", { name: "设置", exact: true });
  await settings.click();
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  await expect(dialog).toBeVisible();
  const pointer = await dialog.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      property: style.transitionProperty,
      duration: style.transitionDuration,
      scale: style.scale,
    };
  });
  expect(pointer.property).toBe("opacity");
  expect(pointer.duration).toBe("0.12s");
  expect(pointer.scale).toBe("1");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await settings.press("Enter");
  await expect(dialog).toBeVisible();
  expect((await presentation(dialog)).transition).toBe("0s");
  await dialog
    .getByRole("button", { name: "深色", exact: true })
    .press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(
    dialog.getByRole("button", { name: "深色", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "History", exact: true }).click();
  await expect(
    page.locator(".history-page:not([hidden]) .repository-view"),
  ).toBeVisible();
  expect(
    await page
      .locator(".history-page:visible")
      .evaluate((el) => el.getAnimations().length),
  ).toBe(0);
});
