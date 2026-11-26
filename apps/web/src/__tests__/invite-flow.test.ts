import { createElement } from "react";
import { GameMode, GameStatus } from "@quiz-battle/shared";
import HomePage from "@/app/page";
import LobbyPage from "@/app/lobby/[gameId]/page";
import { AccountAuthForm } from "@/components/account/AccountAuthForm";
import { useGameStore } from "@/store/gameStore";

const { act, create } = require("react-test-renderer");
const mockRouter = { push: jest.fn(), replace: jest.fn() };
const mockFetch = jest.fn();
const mockClipboard = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useParams: () => ({ gameId: "invited-room" }),
  useSearchParams: () => ({ get: () => null }),
}));
jest.mock("next/link", () => ({ __esModule: true, default: (props: any) => require("react").createElement("a", props, props.children) }));
jest.mock("@/hooks/useDocumentLocale", () => ({ useDocumentLocale: jest.fn() }));
jest.mock("@/hooks/useGameConnection", () => ({ useGameConnection: () => ({ joining: false }) }));
jest.mock("@/lib/socket", () => ({ connectSocket: jest.fn(), emitStartGame: jest.fn() }));
jest.mock("@/lib/sounds", () => ({ soundManager: { play: jest.fn() } }));
jest.mock("@/components/ChatWindow", () => ({ ChatWindow: () => null }));
jest.mock("@/components/CustomModeBuilder", () => ({ CustomModeBuilder: () => null }));

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
let view: any;
const text = (value: any): string => typeof value === "string" ? value : Array.isArray(value) ? value.map(text).join("") : value?.props ? text(value.props.children) : "";
const button = (label: string) => view.root.findAllByType("button").find((item: any) => text(item.props.children).includes(label));
function location(search: string) {
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    location: { origin: "https://quiz.example", protocol: "https:", hostname: "quiz.example", search },
  } });
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(globalThis, "fetch").mockImplementation(mockFetch);
  location("");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: mockClipboard } } });
  useGameStore.getState().resetGame();
  useGameStore.setState({ userId: null, token: null, username: "Warrior", isGuest: false, language: "en" });
});
afterEach(() => {
  act(() => view?.unmount()); view = undefined;
  jest.clearAllTimers(); jest.useRealTimers(); jest.restoreAllMocks(); jest.clearAllMocks(); mockFetch.mockReset();
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else delete (globalThis as any).window;
  if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator); else delete (globalThis as any).navigator;
});

it("keeps a copied invitation on a fresh Arabic phone until the guest explicitly joins", async () => {
  location("?join=ab12cd&lang=ar");
  await act(async () => { view = create(createElement(HomePage)); });
  const code = view.root.findByProps({ "aria-labelledby": "join-code-heading" });
  expect(code.props.value).toBe("AB12CD");
  expect(view.root.findByType("main").props.dir).toBe("rtl");
  expect(mockFetch).not.toHaveBeenCalled();
  mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ gameId: "invited-room" }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ userId: "guest-1", username: "زائر_12", token: "fixture-token", isGuest: true }) });
  act(() => view.root.findByProps({ id: "player-name" }).props.onChange({ target: { value: "زائر" } }));
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault: jest.fn() }));
  expect(mockFetch.mock.calls[0][0]).toBe("https://quiz.example/api/games/join/AB12CD");
  expect(mockRouter.push).toHaveBeenCalledWith("/lobby/invited-room");
  expect(useGameStore.getState().username).toBe("زائر_12");
});

const success = (body: unknown) => ({ ok: true, json: async () => body });
const guest = { userId: "guest-1", username: "Warrior42", token: "fixture-token", isGuest: true };
async function openInvite() {
  location("?join=LJ34WX&lang=en");
  await act(async () => { view = create(createElement(HomePage)); });
}
function submitInvite() {
  return view.root.findByType("form").props.onSubmit({ preventDefault: jest.fn() });
}

it.each(["service", "network", "html"])("recovers a %s interruption with one guest and one navigation", async failure => {
  if (failure === "network") mockFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  else if (failure === "html") mockFetch.mockResolvedValueOnce({ ok: true, json: async () => JSON.parse("<html>") });
  else mockFetch.mockResolvedValueOnce({ ok: false, status: 503 });
  mockFetch.mockResolvedValueOnce(success({ gameId: "invited-room" })).mockResolvedValueOnce(success(guest));
  await openInvite();
  let attempt!: Promise<void>;
  await act(async () => { attempt = submitInvite(); void submitInvite(); });
  expect(text(view.root.findByProps({ role: "status" }).props.children)).toContain("Retrying");
  await act(async () => { await jest.advanceTimersByTimeAsync(3000); await attempt; });
  expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
    "https://quiz.example/api/games/join/LJ34WX", "https://quiz.example/api/games/join/LJ34WX", "https://quiz.example/api/auth/guest",
  ]);
  expect(JSON.parse(mockFetch.mock.calls[2][1].body)).toEqual({});
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
  expect(mockRouter.push).toHaveBeenCalledWith("/lobby/invited-room");
});

