import React, { useState, useEffect, memo } from "react";
import { Users, Trophy, Crown } from "lucide-react";
import { auth, db } from "../firebase";
import { collection, query, where, orderBy, limit, onSnapshot, doc, getDoc, getDocs } from "firebase/firestore";
import { CachedImage } from "./CachedImage";
import { getWarsawMonthKey } from "../utils/dateUtils";

interface LeaderboardUser {
  id?: string;
  name: string;
  nickname: string;
  level: number;
  xp?: number;
  streak?: number;
  category: string;
  friends?: string[];
  avatarUrl?: string;
  monthlyXp?: number;
  lastXpUpdateMonth?: string;
  isBanned?: boolean;
  isPremium?: boolean;
}

interface LeaderboardProps {
  allRegisteredUsers: LeaderboardUser[];
  onViewUserProfile?: (nickname: string) => void;
  onOpenNotifications?: (text: string) => void;
  // MEDIUM fix (independent audit round 9, task #172): neither the global
  // top-50 query nor the friends/monthly sample filtered out blocked or
  // banned accounts -- a user could see (and see ranked above them) someone
  // they'd deliberately blocked, or an account an admin had banned via
  // banUser.ts (task #165), defeating the point of either action. Matches
  // Community.tsx's existing blockedUserIds filtering pattern -- only the
  // caller's own OUTGOING blocks (firestore.rules' blocked_users `list` rule
  // deliberately doesn't expose who blocked the caller in bulk, so the
  // reverse direction isn't available here the same cheap way; the current
  // user always sees their own row regardless, same as before this fix).
  blockedUserIds?: string[];
}

