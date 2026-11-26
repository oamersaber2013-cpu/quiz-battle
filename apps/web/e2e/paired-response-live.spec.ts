import { devices, expect, test, type Page } from "@playwright/test";

const api = process.env.PLAYWRIGHT_LIVE_API;
const delayedPollingStep = process.env.PLAYWRIGHT_PAIR_HOLD_POLLING; // "handshake" or "ack" for a throttled client
test.skip(process.env.PLAYWRIGHT_LIVE_PAIR !== "1" || !api, "Opt in to a real two-player test room with PLAYWRIGHT_LIVE_PAIR and PLAYWRIGHT_LIVE_API.");
test.use({ serviceWorkers: "block", trace: "off" });

type Packet = { event: string; at: number; data: any };
const socketPath = /^\/socket\.io\/?$/;
function watchTransport(page: Page) {
  const packets: Packet[] = [];
  const errors: string[] = [];
  const transports: string[] = [];
  const read = (payload: string | Buffer, outgoing: boolean) => {
    for (const frame of String(payload).split("\x1e")) {
      const packet = /^42\d*(\[.*\])$/s.exec(frame);
      if (!packet) continue;
      const [event, data] = JSON.parse(packet[1]);
      if (outgoing ? ["game:join", "player:answer"].includes(event) :
        ["game:question", "game:answerAccepted", "game:error"].includes(event)) {
        packets.push({ event, at: Date.now(), data });
      }
    }
  };
  page.on("websocket", socket => {
    if (!socketPath.test(new URL(socket.url()).pathname)) return;
    transports.push("websocket");
    socket.on("framesent", frame => read(frame.payload, true));
    socket.on("framereceived", frame => read(frame.payload, false));
  });
  page.on("request", req => {
    const url = new URL(req.url());
    if (!socketPath.test(url.pathname) || url.searchParams.get("transport") !== "polling") return;
    if (!url.searchParams.has("sid") && req.method() === "GET") transports.push("polling");
    if (req.method() === "POST") read(req.postData() || "", true);
  });
  page.on("response", response => {
    if (socketPath.test(new URL(response.url()).pathname) && response.request().method() === "GET") {
      void response.text().then(body => read(body, false)).catch(() => {});
    }
  });
  page.on("pageerror", error => errors.push(error.message));
  return { packets, errors, transports };
}

