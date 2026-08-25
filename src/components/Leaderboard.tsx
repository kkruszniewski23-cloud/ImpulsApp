import React, { useState, useEffect } from "react";
import { Award, Shield, Users, Trophy, Zap, Target, Star } from "lucide-react";
import { auth } from "../firebase";
import { CachedImage } from "./CachedImage";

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
}

interface LeaderboardProps {
  allRegisteredUsers: LeaderboardUser[];
  onViewUserProfile?: (nickname: string) => void;
  onOpenNotifications?: (text: string) => void;
}

export default function Leaderboard({ allRegisteredUsers = [], onViewUserProfile, onOpenNotifications }: LeaderboardProps) {
  const [activeTab, setActiveTab] = useState<"global" | "friends">("global");
  const [period, setPeriod] = useState<"all" | "monthly">("all");

  // SSE/WS live simulation states
  const [simulationActive, setSimulationActive] = useState<boolean>(false);
  const [simulatedUsers, setSimulatedUsers] = useState<LeaderboardUser[]>([]);
  const [lastUpdatedUserId, setLastUpdatedUserId] = useState<string | null>(null);

  // Sync simulatedUsers with allRegisteredUsers when live Firebase data completes
  useEffect(() => {
    if (!simulationActive) {
      setSimulatedUsers(allRegisteredUsers);
    }
  }, [allRegisteredUsers, simulationActive]);

  // Mock SSE/WebSocket updates
  useEffect(() => {
    let intervalId: any;
    if (simulationActive) {
      intervalId = setInterval(() => {
        setSimulatedUsers((prevList) => {
          if (prevList.length === 0) return prevList;
          
          // Select a random user (prefer non-current-user for realism)
          const currentUid = auth.currentUser?.uid;
          const candidates = prevList.filter(u => u.id !== currentUid);
          if (candidates.length === 0) return prevList;
          
          const targetIndex = prevList.findIndex(
            u => u.id === candidates[Math.floor(Math.random() * candidates.length)].id
          );
          if (targetIndex === -1) return prevList;

          const updatedList = [...prevList];
          const testUser = { ...updatedList[targetIndex] };
          
          // Add 30-75 XP
          const xpGained = Math.floor(Math.random() * 45) + 30;
          const currentXp = testUser.xp ?? 0;
          let newXp = currentXp + xpGained;
          let newLvl = testUser.level;
          
          if (newXp >= 200) {
            newXp -= 200;
            newLvl += 1;
            if (onOpenNotifications) {
              onOpenNotifications(`⚡ [SSE Link] Gracz @${testUser.nickname} awansował na LVL ${newLvl}! 🏆`);
            }
          }
          
          testUser.xp = newXp;
          testUser.level = newLvl;

          const currentMonthStr = new Date().toISOString().substring(0, 7);
          const isSameMonth = testUser.lastXpUpdateMonth === currentMonthStr;
          testUser.lastXpUpdateMonth = currentMonthStr;
          testUser.monthlyXp = isSameMonth ? (testUser.monthlyXp || 0) + xpGained : xpGained;

          updatedList[targetIndex] = testUser;
          
          setLastUpdatedUserId(testUser.id || testUser.nickname);
          setTimeout(() => setLastUpdatedUserId(null), 1500);

          return updatedList;
        });
      }, 4000);
    }

    return () => clearInterval(intervalId);
  }, [simulationActive, onOpenNotifications]);

  const currentUserId = auth.currentUser?.uid;

  // Find the current user details in the list
  const currentUserData = simulatedUsers.find(u => u.id === currentUserId);

  // Compute list based on tab
  const getFilteredList = () => {
    let list = [...simulatedUsers];

    if (activeTab === "friends") {
      // Current user's friends list
      const friendsNicknames = currentUserData?.friends || [];
      list = list.filter(u => 
        u.id === currentUserId || 
        friendsNicknames.some(fNick => fNick.toLowerCase().trim() === u.nickname.toLowerCase().trim())
      );
    }

    const currentMonthStr = new Date().toISOString().substring(0, 7);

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
          <div className="w-6 h-6 rounded-full bg-gradient-to-r from-slate-300 via-slate-200 to-slate-400 flex items-center justify-center text-[10px] font-black text-slate-950 shadow-md shadow-slate-350/10 border border-slate-100">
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
          <div className="w-9 h-9 rounded-xl bg-indigo-550/10 flex items-center justify-center text-indigo-400">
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
                ? `${currentUserData.lastXpUpdateMonth === new Date().toISOString().substring(0, 7) ? (currentUserData.monthlyXp || 0) : 0} XP`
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
              : "text-slate-450 text-slate-400 hover:text-white"
          }`}
        >
          <Trophy className="w-3.5 h-3.5" />
          <span>Poziomy globalne ({simulatedUsers.length})</span>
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
              : "text-slate-450 text-slate-400 hover:text-white"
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
                : "text-slate-450 text-slate-400 hover:text-white"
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
            <Trophy className="w-6 h-6 text-slate-650 mb-2 opacity-50" />
            <p className="text-xs text-slate-400 font-sans font-semibold">Tabela jest pusta</p>
            <p className="text-[10px] text-slate-550 text-slate-500 mt-1 max-w-[200px] leading-relaxed">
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
            
            // Highlight row on simulation updates
            const isFlashUpdate = lastUpdatedUserId === (leaderUser.id || leaderUser.nickname);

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

            return (
              <div
                key={leaderUser.id ? `${leaderUser.id}-${index}` : `${leaderUser.nickname || 'user'}-${index}`}
                className={`flex items-center gap-3 p-3 rounded-2xl border transition-all relative ${
                  isMe
                    ? "bg-indigo-600/10 border-indigo-500/30 shadow shadow-indigo-500/5"
                    : "bg-slate-950/60 border-slate-850/60 hover:bg-slate-950"
                } ${isFlashUpdate ? "border-indigo-400 bg-indigo-500/10 scale-[1.01]" : ""}`}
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
                  }`}>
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
                    <p
                      onClick={() => onViewUserProfile?.(leaderUser.nickname || leaderUser.name)}
                      className={`text-xs font-black truncate cursor-pointer hover:underline transition-colors ${
                        isMe ? "text-indigo-300" : "text-slate-100 hover:text-indigo-400"
                      }`}
                    >
                      {leaderUser.name}
                    </p>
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
                    <span className="text-slate-650 text-slate-600 text-[9px]">•</span>
                    <span className="text-[9px] text-slate-405 text-slate-400 bg-slate-900 border border-slate-850 px-1.5 py-0.5 rounded font-medium">
                      {leaderUser.category}
                    </span>
                  </div>

                  {/* Micro Progress bar for next level */}
                  <div className="mt-2 space-y-1">
                    <div className="flex items-center justify-between text-[8px] font-mono text-slate-500 font-bold">
                      <span>{period === "monthly" ? "XP w tym miesiącu" : "Postęp"}</span>
                      <span className="text-indigo-400">
                        {period === "monthly"
                          ? `${leaderUser.lastXpUpdateMonth === new Date().toISOString().substring(0, 7) ? (leaderUser.monthlyXp || 0) : 0} XP`
                          : `${rawXP} / 200 XP`
                        }
                      </span>
                    </div>
                    <div className="w-full h-1 bg-slate-900 rounded-full overflow-hidden border border-slate-850/40">
                      <div
                        className={`h-full rounded-full transition-all duration-700 bg-gradient-to-r from-indigo-500 to-indigo-400`}
                        style={{
                          width: `${period === "monthly"
                            ? Math.min(100, Math.max(0, (((leaderUser.lastXpUpdateMonth === new Date().toISOString().substring(0, 7) ? (leaderUser.monthlyXp || 0) : 0) / 1000) * 100)))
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
                      ? `+${leaderUser.lastXpUpdateMonth === new Date().toISOString().substring(0, 7) ? (leaderUser.monthlyXp || 0) : 0}`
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

