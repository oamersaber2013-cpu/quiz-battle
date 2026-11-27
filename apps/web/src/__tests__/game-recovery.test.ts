import { io } from "socket.io-client";
import { Difficulty, GameMode, GameStatus, PowerUpType, SyncedGameRoom } from "@quiz-battle/shared";
import { connectSocket, disconnectSocket, getSocket, subscribeGameRoom, emitAnswer } from "@/lib/socket";
import { useGameStore } from "@/store/gameStore";
import { getServerTime, resetServerClock } from "@/lib/gameClock";

jest.mock("socket.io-client", () => ({ io: jest.fn() }));
jest.mock("@/lib/sounds", () => ({ soundManager: { play: jest.fn() } }));

class FakeSocket {
  connected = false;
  active = false;
  io = { engine: { readyState: "opening" } };
  auth: Record<string, unknown> = {};
  handlers = new Map<string, Set<(...args: any[]) => void>>();
  emit = jest.fn();
  connect = jest.fn(() => { this.active = true; return this; });
  disconnect = jest.fn(() => { this.active = false; this.connected = false; this.dispatch("disconnect"); });
  removeAllListeners = jest.fn(() => this.handlers.clear());
  on(event: string, handler: (...args: any[]) => void) {
    const handlers = this.handlers.get(event) || new Set();
    handlers.add(handler);
    this.handlers.set(event, handlers);
    return this;
  }
  off(event: string, handler: (...args: any[]) => void) {
    this.handlers.get(event)?.delete(handler);
    return this;
  }
  dispatch(event: string, ...args: any[]) {
    this.handlers.get(event)?.forEach((handler) => handler(...args));
  }
}

const question = {
  id: "question-4",
  text: "ما عاصمة قطر؟",
  options: ["الدوحة", "مسقط", "الرياض", "المنامة"],
  timeLimit: 30,
  category: "geography",
  difficulty: Difficulty.Novice,
};

function room(overrides: Partial<SyncedGameRoom> = {}): SyncedGameRoom {
  return {
    gameId: "battle-1",
    joinCode: "ABC123",
    hostId: "player-1",
    mode: GameMode.Classic,
    difficulty: Difficulty.Novice,
    status: GameStatus.Question,
    currentRound: 4,
    totalRounds: 8,
    maxPlayers: 8,
    language: "ar",
    players: [],
    ...overrides,
  };
}

beforeEach(() => {
  resetServerClock();
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-11-04T09:00:00Z"));
  jest.spyOn(console, "warn").mockImplementation(() => {});
  useGameStore.getState().resetGame();
  useGameStore.getState().setAuth({ userId: "player-1", username: "محارب", token: "test-token" });
  useGameStore.setState({ soundEnabled: false });
  (io as jest.Mock).mockImplementation((_url, options) => {
    const socket = new FakeSocket();
    socket.auth = options.auth;
    return socket;
  });
});

