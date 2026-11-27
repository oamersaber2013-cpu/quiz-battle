import { FastifyPluginAsync } from "fastify";
import { nanoid } from "nanoid";
import { z } from "zod";
import {
  GameMode,
  GameStatus,
  Difficulty,
  GAME_MODE_CONFIG,
  getPlayableDifficulties, normalizeQuestionCategory,
} from "@quiz-battle/shared";
import { prisma } from "@quiz-battle/db";
import { DEFAULT_CUSTOM_SETTINGS, PowerUpType, type CustomGameSettings } from "@quiz-battle/shared";
import { KEYS } from "../lib/redis";
import { hasCuratedQuestions } from "../lib/questions";
import { getActiveGame, setActiveGame } from "../lib/gameOrchestrator";
import type { JWTPayload } from "./auth";
import { hasRoomAccess, protectRoom, validRoomPassword } from "../lib/roomAccess";

// Local fallback for join code resolution (works without Redis)
const localJoinCodes = new Map<string, string>(); // code -> gameId

const customSettingsSchema = z.object({
  name: z.string().trim().min(1).max(60).default(DEFAULT_CUSTOM_SETTINGS.name),
  rounds: z.number().int().min(1).max(30).default(DEFAULT_CUSTOM_SETTINGS.rounds),
  timePerQuestion: z.number().int().min(5).max(60).default(DEFAULT_CUSTOM_SETTINGS.timePerQuestion),
  difficulty: z.nativeEnum(Difficulty).default(DEFAULT_CUSTOM_SETTINGS.difficulty),
  enabledPowerUps: z.array(z.nativeEnum(PowerUpType).refine(power => power !== PowerUpType.DoublePick,
    "Double pick is not supported in Custom battles")).max(8)
    .transform(powers => [...new Set(powers)]).default(DEFAULT_CUSTOM_SETTINGS.enabledPowerUps),
  maxPlayers: z.number().int().min(2).max(20).default(DEFAULT_CUSTOM_SETTINGS.maxPlayers),
  categoryFilter: z.string().trim().min(1).max(100).nullable().default(null),
});

const createRoomSchema = z.object({
  mode: z.nativeEnum(GameMode), difficulty: z.nativeEnum(Difficulty),
  rounds: z.number().int().min(1).max(15).optional(),
  categories: z.array(z.string().min(1).max(100)).max(100).optional(),
  subcategories: z.array(z.string().min(1).max(100)).max(200).optional(),
  language: z.enum(["en", "ar"]).optional(), username: z.string().max(100).optional(),
  userId: z.string().optional(), password: z.string().optional(), isPrivate: z.boolean().optional(),
  customSettings: customSettingsSchema.optional(),
}).passthrough();

function generateJoinCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function getCreditTier(totalRounds: number): "short" | "long" {
  if (totalRounds <= 5) return "short";
  return "long";
}

