// ============================================================
// Core Enums
// ============================================================

export * from "./enums";
export * from "./territories";

import {
  Difficulty,
  GameMode,
  GameStatus,
  PowerUpType,
  QuestionCategory,
  QuestionTopic,
  ContentSafetyLevel,
  SafetyLevel,
  QuestionType,
} from "./enums";

// ============================================================
// Question Types
// ============================================================

export interface Question {
  id: string;
  text: string;
  options: string[];
  correctIndex: number;
  category: string;
  difficulty: Difficulty;
  timeLimit: number;
}

export interface MultilingualText {
  en: string;
  ar: string;
}

export interface MultilingualChoices {
  en: string[];
  ar: string[];
}

export interface MultilingualQuestion {
  id?: string;
  category: QuestionCategory;
  topic: QuestionTopic;
  difficulty: Difficulty;
  text: MultilingualText;
  choices: MultilingualChoices;
  correctIndex: number;
  explanation?: MultilingualText;
  reference?: string;
  sourceType: "verified" | "ai_generated" | "hybrid";
  safetyLevel: ContentSafetyLevel;
  metadata?: {
    verifiedBy?: string;
    aiModel?: string;
    generationDate?: string;
    validationScore?: number;
  };
}

export interface ClientQuestion {
  id: string;
  category: string;
  topic?: string;
  subtopic?: string;
  difficulty: Difficulty;
  timeLimit: number;
  
  // Question type - defines the format
  type?: QuestionType;  // Defaults to MultipleChoice if not specified

  // Primary runtime fields used across web/api
  text: string;                          // Question text (with [BLANK] for fill_blank)
  options: string[];                     // Available options
  
  // Type-specific fields
  correctIndex?: number;                 // For MultipleChoice, TrueFalse, media questions
  correctIndices?: number[];             // For MultiSelect (multiple correct answers)
  correctOrder?: number[];              // For Ordering (correct sequence)
  correctAnswer?: string;                // For FillBlank (text answer)
  acceptedAnswers?: string[];            // For FillBlank (alternative spellings)
  
  // Media attachments - REAL audio, images, video
  imageUrl?: string;                     // For ImageQuestion - actual photo/illustration
  audioUrl?: string;                     // For AudioQuestion - actual sound file
  videoUrl?: string;                     // For VideoQuestion - actual video clip
  optionImages?: string[];               // Images for options
  
  // Hints and explanations
  hint?: string;                         // Optional hint for player
  explanation?: string;                  // Explanation shown after answering
  
  // Optional bilingual payload fields (legacy/new consumers)
  textEn?: string;
  textAr?: string;
  optionsEn?: string[];
  optionsAr?: string[];
  explanationEn?: string;
  explanationAr?: string;
  hintEn?: string;
  hintAr?: string;

  // Power-up effects active on this question
  activePowerUps?: ActivePowerUpEffect[];
}

export type SubmittedAnswer = number | string | number[];
export interface AnswerReveal {
  correct: boolean;
  correctIndex: number;
  correctIndices?: number[];
  correctOrder?: number[];
  correctAnswer?: string;
}
export type SafeClientQuestion = Omit<ClientQuestion,
  "correctIndex" | "correctIndices" | "correctOrder" | "correctAnswer" | "acceptedAnswers" |
  "explanation" | "explanationEn" | "explanationAr">;

// Explicitly allow presentation fields. Answer keys and future server metadata
// cannot accidentally cross the question/reconnection boundary.
export function toSafeClientQuestion(question: ClientQuestion): SafeClientQuestion {
  const safe: SafeClientQuestion = {
    id: question.id, category: question.category, difficulty: question.difficulty,
    timeLimit: question.timeLimit, text: question.text, options: [...question.options],
  };
  const optionalFields = [
    "topic", "subtopic", "type", "imageUrl", "audioUrl", "videoUrl", "optionImages", "hint",
    "textEn", "textAr", "optionsEn", "optionsAr", "hintEn", "hintAr", "activePowerUps",
  ] as const;
  for (const field of optionalFields) {
    if (question[field] !== undefined) (safe as unknown as Record<string, unknown>)[field] = question[field];
  }
  return safe;
}

