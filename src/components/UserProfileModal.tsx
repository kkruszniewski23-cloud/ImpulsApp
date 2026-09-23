import React, { useState, useEffect } from "react";
import { UserPreferences, UserStats, Badge } from "../types";
import { Shield, Award, Calendar, Sparkles, CheckCircle2, Star, Gem, Check, X, Lock, UserPlus } from "lucide-react";
import { CachedImage } from "./CachedImage";
import Modal from "./Modal";
import { db } from "../firebase";
import { collection, query, where, limit, getDocs } from "firebase/firestore";

interface UserProfileModalProps {
  isOpen: boolean;
  name: string | null; // This is the nickname/identifier of the profile being viewed
  onClose: () => void;
  currentUserPrefs: UserPreferences | null;
  currentUserStats: UserStats | null;
  friendsList: string[];
  sentRequests: string[];
  receivedRequests: string[];
  onSendFriendRequest: (nickname: string) => void;
  onAcceptFriendRequest: (nickname: string) => void;
  onRemoveFriend: (nickname: string) => void;
  allRegisteredUsers?: any[];
  // App Store release readiness review: Apple's guideline 1.2 (User
  // Generated Content) requires a way to block another user. blockedUserIds
  // holds the CURRENT user's own outgoing blocks (real Firestore uids);
  // onBlockUser/onUnblockUser need the target's uid too, which is only
  // resolvable once the profile is matched against allRegisteredUsers
  // below (see VisitedProfileData.id) -- unlike friend actions, this can't
  // work off nickname/name alone.
  blockedUserIds?: string[];
  onBlockUser?: (userId: string, nickname: string) => void;
  onUnblockUser?: (userId: string, nickname: string) => void;
}

export interface VisitedProfileData {
  id?: string;
  name: string;
  nickname: string;
  email: string;
  interests: string[];
  goals: string[];
  level: number;
  xp: number;
  streak: number;
  completedCount: number;
  rank: string;
  badges: Badge[];
  avatarUrl?: string;
  isNotFound?: boolean;
  isBanned?: boolean;
}

export function getUserProfileData(
  name: string,
  currentUserPrefs?: UserPreferences | null,
  currentUserStats?: UserStats | null,
  allRegisteredUsers: any[] = []
): VisitedProfileData {
  const normalized = name.trim().toLowerCase();
  const normalizedNoSpaces = normalized.replace(/\s+/g, "");
  
  // If it's the current user, return their live data!
  if (currentUserPrefs && (
    normalized === currentUserPrefs.name.toLowerCase().trim() || 
    normalizedNoSpaces === (currentUserPrefs.nickname || "").toLowerCase().replace(/\s+/g, "") ||
    normalized === "ja"
  )) {
    const level = currentUserStats?.level || 1;
    let rank = "Brązowy Wojownik";
    if (level >= 15) rank = "Diamentowy Czempion";
    else if (level >= 10) rank = "Platynowy Lider";
    else if (level >= 6) rank = "Złoty Laureat";
    else if (level >= 3) rank = "Srebrny Mistrz";

    return {
      name: currentUserPrefs.name,
      nickname: currentUserPrefs.nickname || "ja",
      email: currentUserPrefs.email,
      interests: currentUserPrefs.interests || [],
      goals: currentUserPrefs.goals || [],
      level: level,
      xp: currentUserStats?.xp || 0,
      streak: currentUserStats?.streak || 0,
      completedCount: currentUserStats?.completedCount || 0,
      rank: rank,
      badges: currentUserStats?.badges || [],
      avatarUrl: currentUserPrefs.avatarUrl || ""
    };
  }

  // Look up in registered users list first!
  const dbUser = allRegisteredUsers.find(u => {
    const uNick = (u.nickname || "").toLowerCase().trim();
    const uNickNoSpaces = uNick.replace(/\s+/g, "");
    const uName = (u.name || "").toLowerCase().trim();
    const uNameNoSpaces = uName.replace(/\s+/g, "");
    
    return uNick === normalized || 
           uNickNoSpaces === normalizedNoSpaces ||
           uName === normalized || 
           uNameNoSpaces === normalizedNoSpaces;
  });

  if (dbUser) {
    const level = dbUser.level || 1;
    let rank = "Brązowy Wojownik";
    if (level >= 15) rank = "Diamentowy Czempion";
    else if (level >= 10) rank = "Platynowy Lider";
    else if (level >= 6) rank = "Złoty Laureat";
    else if (level >= 3) rank = "Srebrny Mistrz";

    return {
      id: dbUser.id,
      name: dbUser.name,
      nickname: dbUser.nickname || normalized,
      // dbUser comes from the public users list (audit C1: email is no longer
      // stored there), so this is always the placeholder -- never displayed.
      email: `${(dbUser.nickname || dbUser.name).toLowerCase().replace(/\s+/g, ".")}@example.com`,
      interests: dbUser.interests || [],
      goals: dbUser.goals || [],
      level: level,
      xp: dbUser.xp || 0,
      streak: dbUser.streak || 0,
      completedCount: dbUser.completedCount || 0,
      rank: rank,
      // audit (independent review, 4th audit round): used to fall back to
      // getMockBadgesForUser -- a level/streak heuristic that FABRICATED an
      // entirely fictitious badge-unlock history (complete with invented
      // unlockedAt dates) for any real account whose own `badges` field
      // happened to be empty/missing, displaying achievements the person
      // never actually earned on their own public profile. An honest empty
      // list (all-locked, matching what the badge grid already renders for
      // a genuinely new account) is what a viewer should see instead.
      badges: dbUser.badges || [],
      avatarUrl: dbUser.avatarUrl || "",
      isBanned: dbUser.isBanned === true
    };
  }

  // If user is not found in database and is not the current user, return not found flag
  return {
    name,
    nickname: name,
    email: "",
    interests: [],
    goals: [],
    level: 0,
    xp: 0,
    streak: 0,
    completedCount: 0,
    rank: "",
    badges: [],
    avatarUrl: "",
    isNotFound: true
  };
}