function Leaderboard({ allRegisteredUsers = [], onViewUserProfile, onOpenNotifications: _onOpenNotifications, blockedUserIds = [] }: LeaderboardProps) {
  const [activeTab, setActiveTab] = useState<"global" | "friends">("global");
  const [period, setPeriod] = useState<"all" | "monthly">("all");

  const currentUserId = auth.currentUser?.uid;

  // audit I1 (independent review, 2026-09-07): allRegisteredUsers is
  // App.tsx's single query(collection(db,"users"), limit(50)) listener --
  // an arbitrary 50-doc sample in whatever order Firestore happens to
  // return them, NOT sorted by level/xp. Sorting that sample and calling
  // it a "leaderboard" meant the actual top scorers of the whole app could
  // be entirely absent (bumped out by lower-ranked accounts that merely
  // happened to land in the sample) -- and the CURRENT user's own rank
  // block above the list could vanish for the same reason, on every tab,
  // not just this one.
  //
  // Real fix, scoped to what's actually correctable without a bigger
  // schema/index investment:
  //  - currentUserData now always comes from a direct getDoc() of the
  //    caller's own doc, correct regardless of which tab/period is active.
  //  - The default view (global, all-time) gets a real top-50 query
  //    (orderBy level desc, xp desc -- matches this file's own sort order)
  //    instead of the arbitrary sample.
  // The "friends" tab and the "monthly" period were left on the arbitrary
  // sample when this was first written (tracked as remaining I1 work) --
  // both now have their own real queries below (task #173): monthlyTopUsers
  // (orderBy monthlyXp desc) and friendsTopUsers (a direct nicknameLowercase
  // lookup of the caller's actual friends). allRegisteredUsers is still used
  // below, but only as a live-avatar enrichment fallback, not as a ranking
  // source.
  const [currentUserData, setCurrentUserData] = useState<LeaderboardUser | undefined>(undefined);
  useEffect(() => {
    if (!currentUserId) {
      setCurrentUserData(undefined);
      return;
    }
    getDoc(doc(db, "users", currentUserId))
      .then((snap) => {
        if (snap.exists()) setCurrentUserData({ id: snap.id, ...snap.data() } as LeaderboardUser);
      })
      .catch((err) => console.error("Failed to load own leaderboard data:", err));
  }, [currentUserId]);

  const [globalTopUsers, setGlobalTopUsers] = useState<LeaderboardUser[]>([]);
  useEffect(() => {
    const q = query(collection(db, "users"), orderBy("level", "desc"), orderBy("xp", "desc"), limit(50));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      setGlobalTopUsers(snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as LeaderboardUser)));
    }, (err) => console.error("Failed to load global leaderboard:", err));
    return () => unsubscribe();
  }, []);

  // MEDIUM fix (independent audit round 9, task #173): the "monthly" period
  // used to reuse the same arbitrary 50-account sample as the friends tab
  // (see the removed comment above currentUserData) -- not sorted by
  // monthlyXp at all, so it wasn't a ranking of anyone's monthly
  // performance, just whichever 50 accounts Firestore happened to hand back
  // sorted by that random order instead. orderBy("monthlyXp", "desc") gives
  // a real ranking, capped at 50 by firestore.rules' own ceiling on `list`
  // queries against users (same ceiling the global query above already
  // hits) -- this can still miss a genuinely top monthly performer who
  // happens to rank outside the top 50 by RAW (possibly stale,
  // not-yet-rolled-over) monthlyXp, the same acknowledged imprecision
  // tradeoff the global list's own top-50 fix above already accepts. The
  // staleness check (lastXpUpdateMonth !== current month means treat as 0,
  // same logic getFilteredList already applied to the old sample) still
  // happens client-side below.
  const [monthlyTopUsers, setMonthlyTopUsers] = useState<LeaderboardUser[]>([]);
  useEffect(() => {
    const q = query(collection(db, "users"), orderBy("monthlyXp", "desc"), limit(50));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      setMonthlyTopUsers(snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as LeaderboardUser)));
    }, (err) => console.error("Failed to load monthly leaderboard:", err));
    return () => unsubscribe();
  }, []);

  // MEDIUM fix (independent audit round 9, task #173): the "friends" tab
  // filtered the SAME arbitrary 50-account sample down to whichever of the
  // caller's friends happened to land in it -- a friend outside that sample
  // (the overwhelmingly likely case once the app has more than ~50 users)
  // never appeared at all, silently. friends is a list of NICKNAMES (not
  // uids -- see the filter this replaces), so this fetches the caller's
  // actual friends directly via nicknameLowercase, chunked at 30 (Firestore's
  // `in` operator cap) and run in parallel; each chunk still respects
  // firestore.rules' limit<=50 on `users` list queries. Bounded by however
  // many friends the caller actually has (firestore.rules caps `friends` at
  // 1000 entries, so at most ~34 parallel queries in the extreme case; a
  // realistic friend count is far smaller).
  const [friendsTopUsers, setFriendsTopUsers] = useState<LeaderboardUser[]>([]);
  useEffect(() => {
    const friendsNicknames = (currentUserData?.friends || [])
      .map(n => n.toLowerCase().trim())
      .filter(Boolean);
    if (friendsNicknames.length === 0) {
      setFriendsTopUsers([]);
      return;
    }
    const chunks: string[][] = [];
    for (let i = 0; i < friendsNicknames.length; i += 30) {
      chunks.push(friendsNicknames.slice(i, i + 30));
    }
    let cancelled = false;
    // audit runda 10 (MEDIUM): each chunk used to open a live onSnapshot
    // listener just to grab its first snapshot via Promise.all/resolve --
    // resolve() only ever fires once, so every snapshot AFTER the first was
    // silently dropped while the underlying Firestore listener stayed open
    // forever (never unsubscribed on cleanup, since nothing captured the
    // unsubscribe function it returns). Re-entering this tab a few times in
    // one session left dozens of dead listeners running. The data was
    // already effectively one-shot in practice (only the first snapshot was
    // ever used) -- getDocs() gives the exact same observed result with no
    // listener left behind to leak, instead of building out real
    // (currently unused) realtime updates just to justify keeping onSnapshot.
    Promise.all(
      chunks.map(chunk => {
        const q = query(collection(db, "users"), where("nicknameLowercase", "in", chunk), limit(30));
        return getDocs(q)
          .then((snapshot) => snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as LeaderboardUser)))
          .catch((err) => {
            console.error("Failed to load a friends leaderboard chunk:", err);
            return [] as LeaderboardUser[];
          });
      })
    ).then((results) => {
      if (!cancelled) setFriendsTopUsers(results.flat());
    });
    return () => { cancelled = true; };
    // currentUserData is a whole object re-fetched by its own effect above;
    // re-running this on every reference change (rather than specifically
    // when .friends changes) would refire on any unrelated field, but that
    // effect only ever fires once per currentUserId today, so this is
    // effectively "on login" -- matching this file's existing granularity.
  }, [currentUserData]);

  // Compute list based on tab
  const getFilteredList = () => {
    let list: LeaderboardUser[];
    if (activeTab === "friends") {
      list = [...friendsTopUsers];
      // The caller isn't in their own friends list -- always include their
      // own row, same as every other tab/period here.
      if (currentUserData && !list.some(u => u.id === currentUserId)) {
        list.push(currentUserData);
      }
    } else if (period === "monthly") {
      list = [...monthlyTopUsers];
    } else {
      list = [...globalTopUsers];
    }

    // MEDIUM fix (independent audit round 9, task #172): exclude blocked/
    // banned accounts from every tab -- never the current user's own row.
    list = list.filter(u => u.id === currentUserId || (!blockedUserIds.includes(u.id || "") && !u.isBanned));

    const currentMonthStr = getWarsawMonthKey();

    if (period === "monthly") {
      return list.sort((a, b) => {
        const axp = a.lastXpUpdateMonth === currentMonthStr ? (a.monthlyXp || 0) : 0;
        const bxp = b.lastXpUpdateMonth === currentMonthStr ? (b.monthlyXp || 0) : 0;
        if (bxp !== axp) {
          return bxp - axp;
        }
        if (b.level !== a.level) {
          return b.level - a.level;
        }
        return (b.xp || 0) - (a.xp || 0);
      });
    }

    // Sort by level descending, then by XP descending
    return list.sort((a, b) => {
      if (b.level !== a.level) {
        return b.level - a.level;
      }
      return (b.xp || 0) - (a.xp || 0);
    });
  };

  const filteredList = getFilteredList();

  // Find user rank inside the currently filtered list
  const myRankInList = filteredList.findIndex(u => u.id === currentUserId) + 1;

  // Limit visible leaderboard to all filtered players, scrollable inside the widget
  const visibleList = filteredList;

  const getRankBadge = (globalRank: number) => {
    switch (globalRank) {
      case 1:
        return (
          <div className="w-6 h-6 rounded-full bg-gradient-to-r from-amber-300 via-yellow-400 to-amber-500 flex items-center justify-center text-[10px] font-black text-slate-950 shadow-md shadow-yellow-500/10 animate-pulse border border-yellow-200">
            🥇
          </div>
        );
      case 2:
        return (
          <div className="w-6 h-6 rounded-full bg-gradient-to-r from-slate-300 via-slate-200 to-slate-400 flex items-center justify-center text-[10px] font-black text-slate-950 shadow-md shadow-slate-400/10 border border-slate-100">
            🥈
          </div>
        );
      case 3:
        return (
          <div className="w-6 h-6 rounded-full bg-gradient-to-r from-amber-600 via-amber-700 to-amber-800 flex items-center justify-center text-[10px] font-black text-white shadow-md shadow-amber-800/10 border border-amber-600/30">
            🥉
          </div>
        );
      default:
        return (
          <div className="w-6 h-6 rounded-lg bg-slate-950/80 text-slate-400 font-mono text-[10px] font-bold flex items-center justify-center border border-slate-850">
            {globalRank}
          </div>
        );
    }
  };

  return (
    <div id="leaderboard-widget-card" className="p-5 rounded-[28px] bg-slate-900 border border-slate-800/80 shadow-xl relative overflow-hidden flex flex-col gap-4">
      {/* Glow decorative effects */}
      <div className="absolute top-0 right-0 w-24 h-24 bg-indigo-600/5 rounded-full blur-2xl pointer-events-none" />
      <div className="absolute bottom-0 left-0 w-24 h-24 bg-indigo-600/5 rounded-full blur-2xl pointer-events-none" />

      {/* Widget Header */}
      <div className="flex items-center justify-between flex-wrap gap-2 pb-2.5 border-b border-slate-850/60">
        <div className="flex items-center gap-2">
          <div className="w-9 h-9 rounded-xl bg-indigo-500/10 flex items-center justify-center text-indigo-400">
            <Trophy className="w-5 h-5 animate-bounce" />
          </div>
          <div>
            <h4 className="text-sm font-black text-white tracking-wider uppercase font-mono flex items-center gap-1.5">
              Ranking Użytkowników
            </h4>
            <p className="text-[10px] text-slate-400 font-medium">Bieżąca grywalizacja i puchar poziomów</p>
          </div>
        </div>


      </div>

      {/* 2. ZAPREZENTOWANY RANKING ZALOGOWANEGO UŻYTKOWNIKA NA GÓRZE */}
      {currentUserData && (
        <div className="bg-gradient-to-r from-amber-500/10 to-indigo-500/5 border border-amber-500/25 p-3.5 rounded-2xl flex items-center justify-between shadow-sm animate-fadeIn">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-gradient-to-r from-amber-300 via-yellow-400 to-amber-500 flex items-center justify-center text-[11px] font-black text-slate-950 shadow-md border border-yellow-200">
              #{myRankInList > 0 ? myRankInList : "?"}
            </div>
            <div className="text-left">
              <p className="text-xs font-black text-slate-100 flex items-center gap-1">
                <span>Twój ranking w tej kategorii</span>
                <span className="px-1.5 py-0.1 rounded text-[8px] bg-indigo-500 text-white font-mono font-extrabold tracking-wide shrink-0">
                  TY
                </span>
              </p>
              <p className="text-[10px] text-slate-500">
                @{currentUserData.nickname} • {period === "monthly" ? "Bieżący miesiąc" : `Poziom ${currentUserData.level}`}
              </p>
            </div>
          </div>
          <div className="text-right">
            <div className="text-xs font-black text-indigo-400 font-mono">
              {period === "monthly"
                ? `${currentUserData.lastXpUpdateMonth === getWarsawMonthKey() ? (currentUserData.monthlyXp || 0) : 0} XP`
                : `${currentUserData.xp ?? 0} / 200 XP`
              }
            </div>
            {currentUserData.streak && currentUserData.streak > 0 ? (
              <div className="text-[9px] font-semibold text-orange-400 flex items-center justify-end gap-0.5 mt-0.5">
                <span>🔥 {currentUserData.streak}d serii</span>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-950 rounded-xl border border-slate-850">
        <button
          id="tab-lb-global"
          type="button"
          onClick={() => {
            setActiveTab("global");
          }}
          className={`py-2 rounded-lg text-[10px] uppercase font-bold tracking-wider text-center cursor-pointer transition-all flex items-center justify-center gap-1.5 ${
            activeTab === "global"
              ? "bg-indigo-600 text-white font-extrabold shadow-sm"
              : "text-slate-400 hover:text-white"
          }`}
        >
          <Trophy className="w-3.5 h-3.5" />
          <span>Poziomy globalne ({globalTopUsers.length})</span>
        </button>
        <button
          id="tab-lb-friends"
          type="button"
          onClick={() => {
            setActiveTab("friends");
          }}
          className={`py-2 rounded-lg text-[10px] uppercase font-bold tracking-wider text-center cursor-pointer transition-all flex items-center justify-center gap-1.5 ${
            activeTab === "friends"
              ? "bg-indigo-600 text-white font-extrabold shadow-sm"
              : "text-slate-400 hover:text-white"
          }`}
        >
          <Users className="w-3.5 h-3.5" />
          <span>Moi znajomi ({currentUserData?.friends?.length ?? 0})</span>
        </button>
      </div>

      {/* Period Filter Selector */}
      <div className="flex items-center justify-between px-1 text-xs py-0.5">
        <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Okres rankingu</span>
        <div className="flex bg-slate-950 p-0.5 rounded-lg border border-slate-850">
          <button
            id="period-all-time"
            type="button"
            onClick={() => setPeriod("all")}
            className={`px-3 py-1 rounded-md text-[9px] uppercase font-extrabold tracking-wider transition-all cursor-pointer ${
              period === "all"
                ? "bg-indigo-600 text-white shadow-sm font-black"
                : "text-slate-400 hover:text-white"
            }`}
          >
            Wszech czasów
          </button>
          <button
            id="period-monthly"
            type="button"
            onClick={() => setPeriod("monthly")}
            className={`px-3 py-1 rounded-md text-[9px] uppercase font-extrabold tracking-wider transition-all cursor-pointer ${
              period === "monthly"
                ? "bg-indigo-600 text-white shadow-sm font-black"
                : "text-slate-400 hover:text-white"
            }`}
          >
            Miesięczny
          </button>
        </div>
      </div>

      {/* Leaderboard Entries List */}
      <div className="flex flex-col gap-2.5 max-h-[480px] overflow-y-auto pr-1">
        {visibleList.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center py-8 text-center bg-slate-950/40 border border-slate-850/50 rounded-2xl p-4">
            <Trophy className="w-6 h-6 text-slate-600 mb-2 opacity-50" />
            <p className="text-xs text-slate-400 font-sans font-semibold">Tabela jest pusta</p>
            <p className="text-[10px] text-slate-500 mt-1 max-w-[200px] leading-relaxed">
              {activeTab === "friends" 
                ? "Dodaj znajomych w aplikacji, aby zobaczyć ich pozycję oraz postępy w nauce!" 
                : "Brak pomyślnych wyników do załadowania."}
            </p>
          </div>
        ) : (
          visibleList.map((leaderUser, index) => {
            // Find absolute rank in the fully sorted list
            const absoluteRank = filteredList.findIndex(u => u.id === leaderUser.id) + 1;
            const isMe = leaderUser.id === currentUserId;

            // Compute XP progress percentage
            const rawXP = leaderUser.xp ?? 0;
            const progressPercentage = Math.min(100, Math.max(0, (rawXP / 200) * 100));

            // Dynamic up-to-date avatar lookup from real-time snapshot
            const matchedRegistered = allRegisteredUsers.find(u => 
              (u.id && leaderUser.id && u.id === leaderUser.id) || 
              u.name.toLowerCase().trim() === leaderUser.name.toLowerCase().trim() || 
              u.nickname.toLowerCase().trim() === leaderUser.nickname.toLowerCase().trim()
            );
            const leaderAvatarUrl = matchedRegistered?.avatarUrl || leaderUser.avatarUrl;
            const leaderIsPremium = !!matchedRegistered?.isPremium;

            return (
              <div
                key={leaderUser.id ? `${leaderUser.id}-${index}` : `${leaderUser.nickname || 'user'}-${index}`}
                className={`flex items-center gap-3 p-3 rounded-2xl border transition-all relative ${
                  isMe
                    ? "bg-indigo-600/10 border-indigo-500/30 shadow shadow-indigo-500/5"
                    : "bg-slate-950/60 border-slate-850/60 hover:bg-slate-950"
                }`}
              >
                {/* Ranking rank badge */}
                <div className="shrink-0">
                  {getRankBadge(absoluteRank)}
                </div>

                {/* Main avatar */}
                <div className="shrink-0 relative">
                  <div className={`w-9 h-9 rounded-full font-bold border overflow-hidden flex items-center justify-center text-xs relative ${
                    isMe
                      ? "bg-indigo-500 text-white border-indigo-400 shadow-md shadow-indigo-500/20"
                      : "bg-slate-900 text-slate-300 border-slate-800"
                  } ${leaderIsPremium ? "ring-2 ring-amber-400 ring-offset-1 ring-offset-slate-950" : ""}`}>
                    {leaderAvatarUrl ? (
                      <CachedImage 
                        src={leaderAvatarUrl} 
                        alt={leaderUser.name} 
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span>{leaderUser.name.charAt(0).toUpperCase()}</span>
                    )}
                    {isMe && (
                      <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-500 border border-slate-950 animate-pulse z-10" />
                    )}
                  </div>
                </div>

                {/* Username label & level goals indicator */}
                <div className="flex-1 min-w-0 text-left">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onViewUserProfile?.(leaderUser.nickname || leaderUser.name)}
                      className={`text-xs font-black truncate cursor-pointer hover:underline transition-colors bg-transparent border-0 p-0 text-left ${
                        isMe ? "text-indigo-300" : "text-slate-100 hover:text-indigo-400"
                      }`}
                    >
                      {leaderUser.name}
                    </button>
                    {leaderIsPremium && (
                      <span className="shrink-0" title="Użytkownik Premium (VIP)">
                        <Crown className="w-3 h-3 text-amber-400 fill-amber-400" />
                      </span>
                    )}
                    {isMe && (
                      <span className="px-1.5 py-0.5 rounded text-[8px] bg-indigo-500 text-white uppercase tracking-wider font-extrabold font-mono shrink-0">
                        TY
                      </span>
                    )}
                  </div>
                  
                  <div className="flex items-center gap-1 mt-0.5">
                    <span className="text-[9px] font-mono font-bold text-slate-500 uppercase tracking-wide">
                      @{leaderUser.nickname}
                    </span>
                    <span className="text-slate-600 text-[9px]">•</span>
                    <span className="text-[9px] text-slate-400 bg-slate-900 border border-slate-850 px-1.5 py-0.5 rounded font-medium">
                      {leaderUser.category}
                    </span>
                  </div>

                  {/* Micro Progress bar for next level */}
                  <div className="mt-2 space-y-1">
                    <div className="flex items-center justify-between text-[8px] font-mono text-slate-500 font-bold">
                      <span>{period === "monthly" ? "XP w tym miesiącu" : "Postęp"}</span>
                      <span className="text-indigo-400">
                        {period === "monthly"
                          ? `${leaderUser.lastXpUpdateMonth === getWarsawMonthKey() ? (leaderUser.monthlyXp || 0) : 0} XP`
                          : `${rawXP} / 200 XP`
                        }
                      </span>
                    </div>
                    <div className="w-full h-1 bg-slate-900 rounded-full overflow-hidden border border-slate-850/40">
                      <div
                        className={`h-full rounded-full transition-all duration-700 bg-gradient-to-r from-indigo-500 to-indigo-400`}
                        style={{
                          width: `${period === "monthly"
                            ? Math.min(100, Math.max(0, (((leaderUser.lastXpUpdateMonth === getWarsawMonthKey() ? (leaderUser.monthlyXp || 0) : 0) / 1000) * 100)))
                            : progressPercentage}%`
                        }}
                      />
                    </div>
                  </div>
                </div>

                {/* Current level display */}
                <div className="shrink-0 text-right pl-1">
                  <div className="text-[9px] font-bold text-slate-500 tracking-wider">
                    {period === "monthly" ? "MIESIĄC" : "LEVEL"}
                  </div>
                  <div className="text-lg font-black font-mono text-indigo-400 leading-none">
                    {period === "monthly"
                      ? `+${leaderUser.lastXpUpdateMonth === getWarsawMonthKey() ? (leaderUser.monthlyXp || 0) : 0}`
                      : leaderUser.level
                    }
                  </div>
                  {leaderUser.streak && leaderUser.streak > 0 ? (
                    <div className="text-[8px] font-mono font-semibold text-orange-400 flex items-center justify-end gap-0.5 mt-0.5">
                      <span>🔥 {leaderUser.streak}d</span>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export default memo(Leaderboard);