export function toClientQuestion(
  question: MultilingualQuestion,
  lang: "en" | "ar" = "en"
): ClientQuestion & { correctIndex: number } {
  return {
    id: question.id ?? `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    category: question.category,
    topic: question.topic,
    difficulty: question.difficulty,
    timeLimit: getTimeLimitForDifficulty(question.difficulty),
    text: question.text[lang],
    options: question.choices[lang],
    textEn: question.text.en,
    textAr: question.text.ar,
    optionsEn: question.choices.en,
    optionsAr: question.choices.ar,
    explanationEn: question.explanation?.en,
    explanationAr: question.explanation?.ar,
    correctIndex: question.correctIndex,
  };
}

function getTimeLimitForDifficulty(difficulty: Difficulty): number {
  switch (difficulty) {
    case Difficulty.Novice:
      return 30;
    case Difficulty.Scholar:
      return 25;
    case Difficulty.Sage:
      return 20;
    case Difficulty.Master:
      return 15;
    case Difficulty.Legend:
      return 12;
    default:
      return 25;
  }
}

// ============================================================
// Game State Types
// ============================================================

export interface ActivePowerUpEffect {
  type: PowerUpType;
  sourceUserId: string;
  targetUserId?: string;
  expiresAt?: number;
}

export interface PlayerState {
  userId: string;
  username: string;
  avatar?: string;
  score: number;
  rank: number | string;
  streak: number;
  isEliminated: boolean;
  isConnected: boolean;
  powerUpInventory: PowerUpType[];
  team?: string;
  isBot?: boolean;
}

export interface ChatMessage {
  id: string;
  userId: string;
  username: string;
  message: string;
  timestamp: number;
  isSystem?: boolean;
}

export interface CustomGameSettings {
  name: string;
  rounds: number;
  timePerQuestion: number;
  difficulty: Difficulty;
  enabledPowerUps: PowerUpType[];
  maxPlayers: number;
  categoryFilter: string | null;
}

export const DEFAULT_CUSTOM_SETTINGS: CustomGameSettings = {
  name: "Custom Battle",
  rounds: 10,
  timePerQuestion: 15,
  difficulty: Difficulty.Scholar,
  enabledPowerUps: [PowerUpType.Shield, PowerUpType.FiftyFifty, PowerUpType.DoubleDown,
    PowerUpType.Freeze, PowerUpType.Sandstorm, PowerUpType.Steal],
  maxPlayers: 8,
  categoryFilter: null,
};

export interface GameRoom {
  gameId: string;
  joinCode: string;
  hostId: string;
  mode: GameMode;
  difficulty: Difficulty;
  status: GameStatus;
  players: Record<string, PlayerState>;
  currentRound: number;
  totalRounds: number;
  maxPlayers: number;
  customSettings?: CustomGameSettings;
  category?: string;
  subcategory?: string;
  language?: "en" | "ar";
  createdAt?: number;
  password?: string; // For private rooms
  isPrivate?: boolean;
  chat?: ChatMessage[]; // Room chat messages
  readyPlayers?: string[]; // Players who are ready
}

export interface TeamScoreState {
  red: { players: string[]; score: number };
  blue: { players: string[]; score: number };
}

export const CHAOS_VOTE_OPTIONS = ["FORGIVE", "REDUCE_SCORE"] as const;
export type ChaosVote = typeof CHAOS_VOTE_OPTIONS[number];

export interface ChaosDramaSnapshot {
  id: string;
  type: string;
  playerId: string;
  username: string;
  expiresAt: number;
}

export interface ChaosClientSnapshot {
  serverNow?: number;
  gameId: string;
  level: number;
  state: "CALM" | "UNSTABLE" | "CHAOTIC" | "INSANITY" | "ANARCHY";
  personality: "TRICKSTER" | "AGGRESSIVE" | "RANDOM" | "REVENGE";
  pendingDrama: ChaosDramaSnapshot | null;
  votingSession: {
    dramaEventId: string;
    targetPlayerId: string;
    targetUsername: string;
    durationMs: number;
    endsAt: number;
    timeRemainingMs: number;
    totalVotes: number;
    options: ChaosVote[];
    canVote: boolean;
    hasVoted: boolean;
  } | null;
  activeTrap: {
    targetPlayerId: string;
    targetUsername: string;
    level: number;
    isTarget: boolean;
  } | null;
  evaluatingTrap: boolean;
}

export interface SyncedGameRoom extends Omit<GameRoom, "players"> {
  serverNow?: number;
  players: PlayerState[];
  chaos?: ChaosClientSnapshot | null;
  activeEffects?: ActivePowerUpEffect[];
  currentQuestion?: SafeClientQuestion | null;
  questionStartedAt?: number;
  eliminatedOptions?: number[];
  selectedAnswer?: SubmittedAnswer | null;
  answeredAt?: number | null;
  lastAnswerResult?: AnswerReveal | null;
  finalResults?: FinalResult[];
  powerUpSelection?: {
    availablePowerUps: PowerUpType[];
    selectedPowerUps: PowerUpType[];
    maxSelections: number;
    timeLeft: number;
    isSelecting: boolean;
  };
  teams?: TeamScoreState;
  territories?: Record<string, string | null>;
  playerTerritories?: Record<string, string[]>;
}

export interface PowerUpAppliedPayload extends ActivePowerUpEffect {
  eliminatedIndices?: number[];
}

export interface PowerUpBlockedPayload {
  gameId: string;
  questionId: string;
  type: PowerUpType;
  sourceUserId: string;
  targetUserId: string;
  shieldExpiresAt?: number;
}

// Conquest mode types
export interface ConquestTerritoryData {
  id: string;
  name: string;
  nameAr: string;
  icon: string;
  adjacentIds: string[];
}

export interface ConquestDuelQuestion {
  id: string;
  text: string;
  options: string[];
  timeLimit: number;
}

export interface ConquestClientState {
  serverNow?: number;
  territories: Record<string, string | null>;      // territoryId -> ownerId
  fortHealth: Record<string, number>;              // playerId -> 1-3
  fortTerritoryId: Record<string, string>;         // playerId -> their fort's territory id
  turnOrder: string[];
  currentTurnIndex: number;
  phase: 'draft' | 'draft_selection' | 'select_target' | 'battle' | 'rebuild' | 'ended';
  eliminatedPlayers: string[];
  draftPhase?: {
    currentRound: number;
    questionStartedAt?: number;
    questionEndsAt?: number;
    selectedAnswer?: number | null;
    answeredAt?: number | null;
    pickTurnId?: string | null;
    pickEndsAt?: number | null;
    question: ConquestDuelQuestion | null;
    answered: number;
    totalPlayers: number;
    pickOrder: string[];
    currentPickerIndex: number;
    availableTerritories: string[];
    picksRemaining: Record<string, number>;
  } | null;
  currentBattle: {
    attackerId: string;
    defenderId: string;
    targetTerritoryId: string;
    isAttackingFort: boolean;
    question: ConquestDuelQuestion;
    questionStartedAt?: number;
    questionEndsAt?: number;
    selectedAnswer?: number | null;
    attackerAnswered: boolean;
    defenderAnswered: boolean;
    consecutiveCorrect: number;
  } | null;
  rebuildSession: {
    playerId: string;
    question: ConquestDuelQuestion;
    questionStartedAt?: number;
    questionEndsAt?: number;
    answered: boolean;
  } | null;
}

// Invasion Mode State (Phase 2 of conquest)
export interface InvasionClientState {
  serverNow?: number;
  territories: {
    id: string | number;
    ownerId: string | null;
    troopCount: number;
    name?: string;
    nameAr?: string;
    path?: string;
    center?: { x: number; y: number };
  }[];
  currentRound: number;
  totalRounds: number;
  phase: 'question' | 'ranking' | 'selection' | 'ended';
  currentQuestion: { id: string; text: string; options: string[]; timeLimit: number; } | null;
  questionStartedAt?: number;
  selectedAnswer?: number | null;
  answeredAt?: number | null;
  currentTurn?: string | null;
  picksRemaining?: number;
  selectableTerritories?: number[];
  lastRanking: { playerId: string; playerName: string; rank: number; picks: number; responseTimeMs: number; }[];
  selectionPhase: {
    isActive: boolean;
    pickingPlayerId: string | null;
    picksRemaining: number;
    turnIndex: number;
  };
}

// ============================================================
// Socket Event Contracts
// ============================================================

export interface ServerToClientEvents {
  "game:state": (state: unknown) => void;
  "game:error": (data: { message: string }) => void;
  "game:countdown": (data: { seconds: number }) => void;
  "game:question": (data: {
    serverNow?: number;
    questionStartedAt?: number;
    question: SafeClientQuestion;
    round: number;
    totalRounds: number;
  }) => void;
  "game:answerAccepted": (data: {
    gameId: string;
    questionId: string;
    round: number;
    answer: SubmittedAnswer;
    answeredAt: number;
  }) => void;
  "game:answerResult": (data: {
    userId: string;
    correct: boolean;
    scoreDelta: number;
    newScore: number;
    correctIndex: number;
    correctIndices?: number[];
    correctOrder?: number[];
    correctAnswer?: string;
  }) => void;
  "game:scoreboard": (data: { players: PlayerState[] }) => void;
  "game:playerEliminated": (data: { userId: string; reason: string }) => void;
  "game:powerUpApplied": (
    data: PowerUpAppliedPayload
  ) => void;
  "game:powerUpBlocked": (data: PowerUpBlockedPayload) => void;
  "game:end": (data: {
    results: Array<{
      userId: string;
      username: string;
      score: number;
      rank: number;
      correctAnswers: number;
      totalAnswers: number;
      avgAnswerTime: number;
      xpEarned: number;
    }>;
    xpAwarded: number;
    resultsPersisted?: boolean;
  }) => void;
  "game:emote": (data: { userId: string; emote: string }) => void;
  "game:message": (data: {
    userId: string;
    username: string;
    message: string;
    timestamp: number;
  }) => void;
  "game:stateSync": (data: {
    room: SyncedGameRoom;
  }) => void;
  "game:playerJoined": (data: { player: PlayerState }) => void;
  "game:playerLeft": (data: { userId: string; retained?: boolean }) => void;
  // PowerUp selection phase
  "game:powerUpSelectStart": (data: {
    availablePowerUps: PowerUpType[];
    maxSelections: number;
    timeLimit: number;
  }) => void;
  "game:powerUpSelected": (data: {
    userId: string;
    powerUp: PowerUpType;
    remainingSlots: number;
  }) => void;
  "game:powerUpSelectEnd": (data: {
    selections: Record<string, PowerUpType[]>;
  }) => void;
  "game:teamScores": (data: {
    red: TeamScoreState["red"];
    blue: TeamScoreState["blue"];
  }) => void;
  "game:territoryCaptured": (data: {
    territoryId: string;
    capturedBy: string;
    playerName: string;
  }) => void;
  "game:territoryState": (data: {
    territories: Record<string, string | null>;
    playerTerritories: Record<string, string[]>;
  }) => void;
  // Chat
  "game:chat": (data: ChatMessage) => void;
  // Ready check
  "game:playerReady": (data: { userId: string; isReady: boolean }) => void;
  "game:allPlayersReady": () => void;
  // Spectator
  "game:spectatorJoined": (data: { spectatorId: string; spectatorCount: number }) => void;
  "game:spectatorLeft": (data: { spectatorId: string; spectatorCount: number }) => void;
  // Reconnect
  "game:reconnected": (data: { gameId: string; state: SyncedGameRoom }) => void;
  // Question review
  "game:questionReview": (data: {
    question: ClientQuestion;
    correctIndex: number;
    explanation?: { en?: string; ar?: string };
    playerAnswers: Record<string, number>;
  }) => void;
  // Conquest events
  "conquest:state": (data: ConquestClientState) => void;
  "conquest:turnStart": (data: { playerId: string; playerName: string }) => void;
  "conquest:duelResult": (data: {
    attackerWon: boolean;
    attackerCorrect: boolean;
    defenderCorrect: boolean;
    correctIndex: number;
    capturedTerritoryId?: string;
    fortDamage?: number;
    eliminatedPlayerId?: string;
    tieBreaker?: boolean;
  }) => void;
  "conquest:rebuildResult": (data: {
    playerId: string;
    success: boolean;
    correctIndex: number;
    newHealth: number;
  }) => void;
  // Conquest Draft Phase events (Splitting the world)
  "conquest:draftQuestion": (data: {
    round: number;
    questionStartedAt?: number;
    questionEndsAt?: number;
    question: { id: string; text: string; options: string[]; timeLimit: number };
  }) => void;
  "conquest:draftRanking": (data: {
    round: number;
    ranking: { playerId: string; playerName: string; rank: number; picks: number; correct: boolean; responseTimeMs: number | null }[];
    pickOrder: { playerId: string; playerName: string; picksRemaining: number }[];
  }) => void;
  "conquest:draftPickTurn": (data: {
    playerId: string;
    playerName: string;
    picksRemaining: number;
    availableTerritories: string[];
    turnId?: string;
    endsAt?: number;
  }) => void;
  "conquest:territoryClaimed": (data: {
    territoryId: string;
    playerId: string;
    playerName: string;
    isFort: boolean;
  }) => void;
  "conquest:draftComplete": (data: {
    territories: Record<string, string | null>;
    playerTerritories: Record<string, string[]>;
  }) => void;
  // Invasion events (Phase 2 of conquest)
  "invasion:init": (data: { gameId: string; playerIds: string[]; totalRounds?: number }) => void;
  "invasion:state": (data: InvasionClientState) => void;
  "invasion:roundStart": (data: {
    serverNow?: number;
    questionStartedAt?: number;
    round: number;
    totalRounds: number;
    question: { id: string; text: string; options: string[]; timeLimit: number; };
  }) => void;
  "invasion:ranking": (data: {
    ranking: { playerId: string; playerName: string; rank: number; picks: number; responseTimeMs: number; }[];
    correctAnswer?: number;
  }) => void;
  "invasion:turn": (data: {
    playerId: string;
    playerName: string;
    picksRemaining: number;
    selectableTerritories?: number[];
    timeLimit?: number;
  }) => void;
  "invasion:territoryUpdate": (
    data:
      | { territories: { id: string | number; ownerId: string | null; troopCount: number; }[] }
      | { territoryId: string | number; ownerId: string | null; troopCount: number; conquered?: boolean }
  ) => void;
  "invasion:gameEnd": (data: {
    winnerId?: string;
    winnerName?: string;
    finalTerritories?: Record<string, number>;
    scores?: Record<string, number>;
    winner?: { playerId: string; playerName?: string };
  }) => void;
  // CHAOS mode events
  "chaos:init": (data: {
    chaosLevel: number;
    chaosState: string;
    personality: string;
    message: string;
  }) => void;
  "chaos:drama": (data: {
    id: string;
    type: string;
    playerId: string;
    username: string;
  }) => void;
  "chaos:votingStart": (data: {
    dramaEventId: string;
    targetPlayerId: string;
    targetUsername: string;
    duration: number;
    endsAt?: number;
    options: string[];
  }) => void;
  "chaos:votingUpdate": (data: {
    dramaEventId?: string;
    totalVotes: number;
    voteCounts: Record<string, number>;
    timeRemaining: number;
  }) => void;
  "chaos:votingComplete": (data: {
    dramaEventId?: string;
    result: string;
    targetPlayerId: string;
    targetUsername: string;
    voteCounts: Record<string, number>;
    scorePenalty?: number;
  }) => void;
  "chaos:voteConfirmed": (data: { vote: string; dramaEventId?: string }) => void;
  "chaos:trapActivated": (data: {
    targetPlayerId: string;
    targetUsername: string;
    trapLevel: number;
    message: string;
  }) => void;
  "chaos:evaluating": (data: {
    message: string;
    correctRatio: number;
    playerCount: number;
  }) => void;
  "chaos:result": (data: {
    outcome: string;
    title: string;
    emoji: string;
    color: string;
    correctRatio: number;
    targetUsername: string;
    heroUsername?: string;
    playerResults: any[];
    summary: string;
  }) => void;
  "chaos:state": (data: ChaosClientSnapshot) => void;
  "chaos:advantages": (data: {
    timeBonus: number;
    eliminatedOptions: number;
  }) => void;
}

export interface ClientToServerEvents {
  "clock:sync": (acknowledge: (sample: { serverNow: number }) => void) => void;
  "game:join": (
    data: { joinCode?: string; gameId?: string; userId?: string; username?: string; password?: string },
    cb?: (response: JoinResponse) => void
  ) => void;
  "game:start": (
    data: { gameId: string },
    cb?: (response: AckResponse) => void
  ) => void;
  "game:answer": (data: {
    gameId: string;
    questionId: string;
    answerIndex: number;
    clientTimestamp: number;
  }) => void;
  "player:answer": (data: {
    gameId: string;
    questionId: string;
    answer?: SubmittedAnswer;
    answerIndex?: number;
    timestamp: number;
  }) => void;
  "game:emote": (data: { gameId: string; emote: string }) => void;
  "game:message": (data: { gameId: string; message: string }) => void;
  "game:usePowerUp": (
    data: { gameId: string; type: PowerUpType; targetUserId?: string },
    cb?: (response: AckResponse) => void
  ) => void;
  "player:powerup": (
    data: { gameId: string; type: PowerUpType; targetUserId?: string },
    cb?: (response: AckResponse) => void
  ) => void;
  "game:leave": (data: { gameId: string }) => void;
  "game:spectate": (data: { gameId: string; password?: string }, cb?: (response: AckResponse) => void) => void;
  // PowerUp selection
  "game:selectPowerUp": (
    data: { gameId: string; powerUp: PowerUpType },
    cb?: (response: AckResponse & { remainingSlots?: number }) => void
  ) => void;
  "game:confirmPowerUpSelection": (
    data: { gameId: string },
    cb?: (response: AckResponse) => void
  ) => void;
  // Conquest events
  "conquest:attack": (
    data: { gameId: string; targetTerritoryId: string; categoryId?: string },
    cb?: (res: AckResponse) => void
  ) => void;
  "conquest:duelAnswer": (data: { gameId: string; answerIndex: number }) => void;
  "conquest:rebuild": (
    data: { gameId: string },
    cb?: (res: AckResponse) => void
  ) => void;
  "conquest:rebuildAnswer": (data: { gameId: string; answerIndex: number }) => void;
  "conquest:draftAnswer": (
    data: { gameId: string; answerIndex: number; responseTimeMs: number; questionId?: string; round?: number },
    cb?: (res: AckResponse) => void
  ) => void;
  "conquest:selectDraftTerritory": (
    data: { gameId: string; territoryId: string; turnId?: string },
    cb?: (res: AckResponse) => void
  ) => void;
  "conquest:answer": (data: { gameId: string; answerIndex: number; responseTimeMs: number }) => void;
  "conquest:selectTarget": (data: { gameId: string; territoryId: string }) => void;
  "conquest:selectRebuild": (data: { gameId: string }) => void;
  // Invasion events (Phase 2 of conquest)
  "invasion:init": (
    data: { gameId: string; playerIds: string[]; totalRounds?: number },
    cb?: (res: AckResponse) => void
  ) => void;
  "invasion:startRound": (data: { gameId: string }) => void;
  "invasion:answer": (data: { gameId: string; answer: number; responseTimeMs: number }) => void;
  "invasion:selectTerritory": (
    data: { gameId: string; territoryId: string | number },
    cb?: (res: AckResponse) => void
  ) => void;
  "invasion:getState": (
    data: { gameId: string },
    cb?: (res: { success: boolean; state?: InvasionClientState }) => void
  ) => void;
  // CHAOS mode events
  "chaos:init": (data: { gameId: string; personality: string }) => void;
  "chaos:drama": (data: { gameId: string; type: string }) => void;
  "chaos:startVoting": (
    data: { gameId: string; dramaEventId: string; targetPlayerId?: string; targetUsername?: string },
    cb?: (response: AckResponse) => void
  ) => void;
  "chaos:vote": (
    data: { gameId: string; dramaEventId: string; vote: ChaosVote },
    cb?: (response: AckResponse) => void
  ) => void;
  "chaos:activateTrap": (data: { gameId: string; targetPlayerId: string }) => void;
  "chaos:answer": (data: { gameId: string; questionId: string; answerIndex: number; mode: string }) => void;
  "chaos:evaluateTrap": (data: { gameId: string }) => void;
  "chaos:getState": (data: { gameId: string }) => void;
  "chaos:getAdvantages": (data: { gameId: string }) => void;
}

// ============================================================
// API Response Types
// ============================================================

export interface JoinResponse {
  success: boolean;
  room?: Pick<
    GameRoom,
    "gameId" | "joinCode" | "hostId" | "mode" | "difficulty" | "status" | "maxPlayers" | "totalRounds" | "category" | "language"
  >;
  players?: PlayerState[];
  error?: string;
  code?: "PASSWORD_REQUIRED" | "INVALID_PASSWORD" | "RATE_LIMITED";
}

export interface AckResponse {
  success: boolean;
  error?: string;
  code?: "PASSWORD_REQUIRED" | "INVALID_PASSWORD" | "RATE_LIMITED";
}

export interface SavedGameResults {
  gameId: string;
  mode: GameMode;
  difficulty: Difficulty;
  language: "en" | "ar";
  totalRounds: number;
  endedAt: string;
  results: FinalResult[];
}

export interface FinalResult {
  userId: string;
  username: string;
  avatar?: string;
  score: number;
  rank: number;
  correctAnswers: number;
  totalAnswers: number;
  avgAnswerTime: number;
  xpEarned: number;
}

// ============================================================
// Config & Scoring
// ============================================================

export const CATEGORY_SAFETY_MAP: Record<QuestionCategory, SafetyLevel> = {
  [QuestionCategory.Anime]: SafetyLevel.LEVEL_1_AI_SAFE,
  [QuestionCategory.Movies]: SafetyLevel.LEVEL_1_AI_SAFE,
  [QuestionCategory.TVSeries]: SafetyLevel.LEVEL_1_AI_SAFE,
  [QuestionCategory.Games]: SafetyLevel.LEVEL_1_AI_SAFE,
  [QuestionCategory.Music]: SafetyLevel.LEVEL_1_AI_SAFE,
  [QuestionCategory.InternetCulture]: SafetyLevel.LEVEL_1_AI_SAFE,
  [QuestionCategory.Technology]: SafetyLevel.LEVEL_1_AI_SAFE,
  [QuestionCategory.Mathematics]: SafetyLevel.LEVEL_1_AI_SAFE,
  [QuestionCategory.Logic]: SafetyLevel.LEVEL_1_AI_SAFE,
  [QuestionCategory.History]: SafetyLevel.LEVEL_2_CONTROLLED,
  [QuestionCategory.Sports]: SafetyLevel.LEVEL_2_CONTROLLED,
  [QuestionCategory.General]: SafetyLevel.LEVEL_2_CONTROLLED,
  [QuestionCategory.Science]: SafetyLevel.LEVEL_2_CONTROLLED,
  [QuestionCategory.Language]: SafetyLevel.LEVEL_2_CONTROLLED,
  [QuestionCategory.Islamic]: SafetyLevel.LEVEL_3_VERIFIED,
  [QuestionCategory.Comics]: SafetyLevel.LEVEL_1_AI_SAFE,
  [QuestionCategory.Streaming]: SafetyLevel.LEVEL_1_AI_SAFE,
  [QuestionCategory.CurrentAffairs]: SafetyLevel.LEVEL_2_CONTROLLED,
};

export const CATEGORY_SAFETY_LEVELS: Record<QuestionCategory, ContentSafetyLevel> = {
  [QuestionCategory.Anime]: ContentSafetyLevel.FullAI,
  [QuestionCategory.Movies]: ContentSafetyLevel.FullAI,
  [QuestionCategory.TVSeries]: ContentSafetyLevel.ControlledAI,
  [QuestionCategory.Games]: ContentSafetyLevel.FullAI,
  [QuestionCategory.Music]: ContentSafetyLevel.FullAI,
  [QuestionCategory.InternetCulture]: ContentSafetyLevel.FullAI,
  [QuestionCategory.Technology]: ContentSafetyLevel.FullAI,
  [QuestionCategory.Mathematics]: ContentSafetyLevel.FullAI,
  [QuestionCategory.Logic]: ContentSafetyLevel.FullAI,
  [QuestionCategory.History]: ContentSafetyLevel.ControlledAI,
  [QuestionCategory.Sports]: ContentSafetyLevel.ControlledAI,
  [QuestionCategory.General]: ContentSafetyLevel.ControlledAI,
  [QuestionCategory.Science]: ContentSafetyLevel.ControlledAI,
  [QuestionCategory.Language]: ContentSafetyLevel.ControlledAI,
  [QuestionCategory.Islamic]: ContentSafetyLevel.StrictVerified,
  [QuestionCategory.Comics]: ContentSafetyLevel.FullAI,
  [QuestionCategory.Streaming]: ContentSafetyLevel.FullAI,
  [QuestionCategory.CurrentAffairs]: ContentSafetyLevel.ControlledAI,
};

export const DIFFICULTY_MULTIPLIER: Record<Difficulty, number> = {
  [Difficulty.Novice]: 1,
  [Difficulty.Scholar]: 1.5,
  [Difficulty.Sage]: 2,
  [Difficulty.Master]: 3,
  [Difficulty.Legend]: 5,
};

export const BASE_SCORE = 1000;
export const TIME_BONUS_FACTOR = 0.5;

export const GAME_MODE_CONFIG: Record<
  GameMode,
  { maxPlayers: number; rounds: number; hasPowerUps: boolean; description: string }
> = {
  // Classic: Solo or multi-player, standard quiz battle
  [GameMode.Classic]: { maxPlayers: 8, rounds: 15, hasPowerUps: true, description: "Every warrior for themselves" },

  // Survival: Last player standing — elimination on wrong answer
  [GameMode.Survival]: { maxPlayers: 10, rounds: 25, hasPowerUps: true, description: "Elimination until one remains" },

  // Conquest: Territory control mode
  [GameMode.Conquest]: { maxPlayers: 8, rounds: 12, hasPowerUps: true, description: "Conquer the map" },

  // Chaos: Unpredictable social drama mode with voting & traps
  [GameMode.Chaos]: { maxPlayers: 8, rounds: 15, hasPowerUps: true, description: "Expect the unexpected" },

  // Custom: Host configures everything (teams, players, rounds, powerups)
  [GameMode.Custom]: { maxPlayers: 20, rounds: 15, hasPowerUps: true, description: "Host chooses all settings" },
};

export * from "./quotes";
export * from "./characters";

export * from "./questionAvailability";
