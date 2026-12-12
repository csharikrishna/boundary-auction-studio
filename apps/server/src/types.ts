export type PlayerPrimaryImage = {
  url: string;
  sourceUrl: string;
  provider: string;
  attribution: string;
  isCutout?: boolean;
};

export type Player = {
  auctionIndex: number;
  id: string;
  name: string;
  role: string;
  basePrice: number;
  country: string;
  isCapped: boolean;
  isOverseas: boolean;
  set: string;
  previousTeam?: string;
  auctionStatus?: string;
  primaryImage?: PlayerPrimaryImage | null;
  battingStyle?: string | null;
  bowlingStyle?: string | null;
  bowlingCategory?: string | null;
  specialization?: string;
  lastLoScore?: number;
  lastAuctionPriceLakh?: number | null;
  lastAuctionTeamCode?: string | null;
  lastAuctionBidCount?: number;
  stats?: { matches?: number };
};

export type Purchase = {
  auctionPriceLakh?: number;
  auctionTeamCode?: string;
  playerIndex: number;
  playerId: string;
  playerName: string;
  teamName: string;
  teamCode: string;
  managerLabel?: string;
  role: string;
  priceLakh: number;
  priceCrore: number;
  basePriceLakh: number;
  basePriceCrore: number;
  bidCount: number;
  country: string;
  isOverseas: boolean;
  isCapped: boolean;
  auctionSet: string;
  previousTeam?: string;
  specialization?: string;
  bowlingCategory?: string | null;
  battingStyle?: string | null;
  bowlingStyle?: string | null;
  primaryImage?: PlayerPrimaryImage | null;
};

export type TeamSeed = {
  name: string;
  code: string;
  managerLabel?: string;
  playersBought: number;
  squadSlotsLeft: number;
  overseasPlayers: number;
  overseasSlotsLeft: number;
  batsmen: number;
  bowlers: number;
  allRounders: number;
  wicketkeepers: number;
  spentLakh: number;
  spentCrore: number;
  remainingLakh: number;
  remainingCrore: number;
  budgetUsedPct: number;
  averageBuyCrore: number;
  topPurchase?: string | null;
  topPurchaseCrore: number;
  totalBids: number;
};

export type AuctionSnapshot = {
  source: string;
  sourceUrl: string;
  note: string;
  capturedAt: string;
  roomId: string;
  status: string;
  currentPlayerIndex: number;
  rules: {
    mode: string;
    startingPurseLakh: number;
    bidTimerSeconds: number;
    bidIncrementLakh: number;
    maxSquadSize: number;
    maxOverseasPlayers: number;
  };
  players: Player[];
  purchases: Purchase[];
  teams: TeamSeed[];
  unsoldPlayers: Player[];
  notReachedPlayers: Player[];
  recentActivity: Array<Record<string, unknown>>;
  counts: Record<string, number>;
};

export type Franchise = {
  code: string;
  name: string;
  color?: string;
  purseLakh: number;
  spentLakh: number;
  tradeNetLakh?: number;
  /** Explicit signed change to initial purse, excluding purchases and trades. */
  purseAdjustmentLakh?: number;
  squad: Purchase[];
  playingXI?: string[];
  maxSquadSize: number;
  maxOverseasPlayers: number;
  ownerName?: string | null;
  ownerParticipantId?: string | null;
  isAiControlled?: boolean;
  /** A previously claimed franchise must retain its actual purse on takeover. */
  hasManagedBefore?: boolean;
};

export type TransferOffer = {
  revision?: string;
  id: string;
  buyerTeamCode: string;
  buyerTeamName: string;
  buyerOwnerName?: string | null;
  offerPriceLakh: number;
  counterPriceLakh?: number | null;
  note?: string;
  status: "pending" | "countered" | "accepted" | "rejected" | "withdrawn";
  createdAt: string;
  updatedAt: string;
};

export type SwapStatus = "pending" | "accepted" | "rejected" | "cancelled";

export type SwapProposal = {
  proposerConfirmed?:boolean;
  proposerConfirmedAt?:string;
  acceptedRevision?:string;
  recipientConfirmedAt?:string;
  resolutionReason?:string;
  id: string;
  revision: string;
  fromTeamCode: string;
  fromTeamName: string;
  fromManagerName: string;
  fromSeat: string;
  fromPlayerId: string;
  fromPlayerName: string;
  fromPlayerRole: string;
  fromPlayerNationality: string;
  fromPlayerIsOverseas: boolean;
  fromPlayerImage?: PlayerPrimaryImage;
  fromPlayerPriceLakh: number;
  toTeamCode: string;
  toTeamName: string;
  toManagerName: string;
  toSeat: string;
  toPlayerId: string;
  toPlayerName: string;
  toPlayerRole: string;
  toPlayerNationality: string;
  toPlayerIsOverseas: boolean;
  toPlayerImage?: PlayerPrimaryImage;
  toPlayerPriceLakh: number;
  cashDeltaLakh: number;
  note?: string;
  status: SwapStatus;
  createdAt: string;
  updatedAt: string;
};