export default function UserProfileModal({
  isOpen,
  name,
  onClose,
  currentUserPrefs,
  currentUserStats,
  friendsList = [],
  sentRequests = [],
  receivedRequests = [],
  onSendFriendRequest,
  onAcceptFriendRequest,
  onRemoveFriend,
  allRegisteredUsers = [],
  blockedUserIds = [],
  onBlockUser,
  onUnblockUser
}: UserProfileModalProps) {
  const [selectedBadge, setSelectedBadge] = useState<Badge | null>(null);
  const [resolvedId, setResolvedId] = useState<string | undefined>(undefined);

  // getUserProfileData is safe to call with an empty name (falls into its
  // own "not found" branch) -- computed unconditionally here, before the
  // `!isOpen || !name` early return below, because the effect right after
  // it must run on every render per React's Rules of Hooks, and needs
  // `profile` to decide whether it has anything to resolve.
  const profile = getUserProfileData(name || "", currentUserPrefs, currentUserStats, allRegisteredUsers);

  // App Store release readiness review (independent audit round 7):
  // profile.id above only ever comes from allRegisteredUsers, App.tsx's
  // arbitrary limit(50) sample of the whole users collection -- for the
  // overwhelming majority of real accounts (found via search, a comment,
  // or the friends list, all of which only pass a name/nickname through
  // onViewUserProfile) that sample doesn't contain this profile, so
  // profile.id is undefined, the block/unblock buttons below silently
  // don't render at all, and `isBlocked` can wrongly read false for
  // someone already blocked. Same "capped sample" bug class already fixed
  // for handleSendFriendRequest (App.tsx now queries nicknameLowercase
  // directly instead of relying on this sample) -- same fix here, scoped
  // to just resolving a real uid when the sample didn't have one.
  useEffect(() => {
    let cancelled = false;
    if (!isOpen || !name || profile.id || profile.isNotFound) {
      setResolvedId(undefined);
      return;
    }
    const normalized = profile.nickname.trim().toLowerCase();
    if (!normalized) return;
    getDocs(query(collection(db, "users"), where("nicknameLowercase", "==", normalized), limit(1)))
      .then((snap) => {
        if (!cancelled && !snap.empty) setResolvedId(snap.docs[0].id);
      })
      .catch((err) => console.error("Failed to resolve profile uid:", err));
    return () => { cancelled = true; };
  }, [isOpen, name, profile.id, profile.isNotFound, profile.nickname]);

  if (!isOpen || !name) return null;

  const effectiveId = profile.id || resolvedId;

  if (profile.isNotFound) {
    return (
      <Modal
        onClose={onClose}
        ariaLabel="Profil nie istnieje"
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-xs select-none animate-fade-in font-sans"
      >
        <div className="relative w-full max-w-sm bg-slate-900 border border-slate-800 rounded-[24px] overflow-hidden flex flex-col shadow-2xl p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-rose-500/10 text-rose-500 flex items-center justify-center mx-auto text-xl border border-rose-500/20">
            ⚠️
          </div>
          <div className="space-y-1">
            <h4 className="text-sm font-bold text-white">Profil nie istnieje</h4>
            <p className="text-xs text-slate-400">Użytkownik o pseudonimie <span className="text-indigo-400 font-bold">@{name}</span> nie został odnaleziony w naszej społeczności.</p>
          </div>
          <button
            onClick={onClose}
            className="w-full py-2.5 rounded-xl bg-slate-850 hover:bg-slate-800 text-white text-xs font-bold uppercase cursor-pointer border border-slate-800 transition-colors"
          >
            Zamknij
          </button>
        </div>
      </Modal>
    );
  }

  const getTierColor = (tier: string) => {
    switch (tier) {
      case "Bronze": return "from-amber-700 to-amber-900 border-amber-600 text-amber-100";
      case "Silver": return "from-slate-400 to-slate-600 border-slate-300 text-slate-100";
      case "Gold": return "from-yellow-500 to-amber-600 border-yellow-400 text-yellow-100";
      case "Platinum": return "from-sky-500 to-indigo-600 border-sky-400 text-sky-100";
      case "Diamond": return "from-purple-500 to-pink-600 border-purple-400 text-pink-100";
      default: return "from-gray-700 to-gray-900 border-gray-600 text-gray-100";
    }
  };

  const getTierIcon = (tier: string) => {
    switch (tier) {
      case "Bronze": return <Award className="w-5 h-5 text-amber-500" />;
      case "Silver": return <Shield className="w-5 h-5 text-slate-400" />;
      case "Gold": return <Star className="w-5 h-5 text-yellow-400" />;
      case "Platinum": return <Sparkles className="w-5 h-5 text-sky-400" />;
      case "Diamond": return <Gem className="w-5 h-5 text-purple-400" />;
      default: return <Award className="w-5 h-5" />;
    }
  };

  const XP_PER_LEVEL = 200;
  const xpProgressPercent = Math.min(100, (profile.xp / XP_PER_LEVEL) * 100);

  const lowercaseName = name.trim().toLowerCase();
  const lowercaseNameNoSpaces = lowercaseName.replace(/\s+/g, "");

  const profileNameLower = profile.name.trim().toLowerCase();
  const profileNameLowerNoSpaces = profileNameLower.replace(/\s+/g, "");

  const profileNickLower = profile.nickname.trim().toLowerCase();
  const profileNickLowerNoSpaces = profileNickLower.replace(/\s+/g, "");

  // Decide friendship and self-state based on unique nickname keys
  const isOwnProfile = !!(currentUserPrefs && (
    lowercaseName === "ja" ||
    (currentUserPrefs.nickname && (lowercaseName === currentUserPrefs.nickname.toLowerCase() || profileNickLower === currentUserPrefs.nickname.toLowerCase())) ||
    (currentUserPrefs.name && (lowercaseName === currentUserPrefs.name.toLowerCase() || profileNameLower === currentUserPrefs.name.toLowerCase()))
  ));

  const isFriend = friendsList.some(f => {
    const flistLower = f.toLowerCase().trim();
    const flistNoSpaces = flistLower.replace(/\s+/g, "");
    return flistLower === profileNameLower || 
           flistLower === profileNickLower || 
           flistLower === lowercaseName ||
           flistNoSpaces === profileNameLowerNoSpaces ||
           flistNoSpaces === profileNickLowerNoSpaces ||
           flistNoSpaces === lowercaseNameNoSpaces;
  });

  const isSentRequest = sentRequests.some(r => {
    const rLower = r.toLowerCase().trim();
    const rNoSpaces = rLower.replace(/\s+/g, "");
    return rLower === profileNameLower || 
           rLower === profileNickLower || 
           rLower === lowercaseName ||
           rNoSpaces === profileNameLowerNoSpaces ||
           rNoSpaces === profileNickLowerNoSpaces ||
           rNoSpaces === lowercaseNameNoSpaces;
  });

  // audit (independent review, 4th audit round): the sections below marked
  // "BLURRED FOR NON-FRIENDS" used to render the real streak/completedCount/
  // interests/goals/badge-count into the DOM unconditionally and only apply
  // a CSS `filter: blur` on top -- the real data was already in the page,
  // trivially recovered via devtools (inspect the element, disable the
  // filter, or just read textContent) without ever becoming a friend.
  // canViewPrivateData now gates what actually gets rendered, not just how
  // it's styled; the blur/lock overlay stays purely as the visual affordance
  // it always looked like.
  const canViewPrivateData = isOwnProfile || isFriend;

  const isBlocked = !!effectiveId && blockedUserIds.includes(effectiveId);

  const isReceivedRequest = receivedRequests.some(r => {
    const rLower = r.toLowerCase().trim();
    const rNoSpaces = rLower.replace(/\s+/g, "");
    return rLower === profileNameLower || 
           rLower === profileNickLower || 
           rLower === lowercaseName ||
           rNoSpaces === profileNameLowerNoSpaces ||
           rNoSpaces === profileNickLowerNoSpaces ||
           rNoSpaces === lowercaseNameNoSpaces;
  });

  return (
    <Modal
      onClose={onClose}
      ariaLabel="Profil użytkownika"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm select-none animate-fade-in"
    >
      <div className="relative w-full max-w-lg bg-slate-900 border border-slate-800 rounded-[28px] overflow-hidden max-h-[90vh] flex flex-col shadow-2xl">

        {/* Header bar controls only */}
        <div className="flex items-center justify-between p-5 border-b border-slate-800/60 shrink-0">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-indigo-400" />
            <h3 className="text-sm font-bold text-slate-400 uppercase tracking-widest font-mono">Profil użytkownika</h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Zamknij"
            className="p-1 rounded-lg bg-slate-950/60 text-slate-400 hover:text-white hover:bg-slate-800 border border-slate-800/40 cursor-pointer transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Dynamic scrollable profile wrapper */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 scrollbar-none">

          {profile.isBanned && (
            <div className="p-4 rounded-[20px] bg-red-500/10 border border-red-500/20 text-center space-y-1.5 flex flex-col items-center justify-center text-red-400 animate-pulse">
              <Shield className="w-5 h-5 text-red-500" />
              <span className="text-xs font-bold uppercase tracking-wider font-mono">Użytkownik Zbanowany</span>
              <p className="text-[11px] text-slate-300 leading-normal">
                To konto zostało zablokowane za złamanie regulaminu aplikacji.
              </p>
            </div>
          )}
          
          {/* Avatar Name & Badge line */}
          <div className="flex items-center gap-4 p-5 rounded-[24px] bg-slate-950/50 border border-slate-850/60 shadow-inner">
            <div className="w-16 h-16 rounded-full overflow-hidden bg-gradient-to-tr from-indigo-500 via-purple-500 to-cyan-500 flex items-center justify-center text-xl font-black text-white shrink-0 relative">
              {profile.avatarUrl ? (
                <CachedImage 
                  src={profile.avatarUrl} 
                  alt={profile.name} 
                  className="w-full h-full object-cover"
                />
              ) : (
                <span>{profile.name.charAt(0).toUpperCase()}</span>
              )}
              {isOwnProfile && <span className="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-500 border-2 border-slate-900 z-10" />}
            </div>
            
            <div className="flex-1 min-w-0">
              <h4 className="text-lg font-bold text-white leading-tight truncate">{profile.name}</h4>
              <p className="text-xs text-slate-400 truncate mb-2">@{profile.nickname}</p>
              
              <div className="flex flex-wrap gap-2">
                <span className="text-[10px] bg-indigo-500/10 border border-indigo-500/20 px-2 py-0.5 rounded-md font-mono font-bold text-indigo-400 uppercase tracking-wider">
                  Poziom {profile.level}
                </span>
                <span className="text-[10px] bg-indigo-500/15 border border-indigo-500/30 px-2 py-0.5 rounded-md font-mono font-bold text-indigo-300 uppercase tracking-wider">
                  🏆 Ranga: {profile.rank}
                </span>
              </div>
            </div>
          </div>

          {/* PRIVACY / FRIENDSHIP ACTIONS PANEL */}
          {!isOwnProfile && (
            <div className="p-4 rounded-2xl bg-slate-950/60 border border-slate-800 text-center space-y-3 shrink-0">
              {isBlocked ? (
                // App Store release readiness review: a blocked profile
                // shows only the unblock action, not the friend-request
                // panel below -- you can't befriend someone the create
                // rule (isBlocked() in firestore.rules) would reject.
                <div className="flex flex-col items-center gap-2">
                  <span className="text-xs text-red-400 font-bold flex items-center gap-1.5">
                    🚫 Zablokowałeś tego użytkownika
                  </span>
                  <p className="text-[10px] text-slate-400">Nie widzisz jego treści, a on nie może się z Tobą kontaktować.</p>
                  {onUnblockUser && effectiveId && (
                    <button
                      onClick={() => onUnblockUser(effectiveId!, profile.nickname)}
                      className="mt-1 px-3.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-xl text-[10px] font-bold cursor-pointer transition-all"
                    >
                      Odblokuj
                    </button>
                  )}
                </div>
              ) : isFriend ? (
                <div className="flex flex-col items-center gap-2">
                  <span className="text-xs text-emerald-400 font-bold flex items-center gap-1.5">
                    <Check className="w-4 h-4 text-emerald-400" /> Jesteście znajomymi!
                  </span>
                  <p className="text-[10px] text-slate-400">Masz pełny wgląd w osiągnięcia, streak i cele użytkownika.</p>
                  <button
                    onClick={() => onRemoveFriend(name)}
                    className="mt-1 px-3.5 py-1.5 bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 text-red-400 rounded-xl text-[10px] font-bold cursor-pointer transition-all"
                  >
                    Usuń ze znajomych
                  </button>
                </div>
              ) : isSentRequest ? (
                <div className="flex flex-col items-center py-1">
                  <span className="text-xs text-indigo-300 font-bold flex items-center gap-1.5 animate-pulse">
                    ⏳ Zaproszenie wysłane
                  </span>
                  <p className="text-[10px] text-slate-500 mt-1">Oczekiwanie na akceptację przez @{profile.nickname}...</p>
                </div>
              ) : isReceivedRequest ? (
                <div className="space-y-2">
                  <p className="text-xs text-amber-400 font-bold">Otrzymałeś zaproszenie od @{profile.nickname}!</p>
                  <div className="flex justify-center gap-2">
                    <button
                      onClick={() => onAcceptFriendRequest(name)}
                      className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold cursor-pointer transition-colors shadow-lg shadow-indigo-600/20"
                    >
                      Zaakceptuj zaproszenie
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs text-slate-400 p-1">Zdobyte osiągnięcia i zadania są ukryte. Dodaj użytkownika do znajomych, aby odblokować pełny profil.</p>
                  <button
                    onClick={() => onSendFriendRequest(name)}
                    className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-lg shadow-indigo-600/20"
                  >
                    <UserPlus className="w-4 h-4" /> Dodaj do znajomych
                  </button>
                </div>
              )}
              {!isBlocked && onBlockUser && effectiveId && (
                <button
                  onClick={() => onBlockUser(effectiveId!, profile.nickname)}
                  className="text-[10px] text-slate-500 hover:text-red-400 font-bold cursor-pointer underline decoration-dotted decoration-slate-700 hover:decoration-red-400/60"
                >
                  Zablokuj użytkownika
                </button>
              )}
            </div>
          )}

          {/* XP & Progress */}
          <div className="p-5 rounded-[24px] bg-slate-950/40 border border-slate-850/40">
            <div className="flex justify-between text-xs font-medium mb-2 font-mono">
              <span className="text-slate-400">Punkty Doświadczenia (XP)</span>
              <span className="text-indigo-400 font-bold">{profile.xp} / {XP_PER_LEVEL} XP</span>
            </div>
            <div className="h-2 bg-slate-950 rounded-full overflow-hidden">
              <div 
                className="h-full bg-gradient-to-r from-indigo-500 to-indigo-600 transition-all duration-500"
                style={{ width: `${xpProgressPercent}%` }}
              />
            </div>
          </div>

          {/* Core Level-Stats Grid (REDACTED, NOT JUST BLURRED, FOR NON-FRIENDS) */}
          <div className="relative">
            <div className={`grid grid-cols-2 gap-4 transition-all duration-300 ${!canViewPrivateData ? "filter blur-md pointer-events-none select-none grayscale" : ""}`}>
              <div className="p-4 rounded-[20px] bg-slate-950/40 border border-slate-850/40 flex flex-col justify-between">
                <span className="text-slate-400 text-[11px] font-semibold flex items-center gap-1.5 mb-2 uppercase tracking-wider font-mono">
                  <Calendar className="w-3.5 h-3.5 text-indigo-400" /> Seria dni
                </span>
                <div>
                  <div className="text-xl font-black text-white leading-tight">
                    {canViewPrivateData ? profile.streak : "•••"} <span className="text-xs font-bold text-indigo-400">dni</span>
                  </div>
                  <p className="text-[9px] text-slate-500">Nieprzerwana seria wyzwań</p>
                </div>
              </div>

              <div className="p-4 rounded-[20px] bg-slate-950/40 border border-slate-850/40 flex flex-col justify-between">
                <span className="text-slate-400 text-[11px] font-semibold flex items-center gap-1.5 mb-2 uppercase tracking-wider font-mono">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> Ukończone
                </span>
                <div>
                  <div className="text-xl font-black text-white leading-tight">
                    {canViewPrivateData ? profile.completedCount : "•••"}
                  </div>
                  <p className="text-[9px] text-slate-500">Zwycięstwa nad nawykami</p>
                </div>
              </div>
            </div>
            {!canViewPrivateData && (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-4 bg-slate-950/40 rounded-[20px] border border-slate-850/20 backdrop-blur-xs">
                <Lock className="w-5 h-5 text-indigo-400 mb-1" />
                <span className="text-[10px] font-black text-slate-300 font-mono uppercase tracking-wider">Zablokowane</span>
              </div>
            )}
          </div>

          {/* Interests & Goals List (REDACTED, NOT JUST BLURRED, FOR NON-FRIENDS) */}
          <div className="relative">
            <div className={`p-5 rounded-[24px] bg-slate-950/40 border border-slate-850/40 space-y-4 transition-all duration-300 ${!canViewPrivateData ? "filter blur-md pointer-events-none select-none grayscale" : ""}`}>
              <div>
                <span className="block text-[10px] font-black uppercase tracking-widest text-slate-500 mb-2 font-mono">Główne Zainteresowania</span>
                <div className="flex flex-wrap gap-1.5">
                  {canViewPrivateData ? (
                    profile.interests.map(interest => (
                      <span key={interest} className="text-[11px] bg-indigo-500/10 border border-indigo-500/20 text-indigo-300 px-2.5 py-1 rounded-full font-bold">
                        {interest}
                      </span>
                    ))
                  ) : (
                    <span className="text-[11px] bg-indigo-500/10 border border-indigo-500/20 text-indigo-300 px-2.5 py-1 rounded-full font-bold">•••</span>
                  )}
                </div>
              </div>

              {canViewPrivateData && profile.goals && profile.goals.length > 0 && (
                <div>
                  <span className="block text-[10px] font-black uppercase tracking-widest text-slate-500 mb-2 font-mono font-bold">Misje i Cele rozwojowe</span>
                  <ul className="space-y-1.5">
                    {profile.goals.map((g, i) => (
                      <li key={i} className="text-xs text-slate-300 flex items-start gap-2">
                        <span className="text-emerald-400 font-bold leading-none shrink-0 mt-0.5">✓</span>
                        <span>{g}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            {!canViewPrivateData && (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-4 bg-slate-950/40 rounded-[24px] border border-slate-850/20 backdrop-blur-xs">
                <Lock className="w-5 h-5 text-indigo-400 mb-1" />
                <span className="text-[10px] font-black text-slate-300 font-mono uppercase tracking-wider">Zablokowane</span>
              </div>
            )}
          </div>

          {/* Gamified unlocked badges list (REDACTED, NOT JUST BLURRED, FOR NON-FRIENDS) */}
          <div className="relative">
            <div className={`p-5 rounded-[24px] bg-slate-950/40 border border-slate-850/40 transition-all duration-300 ${!canViewPrivateData ? "filter blur-md pointer-events-none select-none grayscale" : ""}`}>
              <span className="block text-[10px] font-black uppercase tracking-widest text-slate-500 mb-3.5 font-mono">
                Zdobyte Odznaczenia ({canViewPrivateData ? profile.badges.filter(b => b.unlockedAt).length : "?"})
              </span>

              <div className="grid grid-cols-5 gap-2">
                {profile.badges.map((badge) => {
                  const isUnlocked = canViewPrivateData && !!badge.unlockedAt;
                  return (
                    <button
                      key={badge.id}
                      onClick={() => canViewPrivateData && setSelectedBadge(badge)}
                      disabled={!canViewPrivateData}
                      className={`relative p-1.5 rounded-lg border flex flex-col items-center justify-center transition-all cursor-pointer ${
                        isUnlocked 
                          ? "bg-slate-900 border-slate-800 hover:border-indigo-400" 
                          : "bg-slate-900/10 border-slate-950/20 opacity-20 grayscale"
                      }`}
                    >
                      {canViewPrivateData ? (
                        <>
                          <div className={`w-8 h-8 rounded-full bg-gradient-to-b ${getTierColor(badge.tier)} flex items-center justify-center text-sm shadow-sm border`}>
                            {getTierIcon(badge.tier)}
                          </div>
                          <span className="text-[8px] font-bold text-slate-400 truncate w-full text-center mt-1">
                            {badge.title.split(" ")[0]}
                          </span>
                        </>
                      ) : (
                        // Security/perf audit round 14 (HIGH): this branch
                        // used to always render the REAL badge.title/tier
                        // into the DOM for every viewer, gating access only
                        // via a CSS blur+grayscale+opacity on the parent --
                        // a non-friend could inspect the element (or just
                        // read textContent) and see exactly which badges a
                        // stranger has unlocked without ever becoming their
                        // friend, the same anti-pattern the stats/interests
                        // sections above this one were already fixed for
                        // (see this component's own "REDACTED, NOT JUST
                        // BLURRED" comment above). A generic placeholder,
                        // not the real title/tier icon, closes it.
                        <>
                          <div className="w-8 h-8 rounded-full bg-slate-800 flex items-center justify-center text-sm shadow-sm border border-slate-700">
                            🔒
                          </div>
                          <span className="text-[8px] font-bold text-slate-600 truncate w-full text-center mt-1">•••</span>
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
            {(!isOwnProfile && !isFriend) && (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-4 bg-slate-950/40 rounded-[24px] border border-slate-850/20 backdrop-blur-xs">
                <Lock className="w-5 h-5 text-indigo-400 mb-1" />
                <span className="text-[10px] font-black text-slate-300 font-mono uppercase tracking-wider">Odznaki zablokowane</span>
              </div>
            )}
          </div>

        </div>

        {/* Footer info box */}
        <div className="p-5 border-t border-slate-800/60 bg-slate-950/30 text-center shrink-0">
          <button
            onClick={onClose}
            className="w-full py-3 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs tracking-wider uppercase cursor-pointer shadow transition-colors"
          >
            Zamknij profil
          </button>
        </div>

      </div>

      {/* Internal sub-badge details modal */}
      {selectedBadge && (
        <div className="fixed inset-0 z-55 flex items-center justify-center p-6 bg-black/90 backdrop-blur-xs select-none animate-fade-in">
          <div className="w-full max-w-sm rounded-[24px] bg-slate-900 border border-slate-800 p-6 flex flex-col items-center text-center shadow-2xl relative">
            <div className={`w-18 h-18 rounded-full bg-gradient-to-b ${getTierColor(selectedBadge.tier)} flex items-center justify-center text-3xl mb-4 border-2 shadow-md`}>
              {getTierIcon(selectedBadge.tier)}
            </div>
            
            <span className="text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-slate-950 border border-slate-850 text-slate-300 mb-2">
              Ranga {selectedBadge.tier}
            </span>

            <h4 className="text-base font-bold text-white mb-1">{selectedBadge.title}</h4>
            <div className="text-[10px] font-mono font-bold text-indigo-400 mb-3 bg-indigo-500/10 px-2.5 py-0.5 rounded-full border border-indigo-500/20">
              Wartość: +{selectedBadge.xpBonus || 100} XP
            </div>
            <p className="text-xs text-slate-400 leading-normal mb-5">{selectedBadge.description}</p>

            <div className="w-full bg-slate-950 rounded-xl p-3 border border-slate-850 text-[11px]">
              {selectedBadge.unlockedAt ? (
                <span className="text-emerald-400 font-bold">Odblokowano przez użytkownika!</span>
              ) : (
                <span className="text-slate-500">Zablokowana odznaka</span>
              )}
            </div>

            <button
              onClick={() => setSelectedBadge(null)}
              className="mt-5 w-full py-2.5 rounded-full bg-slate-800 hover:bg-slate-750 text-white text-xs font-bold uppercase cursor-pointer"
            >
              Cofnij
            </button>
          </div>
        </div>
      )}

    </Modal>
  );
}
