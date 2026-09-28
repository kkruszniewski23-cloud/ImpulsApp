export interface UserPreferences {
  name: string;
  nickname?: string;
  nicknameLowercase?: string;
  email: string;
  // audit H12: avatarUrl/photoURL/photoUrl are kept in sync at every write
  // site (see App.tsx's handleUpdateAvatar and account-creation flows) --
  // three names for one fact, kept around because some read sites (Google
  // /Apple auth objects, older Firestore docs) use one or the other, not
  // because they can diverge. profilePicture and avatar were a fourth and
  // fifth name for the same thing that nothing ever wrote; removed rather
  // than left as dead read-fallbacks.
  avatarUrl?: string;
  photoURL?: string;
  photoUrl?: string;
  password?: string;
  // Transient: only carries the registration-time consent checkbox
  // (audit E5) from Onboarding.tsx to the account-creation write in
  // App.tsx, which converts it into a server-recorded policyAcceptedAt
  // timestamp. Never persisted as-is.
  policyAccepted?: boolean;
  interests: string[];
  goals: string[];
  ageRange: string;
  difficulty: "beginner" | "intermediate" | "advanced" | "expert";
  isEmailConfirmed?: boolean;
  aiInsight?: string;
  // Audit round 20: explicit consent to send personal data to Google Gemini
  // (App Store 5.1.2(i)). Mirrors users/{uid}/private/pii.aiConsent.
  aiConsent?: boolean;
  savedQuotes?: { text: string; author: string; savedAt: string }[];
  notifications_enabled?: boolean;
  notification_time?: string;
  current_streak?: number;
  last_app_open_date?: string | null;
  notification_token?: string;
  created_at?: string;
  friends?: string[];
  monthlyXp?: number;
  lastXpUpdateMonth?: string;
  leagueTier?: string;
  leagueGroupId?: string;
  weeklyXp?: number;
  lastXpUpdateWeek?: string;
}

export interface UserStats {
  level: number;
  xp: number;
  streak: number;
  completedCount: number;
  badges: Badge[];
  lastCompletedAt?: string | null;
  monthlyXp?: number;
  lastXpUpdateMonth?: string;
  weeklyXp?: number;
  lastXpUpdateWeek?: string;
  leagueTier?: string;
  leagueGroupId?: string;
  availableRestDays?: number;
  isRestDayActive?: boolean;
  restDayDate?: string;
  restDayDates?: string[]; // server-only history of activated rest days (activateRestDay)
  bodyXp?: number;
  mindXp?: number;
  workXp?: number;
  bodyLevel?: number;
  mindLevel?: number;
  workLevel?: number;
  totalBodyXp?: number;
  totalMindXp?: number;
  totalWorkXp?: number;
}

export interface Badge {
  id: string;
  title: string;
  description: string;
  tier: "Bronze" | "Silver" | "Gold" | "Platinum" | "Diamond";
  unlockedAt?: string;
  icon: string;
  xpBonus?: number;
}

export interface Challenge {
  id: string;
  title: string;
  description: string;
  quote: string;
  quoteAuthor: string;
  xp: number;
  category: string;
  imageTheme: string;
  difficulty: string;
  completed: boolean;
  completedAt?: string;
  createdAt?: string;
  isGolden?: boolean;
  xpMultiplier?: number;
  // 'requiredMinutes' (security/perf audit round 15): server.ts used to
  // write this field name while every consumer read requiredFocusMinutes
  // below -- now removed, nothing writes it anymore (see server.ts's own
  // comment on the rename).
  requiredFocusMinutes?: number;
  focusMinutesSpent?: number;
  xpReward?: number;
  attributeCategory?: 'Ciało' | 'Umysł' | 'Praca';
}

export interface GoalStep {
  id: string;
  title: string;
  completed: boolean;
}

export interface SmartGoal {
  id: string;
  title: string;
  measurable: string;
  achievable: string;
  relevance: string;
  category: string;
  targetDate: string;
  steps: GoalStep[];
  progress: number;
  createdAt: string;
}

export interface DailyReflection {
  id: string;
  challengeId: string;
  challengeTitle: string;
  content: string;
  createdAt: string;
  sharedWithPartner: boolean;
  sharedWithCoach: boolean;
}