it.each(["lookup", "guest", "unmount"])("cancels a pending %s without applying late responses", async stage => {
  if (stage === "guest") mockFetch.mockResolvedValueOnce(success({ gameId: "invited-room" }));
  let finish!: (response: unknown) => void;
  mockFetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await openInvite();
  let attempt!: Promise<void>;
  await act(async () => { attempt = submitInvite(); });
  act(() => {
    if (stage === "unmount") { view.unmount(); view = undefined; }
    else { const back = button("Back"); expect(back.props.disabled).toBeFalsy(); back.props.onClick(); }
  });
  expect(mockFetch.mock.calls.at(-1)?.[1]?.signal.aborted).toBe(true);
  await act(async () => { finish(success(stage === "guest" ? guest : { gameId: "invited-room" })); await attempt; });
  expect(mockFetch).toHaveBeenCalledTimes(stage === "guest" ? 2 : 1);
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(useGameStore.getState().userId).toBeNull();
});

it.each([[404, "No open room uses this code"], [410, "This room has closed"], [429, "Too many attempts"]] as const)(
  "keeps a %i room lookup on the form without retrying or allocating a guest", async (status, message) => {
    mockFetch.mockResolvedValueOnce({ ok: false, status });
    await openInvite();
    await act(async () => { await submitInvite(); });
    expect(text(view.root.findByProps({ role: "alert" }).props.children)).toContain(message);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  },
);

it("does not replay guest creation after losing the response", async () => {
  mockFetch.mockResolvedValueOnce(success({ gameId: "invited-room" })).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await openInvite();
  await act(async () => { await submitInvite(); await jest.advanceTimersByTimeAsync(100000); });
  expect(text(view.root.findByProps({ role: "alert" }).props.children)).toMatch(/guest/i);
  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect(mockRouter.push).not.toHaveBeenCalled();
});

it("ends a stalled room lookup and leaves the same invitation ready to retry", async () => {
  mockFetch.mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("Aborted")), { once: true });
  }));
  await openInvite();
  let attempt!: Promise<void>;
  await act(async () => { attempt = submitInvite(); await jest.advanceTimersByTimeAsync(4000); });
  expect(text(view.root.findByProps({ role: "status" }).props.children)).toContain("longer to respond");
  await act(async () => { await jest.advanceTimersByTimeAsync(95000); await attempt; });
  expect(text(view.root.findByProps({ role: "alert" }).props.children)).toContain("game server");
  expect(view.root.findByProps({ type: "submit" }).props.disabled).toBe(false);
  expect(view.root.findByProps({ "aria-labelledby": "join-code-heading" }).props.value).toBe("LJ34WX");
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(mockRouter.push).not.toHaveBeenCalled();
});

it("stops retries when the browser reports that it is offline", async () => {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
  mockFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await openInvite();
  await act(async () => { await submitInvite(); });
  expect(text(view.root.findByProps({ role: "alert" }).props.children)).toContain("offline");
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

it.each(["", "&spectate=true"])("checks a direct invitation before creating a guest (%s)", async spectator => {
  location(`?room=older-room&lang=en${spectator}`);
  await act(async () => { view = create(createElement(HomePage)); });
  expect(text(view.root.findByType("h1").props.children)).toBe("Join invited room");
  expect(mockFetch).not.toHaveBeenCalled();
  mockFetch.mockResolvedValueOnce({ ok: false, status: 503 })
    .mockResolvedValueOnce(success({ gameId: "older-room" }))
    .mockResolvedValueOnce(success(guest));
  let attempt!: Promise<void>;
  await act(async () => { attempt = submitInvite(); void submitInvite(); });
  expect(text(view.root.findByProps({ role: "status" }).props.children)).toMatch(/Retrying/);
  await act(async () => { await jest.advanceTimersByTimeAsync(3000); await attempt; });
  expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
    "https://quiz.example/api/games/invite/older-room", "https://quiz.example/api/games/invite/older-room", "https://quiz.example/api/auth/guest",
  ]);
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
  expect(mockRouter.push).toHaveBeenCalledWith(spectator ? "/lobby/older-room?spectate=true" : "/lobby/older-room");
});

