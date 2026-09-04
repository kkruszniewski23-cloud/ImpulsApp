export interface UserPreferences {
  name: string;
  nickname?: string;
  nicknameLowercase?: string;
  email: string;
  avatarUrl?: string;
  photoURL?: string;
  photoUrl?: string;
  profilePicture?: string;
  avatar?: string;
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
  requiredMinutes?: number;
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
  type: "like" | "comment" | "report";
  postId: string;
  commentText?: string;
  postContentSnippet: string;
  read: boolean;
  createdAt: string;
}

export interface Report {
  id: string;
  postId: string;
  reportedBy: string;
  reporterName: string;
  reason: string;
  explanation: string;
  postContent: string;
  postAuthor: string;
  createdAt: string;
}

export interface AppState {
  isRegistered: boolean;
  user: UserPreferences | null;
  stats: UserStats;
  currentChallenge: Challenge | null;
  history: Challenge[];
  activeTab: "home" | "community" | "goals" | "profile";
  feedFilter: "all" | "friends" | "private";
  premiumPlan: "free" | "premium";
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
}