export interface FeedPost {
  id: string;
  authorId?: string;
  authorName: string;
  authorNickname?: string;
  authorLevel: number;
  authorAvatar?: string;
  content: string;
  category?: string;
  likes: number;
  commentsCount: number;
  comments: FeedComment[];
  timeString: string;
  createdAt?: string;
  likedByCurrentUser?: boolean;
  visibility: "private" | "friends" | "public";
  mediaUrl?: string;
  mediaType?: "image" | "video";
  reactions?: Record<string, string[]>; // e.g. { "like": ["nick1", "nick2"], "great": ["nick3"] }
}

export interface FeedComment {
  id: string;
  authorId?: string;
  authorName: string;
  content: string;
  timeString: string;
  createdAt?: string;
}

export interface LeaderboardEntry {
  rank: number;
  name: string;
  xp: number;
  level: number;
  streak: number;
  isCurrentUser?: boolean;
}

export interface InAppNotification {
  id: string;
  recipientId: string;
  senderId?: string;
  senderName: string;
  // audit H12: real writes (App.tsx's friend-request/accept flow) also use
  // "friend_request"/"friend_accept" -- this union didn't list them, so
  // nothing caught the gap (notifications are read straight off
  // doc.data(), which TypeScript treats as `any`).
  // "league_announcement": written by functions/src/leagues.ts (title/content
  // instead of senderName/commentText, no postId).
  type: "like" | "comment" | "report" | "friend_request" | "friend_accept" | "league_announcement";
  postId: string;
  title?: string;
  content?: string;
  commentText?: string;
  postContentSnippet: string;
  read: boolean;
  createdAt: string;
}

// audit H12: this used to describe a different shape than the "reports"
// documents App.tsx actually writes (postId instead of reportedPostId;
// missing reporterId/status/authorOfPostId) and nothing imported it --
// AdminPanel.tsx, the only real reader of these documents, kept its own
// accurate local `interface Report` instead. This is that shape, promoted
// here as the single source of truth; AdminPanel.tsx now imports it.
export interface Report {
  id: string;
  reportedPostId: string;
  reporterId: string;
  reportedBy: string;
  reporterName: string;
  reason: string;
  explanation: string;
  status: string;
  postContent: string;
  postAuthor: string;
  authorOfPostId: string;
  createdAt: any;
}

export interface Habit {
  id: string;
  userId?: string;
  title: string;
  currentStreak: number;
  targetValue: number;
  unit: string;
  level: number;
  lastCompletedAt?: string | null;
  // Whether this habit currently counts against the caller's plan limit
  // (1 for free, 10 for premium) and can be completed/edited. A premium
  // user's habits beyond the free limit are frozen (active: false) if their
  // subscription lapses -- read-only until they either delete enough of
  // them to fit the free limit or return to premium.
  active: boolean;
  createdAt: string;
}

// Fixed reward reasons for the awardRewardXp Cloud Function (App.tsx's
// handleAwardXp) -- the server looks up its own fixed XP amount per reason,
// never a client-supplied number. habit_complete/habit_levelup used to live
// here too; moved to the completeHabitAction Cloud Function (independent
// review, 2026-09-07) since crediting their XP required first verifying a
// habit-state change that now happens, and is now owned, by that same
// function -- see HabitAction/CompleteHabitActionResult below.
export type RewardXpReason = "daily_review" | "pomodoro_session";

// audit (post-merge review finding #7): the server now requires proof that
// the claimed event actually happened before crediting XP -- reviewDate so
// it can check the matching dailyReviews doc's own xpAwarded flag. Doesn't
// apply to pomodoro_session (no server-tracked session record; that reason
// is rate-limited server-side instead).
export interface RewardXpProof {
  reviewDate?: string;
}

// functions/src/completeHabitAction.ts: the only path that can advance a
// habit's currentStreak/lastCompletedAt/level/targetValue (firestore.rules
// forbids a direct client write to any of them) -- "complete" and "keep"
// are gated to once per Warsaw calendar day, "levelup" to once per
// 14-multiple streak milestone, both enforced server-side.
export type HabitAction = "complete" | "levelup" | "keep";

export interface CompleteHabitActionResult {
  habit: {
    currentStreak?: number;
    lastCompletedAt?: string;
    level?: number;
    targetValue?: number;
  };
  user: {
    xp: number; level: number; monthlyXp: number; lastXpUpdateMonth: string;
    weeklyXp: number; lastXpUpdateWeek: string;
  } | null;
  xpAwarded: number;
}