it.each([["en", ""], ["ar", "&spectate=true"]])("explains an unavailable direct invitation in %s without signing in", async (lang, spectator) => {
  location(`?room=closed-room&lang=${lang}${spectator}`);
  mockFetch.mockResolvedValueOnce({ ok: false, status: 404 });
  await act(async () => { view = create(createElement(HomePage)); });
  await act(async () => { await submitInvite(); });
  expect(text(view.root.findByProps({ role: "alert" }).props.children)).toContain(lang === "ar"
    ? "لا توجد غرفة مفتوحة لهذه الدعوة" : "This invite doesn’t lead to an open room");
  expect(mockFetch.mock.calls.map(([url]) => url)).toEqual(["https://quiz.example/api/games/invite/closed-room"]);
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(useGameStore.getState().userId).toBeNull();
});

it("ignores a cancelled direct invitation when its lookup completes", async () => {
  location("?room=older-room&spectate=true");
  let complete!: (response: unknown) => void;
  mockFetch.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  await act(async () => { view = create(createElement(HomePage)); });
  let attempt!: Promise<void>;
  await act(async () => { attempt = submitInvite(); });
  act(() => button("Back").props.onClick());
  expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => { complete(success({ gameId: "older-room" })); await attempt; });
  expect(mockFetch.mock.calls.map(([url]) => url)).toEqual(["https://quiz.example/api/games/invite/older-room"]);
  expect(mockRouter.push).not.toHaveBeenCalled();
});

it("keeps a signed-in visitor on the form if a direct lookup returns another room", async () => {
  location("?room=older-room");
  useGameStore.getState().setAuth({ userId: "signed-player", username: "Player", token: "fixture-token" });
  mockFetch.mockResolvedValueOnce(success({ gameId: "another-room" }));
  await act(async () => { view = create(createElement(HomePage)); });
  await act(async () => { await submitInvite(); });
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(text(view.root.findByProps({ role: "alert" }).props.children)).toMatch(/try again/i);
});

it("normalizes copied room-code whitespace and directional marks without truncating invalid codes", () => {
  act(() => { view = create(createElement(HomePage)); });
  act(() => button("Join with Code").props.onClick());
  const code = () => view.root.findByProps({ "aria-labelledby": "join-code-heading" });
  act(() => code().props.onChange({ target: { value: " \u200fab12cd\n " } }));
  expect(code().props.value).toBe("AB12CD");
  expect(button("Join room").props.disabled).toBe(false);
  for (const value of ["ab١٢cd", "ab۱۲cd"]) {
    act(() => code().props.onChange({ target: { value } }));
    expect(code().props.value).toBe("AB12CD");
    expect(button("Join room").props.disabled).toBe(false);
  }
  act(() => code().props.onChange({ target: { value: "AB12CDX" } }));
  expect(button("Join room").props.disabled).toBe(true);
});

it.each([["نسخ رابط الدعوة", "رابط الدعوة"], ["نسخ الرمز", "رمز الغرفة"]])("selects the appropriate field for manual copying when %s fails", async (action, fieldLabel) => {
  useGameStore.setState({ joinCode: "AB12CD", status: GameStatus.Lobby, mode: GameMode.Classic, language: "ar" });
  mockClipboard.mockRejectedValueOnce(new Error("Clipboard blocked"));
  const fields = new Map<string, { select: jest.Mock; focus: jest.Mock }>();
  await act(async () => {
    view = create(createElement(LobbyPage), { createNodeMock: (element: any) => {
      if (element.type !== "input") return null;
      const node = { select: jest.fn(), focus: jest.fn() };
      fields.set(element.props["aria-label"], node);
      return node;
    } });
  });
  await act(async () => button(action).props.onClick());
  expect(fields.get(fieldLabel)?.focus).toHaveBeenCalledTimes(1);
  expect(fields.get(fieldLabel)?.select).toHaveBeenCalledTimes(1);
  expect(text(view.root.findByProps({ role: "alert" }).props.children)).toContain("انسخ النص المحدد");
});

it.each(["en", "ar"] as const)("explains guest rate limits in %s without discarding the invitation", async language => {
  location(`?join=AB12CD&lang=${language}`);
  mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ gameId: "invited-room" }) })
    .mockResolvedValueOnce({ ok: false, status: 429 });
  await act(async () => { view = create(createElement(HomePage)); });
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault: jest.fn() }));
  expect(text(view.root.findByProps({ role: "alert" }).props.children)).toContain(language === "ar" ? "انتظر دقيقة" : "Wait a minute");
  expect(view.root.findByProps({ "aria-labelledby": "join-code-heading" }).props.value).toBe("AB12CD");
  expect(mockRouter.push).not.toHaveBeenCalled();
});

it("keeps malformed invite targets on the entry screen instead of accepting a redirect URL", async () => {
  location("?room=https%3A%2F%2Foutside.example%2F&lang=ar");
  await act(async () => { view = create(createElement(HomePage)); });
  expect(text(view.root.findByProps({ role: "alert" }).props.children)).toContain("6 خانات");
  expect(button("انضم إلى الغرفة").props.disabled).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
  expect(mockRouter.push).not.toHaveBeenCalled();
});

