import React, { useState, useEffect, memo } from "react";
import { collection, query, where, orderBy, limit, onSnapshot } from "firebase/firestore";
import { auth, db } from "../firebase";
import { UserPreferences, UserStats } from "../types";
import { ArrowUpCircle, ArrowDownCircle, Sparkles, HelpCircle, Clock, Users, Crown } from "lucide-react";
import { motion } from "motion/react";

interface LeagueUser {
  id: string;
  name: string;
  nickname: string;
  avatarUrl?: string;
  photoURL?: string;
  photoUrl?: string;
  weeklyXp: number;
  leagueTier: string;
  leagueGroupId: string;
  isBanned?: boolean;
  isPremium?: boolean;
}

interface LeagueScreenProps {
  user: UserPreferences | null;
  stats: UserStats | null;
  onUpdateUserStats?: (updated: Partial<UserStats>) => void;
  onOpenNotifications?: (text: string) => void;
  // MEDIUM fix (independent audit round 9, task #172): see Leaderboard.tsx's
  // identical prop for the full rationale -- blocked/banned accounts used to
  // show up (and rank) in the league cohort like anyone else. Same scope
  // caveat: only the caller's own outgoing blocks, never the current user's
  // own row.
  blockedUserIds?: string[];
  // Monetization: Crown badge + avatar ring for premium group members (same
  // treatment as Leaderboard.tsx/Community.tsx). Passed separately from
  // `user` -- premiumPlan lives in its own top-level App.tsx state, not on
  // UserPreferences.
  isPremium?: boolean;
}

const TIER_META: Record<string, { name: string; gradient: string; border: string; bg: string; icon: string; text: string }> = {
  BRONZE: {
    name: "Brązowa Liga",
    gradient: "from-amber-700 via-amber-800 to-amber-950",
    border: "border-amber-700/40",
    bg: "bg-amber-950/10",
    text: "text-amber-400",
    icon: "🥉"
  },
  SILVER: {
    name: "Srebrna Liga",
    gradient: "from-slate-400 via-slate-500 to-slate-700",
    border: "border-slate-500/40",
    bg: "bg-slate-500/10",
    text: "text-slate-300",
    icon: "🥈"
  },
  GOLD: {
    name: "Złota Liga",
    gradient: "from-amber-400 via-yellow-500 to-amber-600",
    border: "border-amber-500/40",
    bg: "bg-amber-500/15",
    text: "text-amber-400",
    icon: "🥇"
  },
  PLATINUM: {
    name: "Platynowa Liga",
    gradient: "from-teal-400 via-emerald-500 to-teal-700",
    border: "border-teal-500/40",
    bg: "bg-teal-950/20",
    text: "text-teal-400",
    icon: "🛡️"
  },
  DIAMOND: {
    name: "Diamentowa Liga",
    gradient: "from-cyan-400 via-blue-500 to-indigo-600",
    border: "border-cyan-500/40",
    bg: "bg-cyan-950/20",
    text: "text-cyan-400",
    icon: "💎"
  }
};

