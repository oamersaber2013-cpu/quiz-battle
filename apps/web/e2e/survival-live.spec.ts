import { devices, expect, test } from "@playwright/test";

const api = process.env.PLAYWRIGHT_LIVE_API;
test.skip(process.env.PLAYWRIGHT_LIVE_SURVIVAL !== "1" || !api,
  "Enable PLAYWRIGHT_LIVE_SURVIVAL and set PLAYWRIGHT_LIVE_API for a real Survival match.");
test.use({ serviceWorkers: "block", trace: "off" });

test("restores a mobile player's locked Survival answer and saves the last survivor first", async ({ page: host, browser, baseURL }, info) => {
  test.skip(info.project.name !== "chromium", "The match includes a desktop host and a separate touch player.");
  test.setTimeout(210000);
  const suffix = Date.now().toString(36).slice(-6);
  const hostName = `Survivor ${suffix}`;
  const guestName = `Contender ${suffix}`;
  const guestContext = await browser.newContext({ ...devices["Pixel 7"], serviceWorkers: "block" });
  const guest = await guestContext.newPage();
  const errors: string[] = [];
  for (const page of [host, guest]) page.on("pageerror", error => errors.push(error.message));

  try {
    await host.goto("/?lang=en", { waitUntil: "commit" });
    await host.getByRole("textbox", { name: "Enter your warrior name", exact: true }).fill(hostName, { timeout: 95000 });
    await host.getByRole("button", { name: "Create Battle Room", exact: true }).click();
    await host.getByRole("radio", { name: /Survival/ }).check();
    await host.getByRole("button", { name: "Next →" }).click();
    await host.getByRole("button", { name: /Islamic Knowledge/ }).click();
    await host.getByRole("button", { name: /General Knowledge/ }).click();
    await host.getByRole("button", { name: "Next →" }).click();
    const created = host.waitForResponse(res => res.request().method() === "POST" && new URL(res.url()).pathname === "/api/games", { timeout: 65000 });
    await host.getByRole("button", { name: "Create Battle Room", exact: true }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const { gameId } = await response.json();
    const link = host.getByRole("textbox", { name: "Invite link", exact: true });
    await expect(link).toBeVisible({ timeout: 30000 });
    const invite = new URL(await link.inputValue());
    expect(invite.origin).toBe(new URL(baseURL!).origin);
    await guest.goto(invite.href);
    await guest.getByRole("textbox", { name: "Enter your warrior name", exact: true }).fill(guestName);
    await guest.getByRole("button", { name: "Join room", exact: true }).tap();
    const roster = 'section[aria-labelledby="lobby-players"] bdi';
    for (const page of [host, guest]) {
      await expect(page.locator(roster)).toHaveCount(2, { timeout: 30000 });
      expect(await page.locator(roster).allTextContents()).toEqual(expect.arrayContaining([hostName, guestName]));
    }
    await host.getByRole("button", { name: "Start Battle", exact: true }).click();
    await host.getByRole("button", { name: /Shield/ }).click();
    await host.getByRole("button", { name: /50\/50/ }).click();
    await guest.getByRole("button", { name: /Shield/ }).tap();
    await Promise.all([
      host.getByRole("button", { name: "Confirm selection" }).click(),
      guest.getByRole("button", { name: "Confirm selection" }).tap(),
    ]);
    const powers = host.getByRole("region", { name: "Power-Ups" });
    await powers.getByRole("button", { name: /Shield/ }).click();
    await expect(host.getByRole("region", { name: "Survival status" })).toContainText("Your shield protects you");
    await powers.getByRole("button", { name: /50\/50/ }).click();

    // A removed choice is guaranteed wrong, so the match can exercise an
    // elimination without depending on private answers or a particular question.
    const options = host.locator("button.answer-option");
    await expect(host.locator("button.answer-option.eliminated")).toHaveCount(2);
    const wrongIndex = await options.evaluateAll(buttons => buttons.findIndex(button => button.classList.contains("eliminated")));
    const guestOptions = guest.locator("button.answer-option");
    const wrongChoice = guestOptions.nth(wrongIndex);
    const optionText = await wrongChoice.innerText();
    await wrongChoice.tap();
    await expect(wrongChoice).toHaveAttribute("aria-pressed", "true");
    await guest.reload();
    await expect(wrongChoice).toHaveText(optionText, { useInnerText: true });
    await expect(wrongChoice).toHaveAttribute("aria-pressed", "true");
    await expect(wrongChoice).toBeDisabled();
    expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await host.locator("button.answer-option:enabled").first().click();
    await expect(guest.getByRole("region", { name: "Survival status" })).toContainText("You are out", { timeout: 30000 });
    await Promise.all([host, guest].map(page => page.waitForURL(`**/results/${gameId}`, { timeout: 45000 })));
    await guest.reload();
    for (const page of [host, guest]) {
      const standings = page.locator("section[aria-labelledby='final-standings'] li");
      await expect(standings).toHaveCount(2);
      await expect(standings.nth(0)).toContainText(hostName);
      await expect(standings.nth(1)).toContainText(guestName);
    }
    const token = await guest.evaluate(() => JSON.parse(localStorage.getItem("quiz-battle-storage")!).state.token);
    const saved = await guest.request.get(`${api}/api/results/${gameId}`, { headers: { Authorization: `Bearer ${token}` } });
    expect(saved.status()).toBe(200);
    const results = await saved.json();
    expect(results).toMatchObject({ mode: "survival", totalRounds: 1, results: [
      { username: hostName, rank: 1, totalAnswers: 1 },
      { username: guestName, rank: 2, totalAnswers: 1, correctAnswers: 0, score: 0 },
    ] });
    expect(errors).toEqual([]);
    await info.attach("Survival saved standings", { body: JSON.stringify({ gameId, standings: results.results.map(
      ({ username, score, totalAnswers, rank }: { username: string; score: number; totalAnswers: number; rank: number }) =>
        ({ username, rank, score, totalAnswers })) }), contentType: "application/json" });
  } finally {
    await guestContext.close();
  }
});