test("admits the invited player promptly and saves both first fast choices in Chaos", async ({ page: host, browser, baseURL }, info) => {
  test.skip(info.project.name !== "chromium", "One desktop host and one touch-browser peer share each match.");
  test.setTimeout(150000);
  const origin = new URL(baseURL!).origin;
  const nonce = Date.now().toString(36).slice(-6);
  const hostName = `مضيف ${nonce}`;
  const peerName = `ضيف ${nonce}`;
  const login = await host.request.post(`${api}/api/auth/guest`, { headers: { Origin: origin }, data: { username: hostName } });
  expect(login.status()).toBe(200);
  const identity = { ...await login.json(), language: "ar", isGuest: true };
  const headers = { Origin: origin, Authorization: `Bearer ${identity.token}` };
  const created = await host.request.post(`${api}/api/games`, {
    headers, data: { mode: "chaos", rounds: 2, difficulty: "novice", categories: ["general"], language: "ar" },
  });
  expect(created.status()).toBe(201);
  const room = await created.json();
  const context = await browser.newContext({ ...devices["Pixel 7"], serviceWorkers: "block" });
  const peer = await context.newPage();
  const pages = [host, peer];
  const wire = pages.map(watchTransport);
  const roster: Record<string, number> = {};
  const input: Array<{ player: string; round: number; method: string; localRenderToInputMs: number }> = [];
  let results: Array<{ username: string; totalAnswers: number; score: number }> = [];
  let heldRequests = 0;
  const names = [hostName, peerName];
  try {
    if (delayedPollingStep === "handshake" || delayedPollingStep === "ack") {
      await context.route(url => socketPath.test(url.pathname) && url.searchParams.get("transport") === "polling", async route => {
        const req = route.request();
        const hasSid = new URL(req.url()).searchParams.has("sid");
        if (heldRequests || req.method() !== "GET") return route.continue();
        if (delayedPollingStep === "ack" && hasSid) {
          const response = await route.fetch();
          if ((await response.text()).split("\x1e").some(frame => frame.startsWith("40{"))) {
            heldRequests++;
            await new Promise(resolve => setTimeout(resolve, 7000));
          }
          return route.fulfill({ response });
        }
        if (delayedPollingStep === "handshake" && !hasSid) {
          heldRequests++;
          await new Promise(resolve => setTimeout(resolve, 7000));
        }
        await route.continue();
      });
    }
    // Send trusted keyboard or touch input as soon as the first choice is actionable.
    // Each prompt gets exactly one attempt, even when the server rejects a tap.
    for (const [i, page] of pages.entries()) {
      await page.exposeFunction("pressFirstChoice", async (point?: { x: number; y: number }) => {
        if (point) await page.touchscreen.tap(point.x, point.y);
        else await page.keyboard.press("Enter");
      });
      await page.exposeFunction("recordChoice", (round: number, ms: number, method: string) => {
        input.push({ player: names[i], round, method, localRenderToInputMs: Math.round(ms) });
      });
      await page.addInitScript(index => {
        const callbacks = window as unknown as {
          pressFirstChoice(point?: { x: number; y: number }): Promise<void>;
          recordChoice(round: number, ms: number, method: string): void;
        };
        const attempted = new Set<string>();
        const observe = () => {
          const button = document.querySelector<HTMLButtonElement>(`[data-chaos-answer="${index}"]:enabled`);
          const question = button?.parentElement?.previousElementSibling?.querySelector("p")?.textContent;
          if (!button || !question || attempted.has(question)) return;
          attempted.add(question);
          const round = attempted.size;
          const enabledAt = performance.now();
          button.addEventListener("click", e => {
            if (e.isTrusted) callbacks.recordChoice(round, performance.now() - enabledAt,
              e.detail === 0 ? "keyboard" : (e as PointerEvent).pointerType);
          }, { once: true });
          if (index === 0) {
            button.focus();
            void callbacks.pressFirstChoice();
          } else {
            button.scrollIntoView({ block: "center", behavior: "instant" });
            const bounds = button.getBoundingClientRect();
            void callbacks.pressFirstChoice({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
          }
        };
        new MutationObserver(observe).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      }, i);
    }
    await host.addInitScript(auth => { if (!localStorage.getItem("quiz-battle-storage")) localStorage.setItem("quiz-battle-storage", JSON.stringify({ version: 0, state: auth })); }, identity);
    await host.goto(`${baseURL}/lobby/${room.gameId}`);
    await expect(host.getByRole("heading", { name: "غرفة المعركة", exact: true })).toBeVisible({ timeout: 30000 });
    await peer.goto(`${baseURL}/?join=${room.joinCode}&lang=ar`);
    await peer.getByRole("textbox", { name: "ادخل اسمك", exact: true }).fill(peerName);
    const join = peer.getByRole("button", { name: "انضم إلى الغرفة", exact: true });
    await peer.exposeFunction("recordJoinClick", (time: number) => { roster.clickedAt = time; });
    await join.evaluate(el => el.addEventListener("click", () => {
      (window as unknown as { recordJoinClick(time: number): void }).recordJoinClick(Date.now());
    }, { capture: true, once: true }));
    const waitForPeer = host.evaluate(name => new Promise<number>(resolve => {
      const observer = new MutationObserver(() => {
        const rows = document.querySelectorAll('section[aria-labelledby="lobby-players"] bdi');
        if (Array.from(rows).some(node => node.textContent === name)) {
          observer.disconnect();
          resolve(Date.now());
        }
      });
      observer.observe(document, { subtree: true, childList: true, characterData: true });
    }), peerName);
    await Promise.all([
      peer.waitForURL(`**/lobby/${room.gameId}`).then(() => { roster.peerNavigationAt = Date.now(); }),
      join.tap(),
    ]);
    await expect(host.locator('section[aria-labelledby="lobby-players"]').getByText(peerName, { exact: true })).toBeVisible({ timeout: 20000 });
    roster.hostSawPeerAt = await waitForPeer;
    await expect(peer.locator('section[aria-labelledby="lobby-players"]').getByText(hostName, { exact: true })).toBeVisible();
    roster.peerJoinSentAt = wire[1].packets.find(p => p.event === "game:join")!.at;
    expect(roster.hostSawPeerAt - roster.peerNavigationAt).toBeLessThan(5000);
    await host.getByRole("button", { name: "ابدأ المعركة", exact: true }).click();
    await Promise.all(pages.map(async page => {
      await page.getByRole("button", { name: /وقت إضافي/ }).click();
      await page.getByRole("button", { name: "تأكيد الاختيار", exact: true }).click();
    }));
    await Promise.all(pages.map(page => page.waitForURL(`**/results/${room.gameId}`, { timeout: 95000 })));
    const result = await host.request.get(`${api}/api/results/${room.gameId}`, { headers });
    expect(result.status()).toBe(200);
    const saved = await result.json();
    results = saved.results.map(({ username, score, totalAnswers }: (typeof results)[number]) => ({ username, score, totalAnswers }));
    expect(saved.results.map((r: any) => r.username).sort()).toEqual([...names].sort());
    for (const [i, side] of wire.entries()) {
      const ownResult = saved.results.find((row: any) => row.username === names[i]);
      expect(ownResult.totalAnswers, `${names[i]} first attempts saved`).toBe(2);
      const sent = side.packets.filter(p => p.event === "player:answer");
      expect(sent.map(p => p.data.answer)).toEqual([i, i]);
      expect(sent.map(p => p.data.questionId)).toEqual(side.packets.filter(p => p.event === "game:question").map(p => p.data.question.id));
      const receipts = side.packets.filter(p => p.event === "game:answerAccepted");
      expect(receipts.map(p => [p.data.gameId, p.data.round, p.data.questionId, p.data.answer]))
        .toEqual(sent.map((p, index) => [room.gameId, index + 1, p.data.questionId, i]));
      expect(side.errors).toEqual([]);
      expect(side.packets.filter(p => p.event === "game:error")).toEqual([]);
      const clicks = input.filter(e => e.player === names[i]);
      expect(clicks.map(e => e.method)).toEqual(i === 0 ? ["keyboard", "keyboard"] : ["touch", "touch"]);
      expect(clicks.some(e => e.localRenderToInputMs < 200)).toBe(true);
    }
    expect(input).toHaveLength(4);
  } finally {
    const proof = { gameId: room.gameId, delayedPollingStep, heldRequests, roster, input, results, players: wire.map(({ packets, transports, errors }, index) => ({
      name: names[index], transports, errors, gameErrors: packets.filter(p => p.event === "game:error").map(p => p.data.message),
      answers: packets.filter(p => p.event === "player:answer").map(answer => {
        const q = packets.find(p => p.event === "game:question" && p.data.question.id === answer.data.questionId);
        const receipt = packets.find(p => p.event === "game:answerAccepted" && p.data.questionId === answer.data.questionId);
        return { questionId: answer.data.questionId, choice: answer.data.answer, afterReceiptMs: q && answer.at - q.at,
          privateReceiptMs: receipt && receipt.at - answer.at,
          acceptedSinceRoundStartMs: receipt && q && receipt.data.answeredAt - q.data.questionStartedAt,
          reportedSinceRoundStartMs: q && Math.round(answer.data.timestamp - q.data.questionStartedAt) };
      }),
    })) };
    console.log(JSON.stringify(proof));
    await info.attach("Two-player lobby and answer timings", { body: JSON.stringify(proof, null, 2), contentType: "application/json" });
    await context.close();
  }
});