export type TradeAgreement = { id:string; sellerManagerName?:string; buyerManagerName?:string; sellerConfirmedAt?:string; buyerConfirmedAt?:string; buyerTeamCode:string; priceLakh:number; offerId?:string; sellerConfirmed:boolean; buyerConfirmed:boolean; sellerSeat:string; buyerSeat:string; createdAt:string };

export type TransferListing = {
  resolutionReason?:string;
  revision?: string;
  auctionPriceLakh?: number;
  agreement?: TradeAgreement;
  id: string;
  playerId: string;
  playerIndex: number;
  playerName: string;
  role: string;
  country: string;
  isOverseas: boolean;
  specialization?: string;
  primaryImage?: PlayerPrimaryImage | null;
  sellerTeamCode: string;
  sellerTeamName: string;
  sellerOwnerName?: string | null;
  originalPriceLakh: number;
  askingPriceLakh: number;
  allowNegotiation: boolean;
  note?: string;
  status: "open" | "sold" | "cancelled";
  soldToTeamCode?: string | null;
  soldPriceLakh?: number | null;
  offers: TransferOffer[];
  createdAt: string;
  updatedAt: string;
};

export type CustomTeamConfig = {
  code: string;
  name: string;
  color?: string;
};

export type LastLotSummary = {
  playerName: string;
  teamCode: string | null;
  priceLakh: number;
  status: "sold" | "unsold";
  loScore?: number;
};

export type RoomParticipant = {
  id: string;
  name: string;
  teamCode: string;
  isHost: boolean;
  connected: boolean;
  joinedAt: string;
  /** Server time when the manager was last marked disconnected. */
  awaySince?: number | null;
};

export type ChatMessage = {
  roomId?: string;
  roomVersion?: number;
  roomPoolVersion?: number;
  id: string;
  senderId: string;
  senderName: string;
  teamCode: string | null;
  message: string;
  isSystem?: boolean;
  at: string;
};

export type CurrentAuction = {
  player: Player;
  status: "active" | "sold" | "unsold";
  currentBidLakh: number;
  nextBidLakh?: number;
  highestTeamCode: string | null;
  bidCount: number;
  deadlineAt: number;
};

export type AuctionEvent = {
  managerName?:string;
  id: string;
  type: string;
  message: string;
  teamCode?: string | null;
  playerName?: string;
  priceLakh?: number;
  at: string;
};

export type RoleCounts = {
  wk: number;
  bat: number;
  ar: number;
  bowl: number;
};

export type AuctionResult = {
  policy: "championship-v1";
  outcome: "champion" | "shared_champion" | "early_finish" | "no_contest";
  targetSquad: number;
  targetLineup: number;
  roleTargets: { wk: number; bat: number; ar: number; bowl: number };
  processedLots: number;
  totalLots: number;
  competingTeams: number;
  leaderCodes: string[];
  awards: Array<{ category: "balance" | "lineup" | "efficiency"; teamCodes: string[]; points: number }>;
};

export type LeaderboardEntry = {
  /** Verified evidence count among final squad members, for new policy only. */
  verifiedPlayers?: number;
  rank: number;
  teamCode: string;
  teamName: string;
  ownerName: string;
  totalScore: number;
  grade: "S" | "A" | "B" | "C" | "D";
  playersCount: number;
  overseasCount: number;
  spentLakh: number;
  remainingLakh: number;
  roleCounts: RoleCounts;
  breakdown: {
    depth: number;
    balance: number;
    starXI: number;
    efficiency: number;
  };
  bestXI: Purchase[];
  mvpSigning: Purchase | null;
  strengths: string[];
  gaps: string[];
};

export type RoomSettings = {
  bidTimerSeconds: number;
  startingPurseLakh: number;
  bidIncrementLakh: number;
  maxSquadSize: number;
  maxOverseasPlayers: number;
  auctionMode?: "mega" | "mini" | "quick";
  bidIncrementMode?: "fixed" | "ipl";
  autoAdvanceSeconds?: number;
  aiBotsEnabled?: boolean;
  aiDifficulty?: "beginner" | "pro" | "elite";
  isPrivate?: boolean;
  isOpenMatchmaking?: boolean;
  isTestRoom?: boolean;
  webhookUrl?: string;
  extraTeams?: CustomTeamConfig[];
};