afterEach(() => {
  resetServerClock();
  disconnectSocket();
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe("room membership recovery", () => {
  const callbacks = () => ({ onJoining: jest.fn(), onJoined: jest.fn(), onError: jest.fn() });
  const typed = (socket: FakeSocket) => socket as unknown as ReturnType<typeof getSocket>;

  it("reuses the pending guest handshake when the lobby mounts before its authentication reply", () => {
    const guest = () => connectSocket("player-1", "Warrior", "test-token", true) as unknown as FakeSocket;
    const socket = guest();
    expect(guest()).toBe(socket);
    socket.io.engine.readyState = "open";
    expect(guest()).toBe(socket);
    const events = callbacks();
    const cleanup = subscribeGameRoom(typed(socket), "battle-1", false, events);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    expect(socket.emit).not.toHaveBeenCalled();
    socket.connected = true;
    socket.dispatch("connect");
    const joins = socket.emit.mock.calls.filter(([event]) => event === "game:join");
    expect(joins).toHaveLength(1);
    joins[0][2]({ success: true });
    expect(events.onJoined).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("can connect again after the engine exhausts retries or the socket explicitly disconnects", () => {
    const guest = () => connectSocket("player-1", "Warrior", "test-token", true) as unknown as FakeSocket;
    const socket = guest();
    socket.io.engine.readyState = "closed";
    expect(socket.active).toBe(true);
    guest();
    expect(socket.connect).toHaveBeenCalledTimes(2);
    socket.disconnect();
    guest();
    expect(socket.connect).toHaveBeenCalledTimes(3);
  });

  it("samples server time on connection and reconnect and ignores stale acknowledgments", () => {
    const serverNow = Date.now();
    jest.setSystemTime(serverNow + 40000);
    const socket = connectSocket("player-1", "Warrior", "test-token", true) as unknown as FakeSocket;
    socket.connected = true;
    socket.dispatch("connect");
    const firstSample = socket.emit.mock.calls[0][1];
    jest.advanceTimersByTime(200);
    firstSample({ serverNow: serverNow + 100 });
    expect(getServerTime()).toBe(serverNow + 200);
    socket.dispatch("disconnect");
    socket.dispatch("connect");
    firstSample({ serverNow: serverNow + 99999 });
    expect(getServerTime()).toBe(serverNow + 200);
    const secondSample = socket.emit.mock.calls[1][1];
    jest.advanceTimersByTime(200);
    secondSample({ serverNow: serverNow + 300 });
    expect(getServerTime()).toBe(serverNow + 400);
    expect(socket.emit.mock.calls.map(([event]) => event)).toEqual(["clock:sync", "clock:sync"]);
  });

  it("joins when opening a game URL and rejoins after every transport reconnect", () => {
    const socket = new FakeSocket();
    socket.connected = true;
    const events = callbacks();
    const cleanup = subscribeGameRoom(typed(socket), "battle-1", false, events);
    expect(socket.emit).toHaveBeenCalledWith("game:join", { gameId: "battle-1" }, expect.any(Function));
    socket.emit.mock.calls[0][2]({ success: true });
    expect(events.onJoined).toHaveBeenCalledTimes(1);

    socket.dispatch("disconnect");
    socket.dispatch("connect");
    expect(socket.emit).toHaveBeenCalledTimes(2);
    socket.emit.mock.calls[1][2]({ success: true });
    expect(events.onJoined).toHaveBeenCalledTimes(2);
    cleanup();
  });

  it("waits for the initial connection and removes route listeners on cleanup", () => {
    const socket = new FakeSocket();
    const cleanup = subscribeGameRoom(typed(socket), "battle-1", false, callbacks());
    expect(socket.emit).not.toHaveBeenCalled();
    socket.dispatch("connect");
    expect(socket.emit).toHaveBeenCalledTimes(1);
    cleanup();
    socket.dispatch("connect");
    expect(socket.emit).toHaveBeenCalledTimes(1);
  });

  it("ignores stale acknowledgments from the disconnected socket", () => {
    const socket = new FakeSocket();
    socket.connected = true;
    const events = callbacks();
    const cleanup = subscribeGameRoom(typed(socket), "battle-1", false, events);
    const oldAcknowledgment = socket.emit.mock.calls[0][2];
    socket.dispatch("disconnect");
    socket.dispatch("connect");
    oldAcknowledgment({ success: true });
    expect(events.onJoined).not.toHaveBeenCalled();
    socket.emit.mock.calls[1][2]({ success: true });
    expect(events.onJoined).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("returns a failed join instead of waiting indefinitely", () => {
    const socket = new FakeSocket();
    socket.connected = true;
    const events = callbacks();
    const cleanup = subscribeGameRoom(typed(socket), "missing-battle", false, events);
    jest.advanceTimersByTime(10000);
    expect(events.onError).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("accepts a late acknowledgement from the current connected join after showing a retry", () => {
    const socket = new FakeSocket(); socket.connected = true;
    const events = { ...callbacks(), onTimeout: jest.fn() };
    const cleanup = subscribeGameRoom(typed(socket), "battle-1", false, events);
    const acknowledge = socket.emit.mock.calls[0][2];
    jest.advanceTimersByTime(10000);
    expect(events.onTimeout).toHaveBeenCalledTimes(1);
    expect(events.onError).not.toHaveBeenCalled();
    acknowledge({ success: true });
    expect(events.onJoined).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("discards a timed-out join acknowledgement once a reconnect supersedes it", () => {
    const socket = new FakeSocket(); socket.connected = true;
    const events = { ...callbacks(), onTimeout: jest.fn() };
    const cleanup = subscribeGameRoom(typed(socket), "battle-1", false, events);
    const oldAcknowledge = socket.emit.mock.calls[0][2];
    jest.advanceTimersByTime(10000);
    socket.dispatch("disconnect"); socket.dispatch("connect");
    oldAcknowledge({ success: true });
    expect(events.onJoined).not.toHaveBeenCalled();
    socket.emit.mock.calls[1][2]({ success: true });
    expect(events.onJoined).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("reports an API connection that never opens", () => {
    const events = callbacks();
    const cleanup = subscribeGameRoom(typed(new FakeSocket()), "battle-1", false, events);
    jest.advanceTimersByTime(10000);
    expect(events.onError).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("restores spectators as spectators after reconnect", () => {
    const socket = new FakeSocket();
    socket.connected = true;
    const cleanup = subscribeGameRoom(typed(socket), "battle-1", true, callbacks());
    socket.dispatch("disconnect");
    socket.dispatch("connect");
    expect(socket.emit.mock.calls.map((call) => call[0])).toEqual(["game:spectate", "game:spectate"]);
    cleanup();
  });

  it.each([false, true])("forwards private-room challenge codes before marking a connection joined (spectating=%s)", (isSpectating) => {
    const socket = new FakeSocket();
    socket.connected = true;
    const events = callbacks();
    const cleanup = subscribeGameRoom(typed(socket), "private-battle", isSpectating, events, { password: "  exact spaces  " });
    expect(socket.emit).toHaveBeenCalledWith(isSpectating ? "game:spectate" : "game:join", { gameId: "private-battle", password: "  exact spaces  " }, expect.any(Function));
    expect(events.onJoined).not.toHaveBeenCalled();
    socket.emit.mock.calls[0][2]({ success: false, code: "INVALID_PASSWORD", error: "Incorrect password" });
    expect(events.onError).toHaveBeenCalledWith("Incorrect password", "INVALID_PASSWORD");
    cleanup();
  });

  it.each([false, true])("does not retain the password when an authorized socket reconnects (spectating=%s)", (isSpectating) => {
    const socket = new FakeSocket();
    socket.connected = true;
    const events = callbacks();
    const cleanup = subscribeGameRoom(typed(socket), "private-battle", isSpectating, events, { password: "temporary key" });
    socket.emit.mock.calls[0][2]({ success: true });
    socket.dispatch("disconnect");
    socket.dispatch("connect");
    expect(socket.emit.mock.calls[1][1]).toEqual({ gameId: "private-battle" });
    socket.emit.mock.calls[1][2]({ success: true });
    expect(events.onJoined).toHaveBeenCalledTimes(2);
    cleanup();
  });

  it("reuses a pending connection for the same identity and replaces a previous identity", () => {
    const first = connectSocket("player-1", "محارب", "token-1", true);
    expect(connectSocket("player-1", "محارب", "token-1", true)).toBe(first);
    expect(io).toHaveBeenCalledTimes(1);
    const replacement = connectSocket("player-2", "Warrior", "token-2", false);
    expect(replacement).not.toBe(first);
    expect(first.disconnect).toHaveBeenCalledTimes(1);
    expect(io).toHaveBeenCalledTimes(2);
  });
});

describe("restoring an active question", () => {
  it.each([["en", "attacker"], ["ar", "attacker"], ["en", "defender"], ["ar", "defender"]] as const)("reports a shield block in %s to its %s and keeps inventories/effects idempotent", (language, viewer) => {
    const own = { userId: "player-1", username: "Attacker", score: 1000, rank: 1, streak: 0, isConnected: true, isEliminated: false, powerUpInventory: [PowerUpType.Freeze] };
    const target = { ...own, userId: "target", username: "Defender", powerUpInventory: [] };
    const shield = { type: PowerUpType.Shield, sourceUserId: "target", expiresAt: Date.now() + 20000 };
    if (viewer === "defender") useGameStore.setState({ userId: "target" });
    useGameStore.getState().syncRoom(room({ language, players: [own, target], currentQuestion: question, questionStartedAt: Date.now() - 1000, activeEffects: [shield] }));
    const socket = connectSocket(viewer === "defender" ? "target" : "player-1", "Participant", "test-token", true) as unknown as FakeSocket;
    const blocked = { gameId: "battle-1", questionId: question.id, type: PowerUpType.Freeze, sourceUserId: "player-1", targetUserId: "target", shieldExpiresAt: shield.expiresAt };
    socket.dispatch("game:powerUpBlocked", blocked);
    expect(useGameStore.getState().currentPlayer?.powerUpInventory).toEqual([]);
    expect(useGameStore.getState().players.find(player => player.userId === "player-1")?.powerUpInventory).toEqual([]);
    expect(useGameStore.getState().activeEffects).toEqual([]);
    expect(useGameStore.getState().toasts.at(-1)?.message).toContain(language === "ar" ? "درع" : "shield");
    const count = useGameStore.getState().toasts.length;
    socket.dispatch("game:powerUpBlocked", blocked);
    expect(useGameStore.getState().toasts).toHaveLength(count);
    useGameStore.getState().syncRoom(room({ language, players: [{ ...own, powerUpInventory: [] }, target], currentQuestion: question, questionStartedAt: Date.now() - 1000, activeEffects: [] }));
    socket.dispatch("game:powerUpBlocked", blocked);
    expect(useGameStore.getState().activeEffects).toEqual([]);
    expect(useGameStore.getState().currentPlayer?.powerUpInventory).toEqual([]);
  });
  it("keeps another player's 50:50 from removing my choices", () => {
    const own = { userId: "player-1", username: "Own", score: 0, rank: 1, streak: 0, isConnected: true, isEliminated: false, powerUpInventory: [PowerUpType.FiftyFifty] };
    useGameStore.getState().syncRoom(room({ players: [own, { ...own, userId: "peer" }], currentQuestion: question, questionStartedAt: Date.now() - 1000 }));
    const socket = connectSocket("player-1", "Own", "test-token", true) as unknown as FakeSocket;
    socket.dispatch("game:powerUpApplied", { type: PowerUpType.FiftyFifty, sourceUserId: "peer", eliminatedIndices: [0, 2] });
    expect(useGameStore.getState().eliminatedOptions).toEqual([]);
    socket.dispatch("game:powerUpApplied", { type: PowerUpType.FiftyFifty, sourceUserId: "player-1", eliminatedIndices: [0, 2] });
    expect(useGameStore.getState().eliminatedOptions).toEqual([0, 2]);
  });
  it.each([GameMode.Survival, GameMode.Classic])("consumes authoritative powers once and preserves restored inventory in %s", mode => {
    const own = { userId: "player-1", username: "Own player", score: 0, rank: 1, streak: 0, isConnected: true, isEliminated: false, powerUpInventory: [PowerUpType.Shield, PowerUpType.FiftyFifty] };
    const peer = { ...own, userId: "player-2", username: "Peer", powerUpInventory: [PowerUpType.Freeze] };
    useGameStore.getState().syncRoom(room({ mode, players: [own, peer], currentQuestion: question, questionStartedAt: Date.now() - 1000 }));
    const socket = connectSocket("player-1", "Own player", "test-token", true) as unknown as FakeSocket;
    const shield = { type: PowerUpType.Shield, sourceUserId: "player-1", expiresAt: Date.now() + 20000 };
    socket.dispatch("game:powerUpApplied", shield);
    expect(useGameStore.getState().currentPlayer?.powerUpInventory).toEqual([PowerUpType.FiftyFifty]);
    expect(useGameStore.getState().activeEffects.filter(effect => effect.type === PowerUpType.Shield)).toHaveLength(1);
    socket.dispatch("game:powerUpApplied", shield);
    expect(useGameStore.getState().currentPlayer?.powerUpInventory).toEqual([PowerUpType.FiftyFifty]);
    socket.dispatch("game:powerUpApplied", { type: PowerUpType.Freeze, sourceUserId: "player-2", targetUserId: "player-1" });
    expect(useGameStore.getState().players.find(player => player.userId === "player-2")?.powerUpInventory).toEqual([]);
    expect(useGameStore.getState().currentPlayer?.powerUpInventory).toEqual([PowerUpType.FiftyFifty]);
    useGameStore.getState().syncRoom(room({ mode, players: [{ ...own, powerUpInventory: [PowerUpType.FiftyFifty] }, peer], activeEffects: [shield] }));
    socket.dispatch("game:powerUpApplied", shield);
    expect(useGameStore.getState().currentPlayer?.powerUpInventory).toEqual([PowerUpType.FiftyFifty]);
    expect(useGameStore.getState().activeEffects).toHaveLength(1);
  });
  it("applies a live Survival elimination to both the roster and my active controls", () => {
    const player = { userId: "player-1", username: "Survivor", score: 100, rank: 1, streak: 0, isConnected: true, isEliminated: false, powerUpInventory: [PowerUpType.Shield] };
    useGameStore.getState().syncRoom(room({ mode: GameMode.Survival, players: [player], currentQuestion: question, questionStartedAt: Date.now() - 1000 }));
    const socket = connectSocket("player-1", "Survivor", "test-token", true) as unknown as FakeSocket;
    socket.dispatch("game:playerEliminated", { userId: "player-1", reason: "Wrong answer in Survival mode" });
    expect(useGameStore.getState().players[0].isEliminated).toBe(true);
    expect(useGameStore.getState().currentPlayer?.isEliminated).toBe(true);
  });
  it("restores a personal 50:50 hint and clears it on the following question", () => {
    const gs = useGameStore.getState();
    gs.syncRoom(room({ currentQuestion: question, eliminatedOptions: [0, 2] }));
    expect(useGameStore.getState().eliminatedOptions).toEqual([0, 2]);
    gs.syncRoom(room({ currentQuestion: { ...question, id: "next-question" } }));
    expect(useGameStore.getState().eliminatedOptions).toEqual([]);
  });

  it.each([-40000, 40000])("restores Classic deadlines and answer timestamps with client skew %sms", (skew) => {
    const serverNow = Date.now();
    jest.setSystemTime(serverNow + skew);
    useGameStore.getState().syncRoom(room({ serverNow, currentQuestion: question, questionStartedAt: serverNow - 10000 }));
    expect(useGameStore.getState().timeLeft).toBe(20);
    const socket = connectSocket("player-1", "محارب", "test-token", true) as unknown as FakeSocket;
    emitAnswer("battle-1", question.id, 0);
    expect(socket.emit).toHaveBeenCalledWith("player:answer", expect.objectContaining({ timestamp: serverNow }));
    expect(getServerTime()).toBe(serverNow);
  });

  it.each([-40000, 40000])("restores Invasion deadlines from a clock-skewed reconnect (%sms)", (skew) => {
    const serverNow = Date.now();
    jest.setSystemTime(serverNow + skew);
    const socket = connectSocket("player-1", "محارب", "test-token", true) as unknown as FakeSocket;
    socket.dispatch("invasion:state", {
      serverNow, territories: [], currentRound: 1, totalRounds: 5, phase: "question", currentQuestion: question,
      questionStartedAt: serverNow - 12000, selectedAnswer: 1, answeredAt: serverNow - 5000,
      lastRanking: [], selectionPhase: { isActive: false, pickingPlayerId: null, picksRemaining: 0, turnIndex: 0 },
    });
    expect(useGameStore.getState().timeLeft).toBe(18);
    expect(useGameStore.getState().selectedAnswer).toBe(1);
  });
  it("restores final results when an ended room is still retained by the server", () => {
    const finalResults = [{ userId: "player-1", username: "محارب", score: 100, rank: 1, correctAnswers: 3, totalAnswers: 4, avgAnswerTime: 900, xpEarned: 20 }];
    useGameStore.getState().syncRoom(room({ status: GameStatus.Ended, currentQuestion: null, finalResults }));
    expect(useGameStore.getState().status).toBe(GameStatus.Ended);
    expect(useGameStore.getState().finalResults).toEqual(finalResults);
  });
  it.each([{ answer: "الدوحة" }, { answer: [0, 2] }, { answer: [2, 0, 1] }])("restores a text or list answer without coercion: %j", ({ answer }) => {
    useGameStore.getState().syncRoom(room({ currentQuestion: question, questionStartedAt: Date.now(), selectedAnswer: answer }));
    expect(useGameStore.getState().selectedAnswer).toEqual(answer);
  });
  it("restores authoritative reveal metadata and clears it when the next question arrives", () => {
    useGameStore.getState().syncRoom(room({
      status: GameStatus.AnswerReveal, currentQuestion: question, questionStartedAt: Date.now(),
      selectedAnswer: [0], lastAnswerResult: { correct: false, correctIndex: -1, correctIndices: [0, 2] },
    }));
    expect(useGameStore.getState().lastAnswerResult?.correctIndices).toEqual([0, 2]);
    useGameStore.getState().syncRoom(room({ currentQuestion: { ...question, id: "question-5" }, questionStartedAt: Date.now() }));
    expect(useGameStore.getState().lastAnswerResult).toBeNull();
    expect(useGameStore.getState().selectedAnswer).toBeNull();
  });
  it("restores the server clock, round, language and submitted answer after reload", () => {
    useGameStore.getState().syncRoom(room({
      currentQuestion: question,
      questionStartedAt: Date.now() - 10000,
      selectedAnswer: 2,
      answeredAt: Date.now() - 5000,
    }));
    const state = useGameStore.getState();
    expect(state.currentQuestion?.id).toBe("question-4");
    expect(state.timeLeft).toBe(20);
    expect(state.currentRound).toBe(4);
    expect(state.totalRounds).toBe(8);
    expect(state.selectedAnswer).toBe(2);
    expect(state.language).toBe("ar");
  });

  it("keeps question and answer state when a general room broadcast omits them", () => {
    const store = useGameStore.getState();
    store.syncRoom(room({ currentQuestion: question, questionStartedAt: Date.now(), selectedAnswer: 1 }));
    store.syncRoom(room());
    expect(useGameStore.getState().selectedAnswer).toBe(1);
    expect(useGameStore.getState().currentQuestion?.id).toBe(question.id);
    store.syncRoom(room({ gameId: "battle-2", status: GameStatus.Lobby }));
    expect(useGameStore.getState().selectedAnswer).toBeNull();
    expect(useGameStore.getState().currentQuestion).toBeNull();
  });

  it("restores invasion geometry, selection turn and question clock from a reconnect snapshot", () => {
    const socket = connectSocket("player-1", "محارب", "test-token", true) as unknown as FakeSocket;
    socket.dispatch("invasion:state", {
      territories: [{ id: "1", name: "Qatar", nameAr: "قطر", path: "M0,0L1,1Z", center: { x: 1, y: 1 }, ownerId: "player-1", troopCount: 1 }],
      currentRound: 2,
      totalRounds: 6,
      phase: "question",
      currentQuestion: question,
      questionStartedAt: Date.now() - 12000,
      selectedAnswer: 1,
      lastRanking: [],
      selectableTerritories: [1],
      selectionPhase: { isActive: false, pickingPlayerId: "player-1", picksRemaining: 2, turnIndex: 0 },
    });
    const state = useGameStore.getState();
    expect(state.timeLeft).toBe(18);
    expect(state.selectedAnswer).toBe(1);
    expect(state.invasionState?.territories[0]).toMatchObject({ id: 1, nameAr: "قطر", center: { x: 1, y: 1 } });
    expect(state.invasionState?.currentTurn).toBe("player-1");
    expect(state.invasionState?.selectableTerritories).toEqual([1]);
  });

  it("ends the invasion answer window when the ranking arrives", () => {
    const socket = connectSocket("player-1", "محارب", "test-token", true) as unknown as FakeSocket;
    useGameStore.getState().setQuestion(question, 1, 6);
    socket.dispatch("invasion:ranking", { ranking: [] });
    expect(useGameStore.getState().status).toBe(GameStatus.AnswerReveal);
  });

  it("restores power-up choices and the remaining selection time", () => {
    useGameStore.getState().syncRoom(room({
      status: GameStatus.PowerUpSelect,
      powerUpSelection: {
        availablePowerUps: [PowerUpType.Shield, PowerUpType.Freeze],
        selectedPowerUps: [PowerUpType.Shield],
        maxSelections: 3,
        timeLeft: 17,
        isSelecting: true,
      },
    }));
    expect(useGameStore.getState().powerUpSelection).toMatchObject({
      isSelecting: true,
      selectedPowerUps: [PowerUpType.Shield],
      timeLeft: 17,
    });
  });

  it("does not undo a local power-up selection when the server echoes it", () => {
    const socket = connectSocket("player-1", "محارب", "test-token", true) as unknown as FakeSocket;
    useGameStore.getState().selectPowerUp(PowerUpType.Shield);
    socket.dispatch("game:powerUpSelected", { userId: "player-1", powerUp: PowerUpType.Shield, remainingSlots: 2 });
    expect(useGameStore.getState().powerUpSelection.selectedPowerUps).toEqual([PowerUpType.Shield]);
  });
});

it("keeps a disconnected participant's score until their seat is released", () => {
  const socket = connectSocket("player-1", "Host", "test-token", true) as unknown as FakeSocket;
  const peer = { userId: "peer", username: "Peer", score: 450, rank: 1, streak: 2, isEliminated: false, isConnected: true, powerUpInventory: [] };
  useGameStore.getState().syncRoom(room({ players: [peer] }));
  socket.dispatch("game:playerLeft", { userId: "peer", retained: true });
  expect(useGameStore.getState().players).toEqual([{ ...peer, isConnected: false }]);
  socket.dispatch("game:playerJoined", { player: peer });
  expect(useGameStore.getState().players).toEqual([peer]);
  socket.dispatch("game:playerLeft", { userId: "peer" });
  expect(useGameStore.getState().players).toEqual([]);
});

describe("answer wire payloads", () => {
  it.each([{ answer: "الدوحة" }, { answer: [0, 2] }, { answer: [2, 0, 1] }])("emits the complete answer and no numeric fallback: %j", ({ answer }) => {
    const socket = connectSocket("player-1", "محارب", "test-token", true) as unknown as FakeSocket;
    emitAnswer("battle-1", "question-1", answer);
    expect(socket.emit).toHaveBeenCalledWith("player:answer", {
      gameId: "battle-1", questionId: "question-1", answer, timestamp: Date.now(),
    });
  });

  it("applies a private answer receipt only to the active room, question and round", () => {
    const socket = connectSocket("player-1", "Host", "test-token", true) as unknown as FakeSocket;
    useGameStore.getState().syncRoom(room({ currentQuestion: question, questionStartedAt: Date.now() }));
    const receipt = { gameId: "battle-1", round: 4, questionId: question.id, answer: 0, answeredAt: Date.now() + 75 };
    for (const stale of [{ gameId: "other" }, { round: 3 }, { questionId: "previous" }]) {
      socket.dispatch("game:answerAccepted", { ...receipt, ...stale });
    }
    expect(useGameStore.getState().selectedAnswer).toBeNull();
    socket.dispatch("game:answerAccepted", receipt);
    expect(useGameStore.getState()).toMatchObject({ selectedAnswer: 0, answeredAt: receipt.answeredAt, status: GameStatus.Question });
  });

  it("retains the legacy numeric field for multiple-choice clients", () => {
    const socket = connectSocket("player-1", "محارب", "test-token", true) as unknown as FakeSocket;
    emitAnswer("battle-1", "question-1", 2);
    expect(socket.emit).toHaveBeenCalledWith("player:answer", {
      gameId: "battle-1", questionId: "question-1", answer: 2, answerIndex: 2, timestamp: Date.now(),
    });
  });

  it("keeps server reveal metadata instead of inventing a letter for nonnumeric answers", () => {
    const socket = connectSocket("player-1", "محارب", "test-token", true) as unknown as FakeSocket;
    socket.dispatch("game:answerResult", {
      userId: "player-1", correct: false, scoreDelta: 0, newScore: 0, correctIndex: -1, correctAnswer: "الدوحة",
    });
    expect(useGameStore.getState().lastAnswerResult?.correctAnswer).toBe("الدوحة");
    expect(useGameStore.getState().status).toBe(GameStatus.AnswerReveal);
    expect(useGameStore.getState().toasts[0].message).toContain("الدوحة");
    expect(useGameStore.getState().toasts[0].message).not.toContain("@");
  });
});

describe("Time Warp deadline", () => {
  it("extends the same clock used by the game timer and resets for the next question", () => {
    const store = useGameStore.getState();
    store.setQuestion(question, 1, 8);
    jest.advanceTimersByTime(10000);
    store.applyTimeWarpBonus(5);
    expect(useGameStore.getState().timeWarpBonusSeconds).toBe(5);
    expect(useGameStore.getState().timeLeft).toBe(25);
    store.applyTimeWarpBonus(5);
    expect(useGameStore.getState().timeWarpBonusSeconds).toBe(5);
    store.setQuestion({ ...question, id: "question-5" }, 2, 8);
    expect(useGameStore.getState().timeWarpBonusSeconds).toBe(0);
  });

  it("recovers the granted extension from the server effect expiry", () => {
    const startedAt = Date.now() - 10000;
    useGameStore.getState().syncRoom(room({
      currentQuestion: question,
      questionStartedAt: startedAt,
      activeEffects: [{ type: PowerUpType.TimeWarp, sourceUserId: "player-1", expiresAt: startedAt + 35000 }],
    }));
    expect(useGameStore.getState().timeWarpBonusSeconds).toBe(5);
    expect(useGameStore.getState().timeLeft).toBe(25);
  });
});

it("coalesces identical notifications and expires distinct simultaneous notifications independently", () => {
  jest.useFakeTimers();
  try {
    useGameStore.setState({ toasts: [] });
    const { addToast, removeToast } = useGameStore.getState();
    addToast("info", "Your turn");
    addToast("info", "Your turn");
    expect(useGameStore.getState().toasts).toHaveLength(1);
    addToast("info", "Country claimed");
    addToast("success", "Recorded");
    const [first, second] = useGameStore.getState().toasts;
    expect(first.message).toBe("Country claimed");
    expect(first.id).not.toBe(second.id);
    removeToast(first.id);
    expect(useGameStore.getState().toasts.map(item => item.message)).toEqual(["Recorded"]);
    jest.advanceTimersByTime(3000);
    expect(useGameStore.getState().toasts).toEqual([]);
  } finally {
    jest.useRealTimers();
  }
});