export const gamesRouter: FastifyPluginAsync = async (app) => {
  // POST /api/games — Create a game room
  app.post<{
    Body: {
      mode: GameMode;
      difficulty: Difficulty;
      rounds?: number; // 1-15 rounds, host can customize
      categories?: string[];
      subcategories?: string[];
      language?: "en" | "ar";
      userId?: string;
      username?: string;
      password?: string; // For private rooms
      isPrivate?: boolean;
    };
  }>("/", { onRequest: [app.authenticate] }, async (req, reply) => {
    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: "Invalid room configuration" });
    const body = parsed.data;
    const { mode, rounds, password, isPrivate } = body;
    if (body.customSettings && mode !== GameMode.Custom) {
      return reply.status(400).send({ error: "Custom settings require Custom mode" });
    }
    const customSettings = mode === GameMode.Custom ? customSettingsSchema.parse(body.customSettings || {
      ...DEFAULT_CUSTOM_SETTINGS, difficulty: body.difficulty, ...(rounds === undefined ? {} : { rounds }),
    }) as CustomGameSettings : undefined;
    const difficulty = customSettings?.difficulty || body.difficulty;
    const categories = (customSettings?.categoryFilter ? [customSettings.categoryFilter]
      : body.categories?.length ? body.categories : ["general"]).map(normalizeQuestionCategory);
    const compatibleCategories = await Promise.all(categories.map(category =>
      getPlayableDifficulties([category]).includes(difficulty) || hasCuratedQuestions(category, difficulty,
        body.language || "en", mode === GameMode.Conquest || mode === GameMode.Chaos)));
    if (compatibleCategories.some(available => !available)) {
      return reply.status(400).send({ error: "No compatible questions for this category and difficulty. Choose another difficulty or mixed trivia." });
    }
    const privateRoom = !!isPrivate || !!password;
    if (privateRoom && !validRoomPassword(password)) {
      return reply.status(400).send({ error: "A private room requires a password of 1 to 72 UTF-8 bytes" });
    }
    const authUser = (req.user as Partial<JWTPayload> | undefined) ?? {};
    const userId = authUser.userId;
    const usernameInput = (body.username ?? authUser.username ?? "").trim();
    const username =
      usernameInput.length > 0
        ? usernameInput.slice(0, 20)
        : `Warrior${Math.floor(Math.random() * 9999)}`;

    if (!userId) {
      return reply.status(401).send({ error: "Unauthorized" });
    }

    if (!Object.values(GameMode).includes(mode)) {
      return reply.status(400).send({ error: "Invalid game mode" });
    }
    if (!Object.values(Difficulty).includes(difficulty)) {
      return reply.status(400).send({ error: "Invalid difficulty" });
    }

    const config = GAME_MODE_CONFIG[mode];
    let totalRounds = config.rounds;
    if (rounds !== undefined) {
      totalRounds = Math.min(Math.max(rounds, 1), 15);
    }
    if (customSettings) totalRounds = customSettings.rounds;
    const maxPlayers = customSettings?.maxPlayers || config.maxPlayers;

    const creditTier = getCreditTier(totalRounds);
    const creditUseResult = await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          hasPurchasedGame: true,
          shortGamesRemaining: true,
          longGamesRemaining: true,
        },
      });

      if (!user) {
        return { ok: false as const, statusCode: 404, error: "User not found" };
      }

      // All games require credits/subscription (no free tier)
      // For testing: Allow all games without purchase wall
      return {
        ok: true as const,
        shortGamesRemaining: user.shortGamesRemaining,
        longGamesRemaining: user.longGamesRemaining,
      };
    });

    if (!creditUseResult.ok) {
      return reply.status(creditUseResult.statusCode).send({ error: creditUseResult.error });
    }

    const redis = (app as unknown as { redis: import("../lib/redis").SafeRedis }).redis;
    let joinCode = "";
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = generateJoinCode();
      const existsInMemory = localJoinCodes.has(candidate);
      const existsInRedis = redis ? await redis.get(KEYS.joinCode(candidate)) : null;
      if (!existsInMemory && !existsInRedis) {
        joinCode = candidate;
        break;
      }
    }

    if (!joinCode) {
      return reply.status(500).send({ error: "Failed to generate unique join code" });
    }

    const gameId = nanoid(10);
    if (privateRoom) await protectRoom(gameId, password!);

    const gameState = {
      gameId,
      joinCode,
      hostId: userId,
      mode,
      difficulty,
      status: GameStatus.Lobby,
      players: {
        [userId]: {
          userId,
          username,
          score: 0,
          rank: 0,
          streak: 0,
          isEliminated: false,
          isConnected: true,
          powerUpInventory: [],
        },
      },
      questions: [],
      currentRound: 0,
      totalRounds,
      maxPlayers,
      ...(customSettings ? { customSettings } : {}),
      questionStartTime: 0,
      answersThisRound: {},
      lastAnswerByPlayer: {},
      activeEffects: [],
      categories,
      subcategories: customSettings?.categoryFilter ? undefined : body.subcategories,
      language: body.language || 'en',
      isPrivate: privateRoom,
      chat: [], // Initialize empty chat
      readyPlayers: [], // Initialize empty ready list
    };

    setActiveGame(gameId, gameState);

    // Store join code locally (always works) + Redis (if available)
    localJoinCodes.set(joinCode, gameId);
    if (redis) {
      await redis.set(KEYS.joinCode(joinCode), gameId, "EX", 7200);
    }

    return reply.status(201).send({
      gameId,
      joinCode,
      mode,
      difficulty,
      maxPlayers,
      ...(customSettings ? { customSettings } : {}),
      totalRounds,
      isPrivate: privateRoom,
      shortGamesRemaining: creditUseResult.shortGamesRemaining,
      longGamesRemaining: creditUseResult.longGamesRemaining,
    });
  });

  // GET /api/games/join/:code — Resolve join code to gameId
  app.get<{ Params: { code: string } }>("/join/:code", async (req, reply) => {
    const redis = (app as unknown as { redis: import("../lib/redis").SafeRedis }).redis;
    const code = req.params.code.toUpperCase();

    reply.header("Cache-Control", "no-store");
    const redisId = redis ? await redis.get(KEYS.joinCode(code)) : null;
    const localId = localJoinCodes.get(code);
    let game = localId ? getActiveGame(localId) : undefined;
    if (game?.joinCode !== code) {
      if (localId) localJoinCodes.delete(code);
      game = redisId ? getActiveGame(redisId) : undefined;
    }
    if (game?.joinCode === code) return reply.send({ gameId: game.gameId, isPrivate: !!game.isPrivate });
    // Redis retains the code until its TTL; a lookup must not delete a newer reservation.
    if (localId || redisId) return reply.status(410).send({ error: "Room has expired" });
    return reply.status(404).send({ error: "Game not found" });
  });

  // A direct invite can be checked before sign-in, including for private rooms.
  app.get<{ Params: { gameId: string } }>("/invite/:gameId", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const game = getActiveGame(req.params.gameId);
    if (!game) return reply.status(404).send({ error: "Game not found" });
    return reply.send({ gameId: game.gameId });
  });

  // GET /api/games/:gameId — Get game state (lobby info)
  app.get<{ Params: { gameId: string } }>("/:gameId", async (req, reply) => {
    const game = getActiveGame(req.params.gameId);
    if (!game) return reply.status(404).send({ error: "Game not found" });
    if (game.isPrivate) {
      try { await req.jwtVerify(); }
      catch { return reply.status(401).send({ error: "Unauthorized" }); }
      const userId = (req.user as Partial<JWTPayload> | undefined)?.userId;
      if (!userId || !hasRoomAccess(game, userId)) {
        return reply.status(403).send({ code: "PASSWORD_REQUIRED", error: "Join this private room with its password first" });
      }
    }
    return reply.send({
      gameId: game.gameId, joinCode: game.joinCode, hostId: game.hostId,
      mode: game.mode, difficulty: game.difficulty, status: game.status,
      currentRound: game.currentRound, totalRounds: game.totalRounds, maxPlayers: game.maxPlayers,
      language: game.language, category: game.categories?.join(", "), isPrivate: !!game.isPrivate,
      customSettings: game.customSettings,
      players: Object.values(game.players),
    });
  });

  // GET /api/games/leaderboard/global — Global leaderboard
  app.get("/leaderboard/global", async (req, reply) => {
    const entries = await prisma.$queryRaw<{ userId: string; username: string; score: bigint }[]>`
      SELECT u.id AS "userId", u.username, SUM(s.score) AS score
      FROM "User" u
      JOIN "PlayerGameStat" s ON s."userId" = u.id
      JOIN "GameSession" g ON g.id = s."gameSessionId"
      WHERE g."endedAt" IS NOT NULL
      GROUP BY u.id, u.username
      ORDER BY score DESC, u.id ASC
      LIMIT 50
    `;
    let rank = 0;
    return reply.send(entries.map((entry, index) => {
      if (!index || entry.score !== entries[index - 1].score) rank = index + 1;
      return { ...entry, score: Number(entry.score), rank };
    }));
  });

  // GET /api/games/active — Get a list of currently active games for spectating
  app.get("/active", async (req, reply) => {
    const { getAllActiveGames } = await import("../lib/gameOrchestrator");
    const games = getAllActiveGames();
    
    // Filter to only return games that are currently playing (not ended or just lobby)
    const activeGames = games
      .filter((g) => !g.isPrivate && g.status !== GameStatus.Lobby && g.status !== GameStatus.Ended)
      .map((g) => ({
        gameId: g.gameId,
        mode: g.mode,
        difficulty: g.difficulty,
        status: g.status,
        playerCount: Object.keys(g.players).length,
        maxPlayers: g.maxPlayers,
        currentRound: g.currentRound,
        totalRounds: g.totalRounds,
      }))
      .slice(0, 20); // Return top 20 active games

    return reply.send(activeGames);
  });
};