function LeagueScreen({ user, stats: _stats, onUpdateUserStats: _onUpdateUserStats, onOpenNotifications: _onOpenNotifications, blockedUserIds = [], isPremium: currentUserIsPremium = false }: LeagueScreenProps) {
  const [leagueUsers, setLeagueUsers] = useState<LeagueUser[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [countdownStr, setCountdownStr] = useState<string>("");
  const [showExplanation, setShowExplanation] = useState<boolean>(false);
  const [avatarErrors, setAvatarErrors] = useState<Record<string, boolean>>({});

  const currentUserUid = auth.currentUser?.uid;

  // Real-time dynamic countdown logic (until next Sunday 23:59:59 Europe/Warsaw)
  useEffect(() => {
    // processWeeklyLeagues (the Cloud Function that actually settles the
    // league) runs on a fixed Europe/Warsaw 23:59 Sunday schedule -- a
    // countdown built from the *device's* local time zone (audit G9) could
    // show a completely different deadline for anyone not also in Warsaw.
    // Reading the Warsaw weekday/time via Intl keeps this in sync with the
    // real cron regardless of where the device thinks it is.
    const getWarsawParts = (d: Date) => {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "Europe/Warsaw",
        weekday: "short",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
        hour12: false,
      }).formatToParts(d);
      const get = (type: string) => parts.find((p) => p.type === type)?.value || "0";
      const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      return {
        weekday: weekdayMap[get("weekday")] ?? 0,
        hour: parseInt(get("hour"), 10),
        minute: parseInt(get("minute"), 10),
        second: parseInt(get("second"), 10),
      };
    };

    const computeDeadlineMs = (now: Date): number => {
      const { weekday, hour, minute, second } = getWarsawParts(now);
      // Target 23:59:00, not 23:59:59 -- processWeeklyLeagues' own cron
      // schedule fires at the top of that minute, so counting down to :59
      // left the countdown reading a full minute after the round had
      // already actually settled (independent audit round 8).
      const secondsUntilMidnightRollover = (23 - hour) * 3600 + (59 - minute) * 60 - second;
      const daysUntilSunday = weekday === 0 && secondsUntilMidnightRollover >= 0 ? 0 : (7 - weekday) % 7;
      return now.getTime() + daysUntilSunday * 24 * 60 * 60 * 1000 + secondsUntilMidnightRollover * 1000;
    };

    const updateCountdown = () => {
      const now = new Date();
      // computeDeadlineMs always looks forward from the Warsaw weekday it
      // reads right now, so as soon as the calendar rolls from Sunday into
      // Monday this naturally jumps to the following Sunday on its own --
      // unlike the old device-local-date arithmetic, there's no state here
      // that can get permanently stuck on a deadline that already passed
      // (audit G9).
      const diffMs = computeDeadlineMs(now) - now.getTime();

      if (diffMs <= 0) {
        setCountdownStr("Rozliczanie wyników...");
        return;
      }

      const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
      const diffHrs = Math.floor((diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
      const diffMins = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
      const diffSecs = Math.floor((diffMs % (1000 * 60)) / 1000);

      setCountdownStr(`${diffDays} dni, ${diffHrs} godz, ${diffMins} min, ${diffSecs} sek`);
    };

    updateCountdown();
    const interval = setInterval(updateCountdown, 1000);
    return () => clearInterval(interval);
  }, []);

  // Real-time Firestore Listener
  useEffect(() => {
    if (!currentUserUid || !user) return;

    const myTier = user.leagueTier || "BRONZE";
    const myGroupId = user.leagueGroupId || `bronze_group_1`;
    const myWeeklyXp = user.weeklyXp || 0;

    // There used to be an updateDoc() here trying to initialize
    // leagueTier/leagueGroupId/weeklyXp on the user's own doc when missing --
    // firestore.rules doesn't allow the client to write any of those three
    // fields (leagueTier/leagueGroupId: post-merge review finding #5;
    // weeklyXp: never client-writable at all), so that write always failed
    // with permission-denied, silently caught here. The only thing that
    // ever actually persists these fields is processWeeklyLeagues (Admin
    // SDK) -- a brand-new account genuinely has none of them until its
    // first Sunday run, and myTier/myGroupId/myWeeklyXp below exist purely
    // to give this screen sensible defaults to render in the meantime.

    // Set up Firestore query & real-time snapshot
    const usersRef = collection(db, "users");
    // MEDIUM fix (independent audit round 8): distributeGroupSizes
    // (functions/src/domain/leagues.ts) can produce a single group of up to
    // 44 members (TARGET_GROUP_SIZE=30 only steers the average) -- capping
    // this query at 30 silently dropped ranks 31-44 from the list entirely,
    // and the zoneSize/demotion-zone math a few lines below derives its
    // "bottom 5" purely from leagueUsers.length, so it was flagging ranks
    // 26-30 as the demotion zone instead of the real bottom 5 (ranks 40-44),
    // while genuinely safe mid-pack members never appeared in the list at
    // all. 50 matches firestore.rules' own hard ceiling on `list` queries
    // against `users` (see the fallback query's own comment below), which
    // comfortably covers the true max.
    const q = query(
      usersRef,
      where("leagueGroupId", "==", myGroupId),
      orderBy("weeklyXp", "desc"),
      limit(50)
    );

    setLoading(true);

    let unsubscribeFallback: (() => void) | null = null;
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const fetchedUsers: LeagueUser[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          fetchedUsers.push({
            id: docSnap.id,
            name: data.name || data.displayName || "Gracz",
            nickname: data.nickname || data.username || "gracz",
            avatarUrl: data.avatarUrl || "",
            photoURL: data.photoURL || "",
            photoUrl: data.photoUrl || "",
            weeklyXp: data.weeklyXp || 0,
            leagueTier: data.leagueTier || myTier,
            leagueGroupId: data.leagueGroupId || myGroupId,
            isBanned: data.isBanned || false,
            isPremium: data.premiumPlan === "premium",
          });
        });

        // MEDIUM fix (independent audit round 9, task #172): drop blocked/
        // banned members before the "ensure I'm in the list" step below, so
        // this can never accidentally filter the current user out.
        const visibleUsers = fetchedUsers.filter((u) => !blockedUserIds.includes(u.id) && !u.isBanned);

        // Ensure current user is in the list with newest active state even if they're not in the top 50
        const meIndex = visibleUsers.findIndex((u) => u.id === currentUserUid);
        if (meIndex >= 0) {
          visibleUsers[meIndex].weeklyXp = Math.max(visibleUsers[meIndex].weeklyXp, myWeeklyXp);
        } else {
          const anyUser = user as any;
          visibleUsers.push({
            id: currentUserUid,
            name: user.name || "Ty",
            nickname: user.nickname || "ja",
            avatarUrl: user.avatarUrl || "",
            photoURL: anyUser.photoURL || "",
            photoUrl: anyUser.photoUrl || "",
            weeklyXp: myWeeklyXp,
            leagueTier: myTier,
            leagueGroupId: myGroupId,
            isPremium: currentUserIsPremium,
          });
        }

        // Re-sort the list descending
        const sortedList = visibleUsers.sort((a, b) => b.weeklyXp - a.weeklyXp);
        setLeagueUsers(sortedList);
        setLoading(false);
      },
      (error) => {
        console.error("Firestore leagues onSnapshot error:", error);
        
        // Falling back to a non-composite query in case index is not ready yet.
        // audit (independent review, 5th audit round): this had no limit()
        // clause at all -- firestore.rules' users `list` rule caps
        // request.query.limit <= 50 (added a round after this fallback was
        // written), so a query with no limit at all fails that check
        // outright. Combined with this onSnapshot call having no error
        // handler, the fallback -- which exists specifically to degrade
        // gracefully when the primary composite-index query fails -- itself
        // failed permission-denied every time, silently, leaving `loading`
        // true forever with no visible error.
        const fallbackQuery = query(
          usersRef,
          where("leagueGroupId", "==", myGroupId),
          limit(50)
        );
        unsubscribeFallback = onSnapshot(
          fallbackQuery,
          (fallbackSnap) => {
            const fallbackUsers: LeagueUser[] = [];
            fallbackSnap.forEach((docSnap) => {
              const data = docSnap.data();
              fallbackUsers.push({
                id: docSnap.id,
                name: data.name || data.displayName || "Gracz",
                nickname: data.nickname || data.username || "gracz",
                avatarUrl: data.avatarUrl || "",
                photoURL: data.photoURL || "",
                photoUrl: data.photoUrl || "",
                weeklyXp: data.weeklyXp || 0,
                leagueTier: data.leagueTier || myTier,
                leagueGroupId: data.leagueGroupId || myGroupId,
                isBanned: data.isBanned || false,
                isPremium: data.premiumPlan === "premium",
              });
            });
            // No .slice(0, 30) here either (independent audit round 8) --
            // the query above is already capped at 50 by firestore.rules'
            // own limit, and truncating further threw away the same real
            // group members the primary query's fix above restores.
            // MEDIUM fix (independent audit round 9, task #172): same
            // blocked/banned filter as the primary query above.
            const visibleFallback = fallbackUsers.filter((u) => !blockedUserIds.includes(u.id) && !u.isBanned);
            const sortedFallback = visibleFallback.sort((a, b) => b.weeklyXp - a.weeklyXp);
            setLeagueUsers(sortedFallback);
            setLoading(false);
          },
          (fallbackError) => {
            console.error("Firestore leagues fallback onSnapshot error:", fallbackError);
            setLoading(false);
          }
        );
      }
    );

    return () => {
      unsubscribe();
      if (unsubscribeFallback) {
        unsubscribeFallback();
      }
    };
    // audit (independent review, 6th audit round): depended on the whole
    // `user` object -- any unrelated change elsewhere in the app (avatar
    // upload, an accepted friend request touching `friends`, a
    // savedQuotes toggle, interests...) gives `user` a new reference and
    // re-ran this whole effect: tears down the existing onSnapshot, flips
    // `loading` back to true, and re-subscribes the SAME query. A user on
    // the League tab saw the leaderboard flash back to the loading spinner
    // for reasons that have nothing to do with their league standing.
    // Narrowed to the fields that actually determine which query runs or
    // who it should show (leagueTier/leagueGroupId pick the cohort,
    // weeklyXp seeds the "me" fallback's displayed value) -- the other
    // `user` fields this effect's body reads (name/nickname/avatarUrl/
    // photoURL/photoUrl, only used to build the "me" fallback row if absent
    // from the top 30) may lag by one subscription cycle after an unrelated
    // profile edit, a purely cosmetic and self-correcting tradeoff.
    // blockedUserIds (task #172) is deliberately included, unlike those --
    // a block/unblock is a rare, user-initiated action that should be
    // reflected in this ranking right away, not just on the next unrelated
    // re-subscribe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUserUid, user?.leagueTier, user?.leagueGroupId, user?.weeklyXp, blockedUserIds]);

  const currentTier = user?.leagueTier || "BRONZE";
  const meta = TIER_META[currentTier] || TIER_META.BRONZE;

  // Mirrors functions/src/leagues.ts's classifyCohort exactly: fixed
  // 5-person zones overlap for cohorts of 6-9 (both zones would claim the
  // same rows), so the promotion/demotion zone size scales down
  // proportionally for small cohorts instead, reducing to the normal
  // top-5/bottom-5 split once the cohort has 10+ members (the common case
  // now that groups target ~30 people).
  //
  // Hoisted out of getRowStylesAndBanners (independent review, 2026-09-07):
  // the zone HEADER labels below used to be hardcoded to index 5 / length-5
  // regardless of this value, so for any 6-9 person cohort the red "Strefa
  // Spadku" label rendered above a green promotion-colored row (and vice
  // versa) -- they now share the exact same zoneSize this function uses to
  // color the rows.
  const zoneSize = Math.min(5, Math.floor(leagueUsers.length / 2));
  // Only a real gap between the two zones counts as a "safe zone" -- for a
  // cohort of exactly 2*zoneSize (e.g. 6-9 people), promotion and demotion
  // together already cover every row, so there is nothing safe to label.
  const hasSafeZone = zoneSize > 0 && zoneSize < leagueUsers.length - zoneSize;

  // Helper functions for zoning
  const getRowStylesAndBanners = (rankIndex: number, isMe: boolean) => {
    let style = "bg-slate-950/60 border-slate-850/60 hover:bg-slate-950";
    let icon: React.ReactNode = null;
    let zone = "safe";

    // Promotion Zone
    if (zoneSize > 0 && rankIndex < zoneSize) {
      style = "bg-emerald-950/15 border-emerald-500/20 hover:bg-emerald-950/25";
      icon = <ArrowUpCircle className="w-4 h-4 text-emerald-400 shrink-0" />;
      zone = "promotion";
    }
    // Demotion Zone
    else if (zoneSize > 0 && rankIndex >= leagueUsers.length - zoneSize) {
      style = "bg-red-950/15 border-red-500/20 hover:bg-red-950/25";
      icon = <ArrowDownCircle className="w-4 h-4 text-red-400 shrink-0" />;
      zone = "demotion";
    }

    if (isMe) {
      style = "bg-indigo-600/15 border-indigo-500 shadow-md ring-1 ring-indigo-500/35 scale-[1.01]";
    }

    return { style, icon, zone };
  };

  const myRank = leagueUsers.findIndex(u => u.id === currentUserUid) + 1;

  return (
    <div className="flex flex-col gap-5 max-w-2xl mx-auto w-full font-sans select-none">
      
      {/* 1. Header Banner & Countdown Timer */}
      <div className={`p-6 rounded-[28px] bg-gradient-to-br ${meta.gradient} border ${meta.border} text-white shadow-xl relative overflow-hidden flex flex-col gap-4`}>
        {/* Shimmer background decor */}
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(255,255,255,0.12),transparent_40%)] pointer-events-none" />
        <div className="absolute -right-6 -bottom-6 text-7xl opacity-15 pointer-events-none select-none">
          {meta.icon}
        </div>

        <div className="flex items-center justify-between z-10">
          <div className="flex items-center gap-3">
            <span className="text-3xl filter drop-shadow">{meta.icon}</span>
            <div>
              <span className="text-[10px] font-bold tracking-wider uppercase opacity-80 font-mono">Bieżąca Ranga</span>
              <h3 className="text-xl font-black tracking-tight">{meta.name}</h3>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowExplanation(!showExplanation)}
            className="p-2 rounded-full bg-white/10 hover:bg-white/20 transition-all border border-white/15 cursor-pointer text-white"
            title="Jak działają ligi?"
          >
            <HelpCircle className="w-4.5 h-4.5" />
          </button>
        </div>

        {/* Live Countdown Banner */}
        <div className="bg-black/25 backdrop-blur-sm px-4 py-3 rounded-2xl border border-white/10 flex items-center justify-between gap-3 z-10">
          <div className="flex items-center gap-2">
            <Clock className="w-4.5 h-4.5 text-indigo-300 animate-pulse" />
            <span className="text-xs font-bold text-slate-200">Koniec ligi za:</span>
          </div>
          <span className="text-xs font-black font-mono tracking-wide text-indigo-300">
            {countdownStr}
          </span>
        </div>

        {/* Mini stats banner */}
        <div className="grid grid-cols-2 gap-3 text-center z-10 pt-1">
          <div className="bg-white/5 border border-white/5 p-2 rounded-xl">
            <span className="text-[9px] font-bold uppercase opacity-60">Twoja Pozycja</span>
            <p className="text-base font-black text-white">#{myRank > 0 ? myRank : "-"}</p>
          </div>
          <div className="bg-white/5 border border-white/5 p-2 rounded-xl">
            <span className="text-[9px] font-bold uppercase opacity-60">Punkty w lidze</span>
            <p className="text-base font-black text-indigo-300 font-mono">+{user?.weeklyXp || 0} XP</p>
          </div>
        </div>
      </div>

      {/* 2. Explanatory Accordion (Duolingo rules) */}
      {showExplanation && (
        <motion.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className="p-5 rounded-[24px] bg-slate-900 border border-slate-800 space-y-3 text-xs text-slate-300 leading-relaxed"
        >
          <h4 className="font-extrabold text-white flex items-center gap-1.5 uppercase tracking-wide font-mono text-[10px]">
            <Sparkles className="w-3.5 h-3.5 text-indigo-400" /> Zasady Lig Globalnych
          </h4>
          <p>
            System Lig to 30-osobowe cotygodniowe zmagania. Wszyscy użytkownicy konkurują zdobywając <strong>XP</strong> za realizację codziennych impulsów, ukończenie sesji focus czy refleksji.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1.5">
            <div className="bg-emerald-950/20 border border-emerald-500/20 p-3 rounded-xl">
              <span className="font-black text-emerald-400 flex items-center gap-1">🥇 Awans (Top 5)</span>
              <p className="text-[10px] text-slate-400 mt-1">Przejdziesz do kolejnej, bardziej prestiżowej ligi.</p>
            </div>
            <div className="bg-slate-950/40 border border-slate-850 p-3 rounded-xl">
              <span className="font-black text-slate-300 flex items-center gap-1">🛡️ Utrzymanie</span>
              <p className="text-[10px] text-slate-400 mt-1">Środek stawki gwarantuje pozostanie w obecnej randze.</p>
            </div>
            <div className="bg-red-950/20 border border-red-500/20 p-3 rounded-xl">
              <span className="font-black text-red-400 flex items-center gap-1">🔻 Spadek (Ostatnie 5)</span>
              <p className="text-[10px] text-slate-400 mt-1">Spadniesz do niższej ligi na następny tydzień.</p>
            </div>
          </div>
          <p className="text-[10px] text-slate-500 italic mt-1 text-center">
            Podział ligowy: Brązowa → Srebrna → Złota → Platynowa → Diamentowa. Każda runda trwa do niedzieli 23:59!
          </p>
        </motion.div>
      )}

      {/* 3. The 30-Player Leaderboard Grid */}
      <div className="bg-slate-900 border border-slate-800/80 rounded-[28px] p-4 shadow-xl flex flex-col gap-3">
        <div className="flex items-center justify-between pb-3 border-b border-slate-850">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-indigo-400" />
            <span className="text-xs font-black uppercase text-slate-300 font-mono tracking-wider">Grupa Rywalizacyjna</span>
          </div>
          <span className="text-[10px] bg-slate-950 px-2.5 py-1 rounded-full border border-slate-850 text-slate-400 font-bold font-mono">
            Uczestnicy
          </span>
        </div>

        {loading ? (
          <div className="flex flex-col items-center justify-center py-20">
            <div className="w-8 h-8 border-4 border-indigo-500/20 border-t-indigo-500 rounded-full animate-spin" />
            <span className="text-xs text-slate-400 mt-3 font-semibold uppercase tracking-wide">Wczytywanie Ligi...</span>
          </div>
        ) : leagueUsers.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center px-4">
            <Users className="w-10 h-10 text-slate-600 mb-3 animate-pulse" />
            <p className="text-sm font-bold text-slate-300">Trwa przypisywanie graczy do Twojej ligi...</p>
            <p className="text-xs text-slate-500 mt-1">Zaraz rozpocznie się rywalizacja!</p>
          </div>
        ) : (
          <div className="flex flex-col gap-2 max-h-[550px] overflow-y-auto pr-1 scrollbar-none">
            {leagueUsers.map((leagueUser, index) => {
              const isMe = leagueUser.id === currentUserUid;
              const { style, icon } = getRowStylesAndBanners(index, isMe);

              const avatarSource = leagueUser.photoURL || leagueUser.avatarUrl || leagueUser.photoUrl || null;

              return (
                <React.Fragment key={leagueUser.id}>
                  {/* Zone Header Labels for absolute transparency */}
                  {index === 0 && zoneSize > 0 && (
                    <div className="flex items-center gap-2 px-1 pt-1 pb-1.5 select-none">
                      <span className="text-[9px] font-extrabold uppercase tracking-widest text-emerald-400 font-mono flex items-center gap-1 bg-emerald-950/40 px-2.5 py-0.5 rounded-full border border-emerald-900/30">
                        🟢 Strefa Awansu (Top {zoneSize})
                      </span>
                      <div className="h-px bg-gradient-to-r from-emerald-500/25 to-transparent flex-1" />
                    </div>
                  )}

                  {index === zoneSize && hasSafeZone && (
                    <div className="flex items-center gap-2 px-1 pt-4 pb-1.5 select-none">
                      <span className="text-[9px] font-extrabold uppercase tracking-widest text-slate-400 font-mono flex items-center gap-1 bg-slate-950 px-2.5 py-0.5 rounded-full border border-slate-850">
                        ⚪ Bezpieczna Strefa
                      </span>
                      <div className="h-px bg-gradient-to-r from-slate-500/10 to-transparent flex-1" />
                    </div>
                  )}

                  {index === leagueUsers.length - zoneSize && zoneSize > 0 && (
                    <div className="flex items-center gap-2 px-1 pt-4 pb-1.5 select-none">
                      <span className="text-[9px] font-extrabold uppercase tracking-widest text-red-400 font-mono flex items-center gap-1 bg-red-950/40 px-2.5 py-0.5 rounded-full border border-red-900/30">
                        🔴 Strefa Spadku (Ostatnie {zoneSize})
                      </span>
                      <div className="h-px bg-gradient-to-r from-red-500/25 to-transparent flex-1" />
                    </div>
                  )}

                  <div className={`flex items-center gap-3 p-3 rounded-2xl border transition-all relative ${style}`}>
                    {/* Index Label / Rank Indicator */}
                    <div className="w-6 h-6 rounded-lg bg-slate-950/80 text-slate-400 font-mono text-[10px] font-black flex items-center justify-center border border-slate-850 shrink-0">
                      {index + 1}
                    </div>

                    {/* Left/Right Directional arrow indicators based on zone */}
                    {icon}

                    {/* Avatar Bubble */}
                    <div className="shrink-0 relative">
                      <div className={`w-10 h-10 rounded-full font-bold border flex items-center justify-center text-xs overflow-hidden ${
                        isMe
                          ? "bg-indigo-500 text-white border-indigo-400"
                          : "bg-slate-900 text-slate-400 border-slate-800"
                      } ${leagueUser.isPremium ? "ring-2 ring-amber-400 ring-offset-1 ring-offset-slate-950" : ""}`}>
                        {avatarSource && !avatarErrors[leagueUser.id] ? (
                          <img
                            src={avatarSource}
                            alt="Avatar"
                            className="w-10 h-10 rounded-full object-cover"
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            onError={() => {
                              console.warn("Avatar failed to load for user:", leagueUser.name, "URL:", avatarSource);
                              setAvatarErrors(prev => ({ ...prev, [leagueUser.id]: true }));
                            }}
                          />
                        ) : (
                          <span>{leagueUser.name.charAt(0).toUpperCase()}</span>
                        )}
                      </div>
                      {isMe && (
                        <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 border border-slate-950 animate-pulse" />
                      )}
                    </div>

                    {/* Username Details */}
                    <div className="flex-1 min-w-0 text-left">
                      <div className="flex items-center gap-1.5">
                        <span className={`text-xs font-black truncate ${isMe ? "text-indigo-300" : "text-slate-100"}`}>
                          {leagueUser.name}
                        </span>
                        {leagueUser.isPremium && (
                          <span className="shrink-0" title="Użytkownik Premium (VIP)">
                            <Crown className="w-3 h-3 text-amber-400 fill-amber-400" />
                          </span>
                        )}
                        {isMe && (
                          <span className="px-1.5 py-0.2 rounded text-[8px] bg-indigo-500 text-white font-mono font-extrabold uppercase shrink-0">
                            TY
                          </span>
                        )}
                      </div>
                      <p className="text-[9px] font-mono font-bold text-slate-500 uppercase tracking-wide mt-0.5">
                        @{leagueUser.nickname}
                      </p>
                    </div>

                    {/* Score / Weekly XP value */}
                    <div className="text-right shrink-0">
                      <span className="text-[8px] font-bold text-slate-500 uppercase tracking-wider block">XP W TYM TYGODNIU</span>
                      <span className={`text-sm font-black font-mono ${isMe ? "text-indigo-400" : "text-slate-200"}`}>
                        +{leagueUser.weeklyXp} XP
                      </span>
                    </div>

                  </div>
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>

    </div>
  );
}

export default memo(LeagueScreen);