export type RoomStats = {
  soldCount: number;
  unsoldCount: number;
  remainingCount: number;
  processedCount: number;
  totalSpentLakh: number;
  totalRemainingPurseLakh: number;
  totalBids: number;
  topSale: { playerName: string; teamCode: string; priceLakh: number } | null;
};

export type RoomPoolItem = Player & {
  poolStatus: "pending" | "active" | "sold" | "unsold";
  soldToTeamCode?: string | null;
  soldPriceLakh?: number | null;
};

export type RoomPoolResponse = {
  sets?:Array<{name:string;total:number;pending:number;sold:number;unsold:number;firstLot:number;lastLot:number}>;
  currentSet?:string|null;
  nextSet?:string|null;
  roomId: string;
  total: number;
  counts: {
    pending: number;
    sold: number;
    unsold: number;
    all: number;
    batsmen: number;
    bowlers: number;
    allRounders: number;
    wicketkeepers: number;
    spin: number;
    pace: number;
  };
  items: RoomPoolItem[];
};

export type BidTickDelta = {
  lastMeaningfulActivityAt?: number | null;
  inactivityWarningAt?: number | null;
  inactivityPauseAt?: number | null;
  auctionBidCounts?:Record<string,number>;
  roomId: string;
  version: number;
  serverNow: number;
  currentBidLakh: number;
  nextBidLakh: number;
  highestTeamCode: string | null;
  bidCount: number;
  deadlineAt: number;
  totalBids: number;
  topEvent?: AuctionEvent;
};

export type PresenceDelta = {
  roomId: string;
  version: number;
  serverNow: number;
  participants: RoomParticipant[];
  hostParticipantId: string | null;
  allDisconnectedAt?: number | null;
  disbandAt?: number | null;
  autoStartAt?: number | null;
  waitingExpiresAt?: number | null;
};

export type LotStateDelta = {
  lastMeaningfulActivityAt?: number | null;
  roomId: string;
  version: number;
  poolVersion: number;
  serverNow: number;
  status: RoomState["status"];
  paused?: boolean;
  pausedRemainingMs?: number | null;
  pausedReason?: "host" | "inactivity" | "disconnect" | null;
  readyAdvanceAt: number | null;
  inactivityWarningAt?: number | null;
  inactivityPauseAt?: number | null;
  disbandAt?: number | null;
  currentPlayerIndex: number;
  currentAuction: CurrentAuction | null;
  lastLot: LastLotSummary | null;
  upcomingPlayers?: Player[];
  bidTimerSeconds?: number;
  soldPurchase?: {
    teamCode: string;
    purseLakh: number;
    spentLakh: number;
    purchase: Purchase;
  };
  topEvent?: AuctionEvent;
  stats?: RoomStats;
};

export type RoomState = {
  auctionBidCounts?:Record<string,number>;
  roomId: string;
  status: "waiting" | "active" | "ready" | "complete";
  version?: number;
  poolVersion?: number;
  /** Immutable historical-evidence version selected at room creation. */
  evidenceVersion?: string;
  serverNow?: number;
  paused?: boolean;
  pausedRemainingMs?: number | null;
  pausedReason?: "host" | "inactivity" | "disconnect" | null;
  readyAdvanceAt?: number | null;
  waitingExpiresAt?: number | null;
  autoStartAt?: number | null;
  lastMeaningfulActivityAt?: number;
  inactivityWarningAt?: number | null;
  inactivityPauseAt?: number | null;
  allDisconnectedAt?: number | null;
  disbandAt?: number | null;
  settings: RoomSettings;
  currentPlayerIndex: number;
  currentAuction: CurrentAuction | null;
  lastLot?: LastLotSummary | null;
  upcomingPlayers?: Player[];
  teams: Franchise[];
  participants?: RoomParticipant[];
  hostParticipantId?: string | null;
  spectatorCount?: number;
  kickVotes?: Record<string, string[]>;
  viewerSeatId?: string | null;
  events: AuctionEvent[];
  chat?: ChatMessage[];
  transfers?: TransferListing[];
  swaps?: SwapProposal[];
  leaderboard?: LeaderboardEntry[];
  resultPolicy?: "championship-v1";
  /** Server-projected targets before finalization. */
  resultPreview?: Pick<AuctionResult, "targetSquad" | "targetLineup" | "roleTargets">;
  result?: AuctionResult;
  stats?: RoomStats;
  queueLength: number;
};