it("does not navigate to an undefined room when a lookup response is malformed", async () => {
  location("?join=AB12CD");
  useGameStore.getState().setAuth({ userId: "signed-player", username: "Player", token: "fixture-token" });
  mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({}) });
  await act(async () => { view = create(createElement(HomePage)); });
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault: jest.fn() }));
  expect(text(view.root.findByProps({ role: "alert" }).props.children)).toContain("try again");
  expect(mockRouter.push).not.toHaveBeenCalled();
});

it("uses the phone share sheet without including a password and treats cancellation as neutral", async () => {
  const share = jest.fn().mockRejectedValueOnce(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: mockClipboard }, share } });
  useGameStore.setState({ userId: "host", hostId: "host", gameId: "invited-room", joinCode: "AB12CD", status: GameStatus.Lobby, mode: GameMode.Classic });
  await act(async () => { view = create(createElement(LobbyPage)); });
  await act(async () => button("Share invitation").props.onClick());
  expect(share).toHaveBeenCalledWith({ title: "Sword of Knowledge", text: "Join my battle. Room code: AB12CD", url: "https://quiz.example/?join=AB12CD&lang=en" });
  expect(view.root.findAllByProps({ role: "alert" })).toHaveLength(0);
});

it("carries the validated invitation when the visitor chooses Sign In", async () => {
  location("?join=AB12CD&lang=ar");
  await act(async () => { view = create(createElement(HomePage)); });
  const signIn = view.root.findAllByType("a").find((link: any) => link.props.href.startsWith("/login"));
  expect(new URL(signIn.props.href, "https://quiz.example").searchParams.get("returnTo")).toBe("/?join=AB12CD&lang=ar");
});

it.each([
  ["en", "join=AB12CD", false], ["en", "join=AB12CD", true],
  ["en", "room=older-room", false], ["en", "room=older-room", true],
  ["ar", "join=AB12CD", false], ["ar", "join=AB12CD", true],
  ["ar", "room=older-room", false], ["ar", "room=older-room", true],
] as const)("names the %s invitation action for %s (spectating=%s)", async (language, target, spectating) => {
  location(`?${target}&lang=${language}${spectating ? "&spectate=true" : ""}`);
  await act(async () => { view = create(createElement(HomePage)); });
  const submit = view.root.findByProps({ type: "submit" });
  expect(text(submit.props.children)).toBe(spectating
    ? (language === "ar" ? "شاهد المعركة" : "Watch match")
    : (language === "ar" ? "انضم إلى الغرفة" : "Join room"));
  expect(text(view.root.findByProps({ id: "join-code-help" }).props.children)).toContain(language === "ar" ? "اختر اسمك" : "Choose your name");
  if (target.startsWith("join=")) {
    expect(text(view.root.findByProps({ id: "join-code-heading" }).props.children)).toBe(language === "ar" ? "كود الانضمام" : "Join Code");
  }
});

it.each(["login", "register"] as const)("returns to the invitation after successful %s and keeps the cross-auth link", async mode => {
  const target = "/?room=older-room&lang=en&spectate=true";
  location(`?returnTo=${encodeURIComponent(target)}`);
  await act(async () => { view = create(createElement(AccountAuthForm, { mode })); });
  const otherMode = mode === "login" ? "/register" : "/login";
  const switchLink = view.root.findAllByType("a").find((link: any) => link.props.href.startsWith(otherMode));
  expect(new URL(switchLink.props.href, "https://quiz.example").searchParams.get("returnTo")).toBe(target);
  if (mode === "register") {
    act(() => view.root.findByProps({ id: "account-name" }).props.onChange({ target: { value: "InviteUser" } }));
    act(() => view.root.findByProps({ id: "account-confirmation" }).props.onChange({ target: { value: "test-password" } }));
  }
  act(() => view.root.findByProps({ id: "account-email" }).props.onChange({ target: { value: "player@example.invalid" } }));
  act(() => view.root.findByProps({ id: "account-password" }).props.onChange({ target: { value: "test-password" } }));
  mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ userId: "signed-player", username: "Player", token: "fixture-token" }) });
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault: jest.fn() }));
  expect(mockRouter.push).toHaveBeenCalledWith(target);
});

it.each(["https://outside.example/", "//outside.example/", "/game/other-room", "/?join=AB12CD&lang=en&redirect=https://outside.example", "/?join=AB12CD&join=CD34EF&lang=en"])("ignores an unsafe or unrelated auth return destination: %s", async target => {
  location(`?returnTo=${encodeURIComponent(target)}`);
  await act(async () => { view = create(createElement(AccountAuthForm, { mode: "login" })); });
  mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ userId: "signed-player", username: "Player", token: "fixture-token" }) });
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault: jest.fn() }));
  expect(mockRouter.push).toHaveBeenCalledWith("/");
});
