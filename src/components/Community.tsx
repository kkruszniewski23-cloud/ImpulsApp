import React, { useState, useMemo, useEffect, memo } from "react";
import { FeedPost, UserPreferences, UserStats } from "../types";
import { MessageSquare, Heart, Share2, X, Send, Award, MessageCircle, AlertCircle, Lock, Users, Search, UserPlus, UserX, Flag, Sparkles, UserCheck, RefreshCw, Crown } from "lucide-react";
import { CachedImage } from "./CachedImage";
import { feedback } from "../utils/feedbackUtils";
import Modal from "./Modal";
import { auth } from "../firebase";

export function formatRelativeTimePolish(dateInput: string | Date | undefined, fallback: string = "przed chwilą"): string {
  if (!dateInput) return fallback;
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  if (isNaN(date.getTime())) {
    return dateInput as string;
  }

  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  if (diffMs < 0) return "przed chwilą";

  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffSec < 45) {
    return "przed chwilą";
  } else if (diffMin === 1) {
    return "minutę temu";
  } else if (diffMin < 60) {
    const lastDigit = diffMin % 10;
    const lastTwoDigits = diffMin % 100;
    if (lastTwoDigits >= 11 && lastTwoDigits <= 19) {
      return `${diffMin} minut temu`;
    } else if (lastDigit >= 2 && lastDigit <= 4) {
      return `${diffMin} minuty temu`;
    } else {
      return `${diffMin} minut temu`;
    }
  } else if (diffHour === 1) {
    return "godzinę temu";
  } else if (diffHour < 24) {
    const lastDigit = diffHour % 10;
    const lastTwoDigits = diffHour % 100;
    if (lastTwoDigits >= 11 && lastTwoDigits <= 19) {
      return `${diffHour} godzin temu`;
    } else if (lastDigit >= 2 && lastDigit <= 4) {
      return `${diffHour} godziny temu`;
    } else {
      return `${diffHour} godzin temu`;
    }
  } else if (diffDay === 1) {
    const hoursStr = String(date.getHours()).padStart(2, '0');
    const minutesStr = String(date.getMinutes()).padStart(2, '0');
    return `wczoraj o ${hoursStr}:${minutesStr}`;
  } else if (diffDay < 7) {
    return `${diffDay} dni temu`;
  } else {
    const day = String(date.getDate()).padStart(2, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const year = date.getFullYear();
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${day}.${month}.${year} o ${hours}:${minutes}`;
  }
}

interface CommunityProps {
  posts: FeedPost[];
  user: UserPreferences;
  stats: UserStats;
  allRegisteredUsers?: { id?: string; name: string; nickname: string; level: number; category: string; friends?: string[]; avatarUrl?: string; premiumPlan?: string; isPremium?: boolean }[];
  onReactToPost?: (postId: string, reactionType: string, authorId: string) => void;
  onAddComment: (postId: string, commentText: string) => Promise<boolean>;
  onAddPost: (content: string, category: string, visibility: "private" | "friends" | "public") => void;
  onOpenNotifications: (text: string) => void;
  onViewUserProfile?: (name: string) => void;
  friends?: string[];
  sentRequests?: string[];
  receivedRequests?: string[];
  onAcceptFriendRequest?: (nickname: string) => void;
  onRejectFriendRequest?: (nickname: string) => void;
  onAddFriend?: (friendName: string) => void;
  onRemoveFriend?: (friendName: string) => void;
  // Returns whether the report actually succeeded (audit: independent
  // review, 6th audit round) -- the submit handler below needs this to
  // decide whether it's safe to hide the post and confirm success, instead
  // of assuming both unconditionally.
  onReportPost?: (postId: string, reason: string, explanation: string) => Promise<boolean>;
  // App Store release readiness review: real uids of authors this user has
  // blocked -- filters posts (and their comments) out of the feed. Doesn't
  // need to be optional the way onBlockUser does (App.tsx always passes a
  // real array, possibly empty), but defaults to [] anyway for safety with
  // any other caller.
  blockedUserIds?: string[];
  onBlockUser?: (userId: string, nickname: string) => void;
  initialSubTab?: "publications" | "friends" | "private";
  onChangeSubTab?: (tab: "publications" | "friends" | "private") => void;
  isRefreshing?: boolean;
  onRefresh?: (isManual?: boolean) => void;
  onLoadMore?: () => void;
  hasMore?: boolean;
  isLoadingMore?: boolean;
  onTogglePostVisibility?: (postId: string, nextVisibility: "private" | "friends" | "public") => void;
}

interface CommentSectionProps {
  post: FeedPost;
  activePostCommentsId: string | null;
  setActivePostCommentsId: (id: string | null) => void;
  newCommentTexts: { [postId: string]: string };
  setNewCommentTexts: React.Dispatch<React.SetStateAction<{ [postId: string]: string }>>;
  onAddComment: (postId: string, commentText: string) => Promise<boolean>;
  onOpenNotifications: (text: string) => void;
  onViewUserProfile?: (name: string) => void;
  allRegisteredUsers?: { id?: string; name: string; nickname: string; level: number; category: string; friends?: string[]; avatarUrl?: string; premiumPlan?: string; isPremium?: boolean }[];
  blockedUserIds?: string[];
}

const CommentSection = ({
  post,
  activePostCommentsId,
  setActivePostCommentsId,
  newCommentTexts,
  setNewCommentTexts,
  onAddComment,
  onOpenNotifications,
  onViewUserProfile,
  allRegisteredUsers = [],
  blockedUserIds = []
}: CommentSectionProps) => {
  const isCommentsExpanded = activePostCommentsId === post.id;
  const currentCommentValue = newCommentTexts[post.id] || "";
  // App Store release readiness review: comments carry their own authorId,
  // independent of the post's author -- a blocked user's own post could
  // still be visible (authored by someone else) while their comment on it
  // shouldn't be.
  const visibleComments = post.comments.filter(c => !c.authorId || !blockedUserIds.includes(c.authorId));
  // MEDIUM fix (security/perf audit round 15): this form had no guard
  // against a double submit -- the input is cleared synchronously right
  // after calling onAddComment (for instant feedback), but that only
  // schedules a re-render; a second submit event firing before React
  // actually re-renders (a fast double-tap, Enter-key repeat, or a busy UI
  // thread on a low-end device) still read the same, not-yet-cleared
  // currentCommentValue and could fire onAddComment twice with the same
  // text, posting two identical comments.
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (currentCommentValue.trim()) {
      feedback.light();
      feedback.playNotify();
      setIsSubmitting(true);
      setNewCommentTexts(prev => ({
        ...prev,
        [post.id]: ""
      }));
      try {
        const success = await onAddComment(post.id, currentCommentValue);
        if (success) {
          onOpenNotifications("Komentarz dodany!");
        }
      } finally {
        setIsSubmitting(false);
      }
    }
  };

  return (
    <div className="mt-4 pt-4 border-t border-slate-800/60">
      {!isCommentsExpanded ? (
        <button
          id={`toggle-comments-${post.id}`}
          onClick={() => setActivePostCommentsId(post.id)}
          className="text-xs text-indigo-400 font-semibold flex items-center gap-1 hover:underline cursor-pointer"
        >
          <MessageCircle className="w-3.5 h-3.5" />
          Pokaż komentarze ({visibleComments.length})
        </button>
      ) : (
        <div>
          <div className="flex justify-between items-center mb-3">
            <button
              id={`hide-comments-${post.id}`}
              onClick={() => setActivePostCommentsId(null)}
              className="text-xs text-slate-500 hover:text-white cursor-pointer"
            >
              Ukryj komentarze
            </button>
            <span className="text-[10px] text-slate-500 font-mono">Dyskusja ({visibleComments.length})</span>
          </div>

          <div className="space-y-3 mb-4">
            {visibleComments.map(c => {
              const matchedCommenter = allRegisteredUsers.find(u => 
                u.name.toLowerCase().trim() === c.authorName.toLowerCase().trim() || 
                u.nickname.toLowerCase().trim() === c.authorName.toLowerCase().trim()
              );
              const commenterAvatarUrl = matchedCommenter?.avatarUrl;
              return (
                <div key={c.id} className="bg-slate-950 p-3 rounded-xl border border-slate-900/60 text-xs flex gap-2.5">
                  <div className="w-6 h-6 rounded-full overflow-hidden bg-gradient-to-tr from-indigo-500/30 to-slate-800 text-indigo-300 font-bold border border-indigo-500/10 text-[10px] flex items-center justify-center shrink-0">
                    {commenterAvatarUrl ? (
                      <CachedImage 
                        src={commenterAvatarUrl} 
                        alt={c.authorName} 
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span>{c.authorName.charAt(0).toUpperCase()}</span>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex justify-between font-bold text-slate-200 mb-1 font-sans">
                      <button
                        type="button"
                        onClick={() => onViewUserProfile?.(c.authorName)}
                        className="cursor-pointer text-slate-300 hover:text-indigo-400 transition-colors bg-transparent border-0 p-0 font-bold font-sans text-left"
                      >
                        {c.authorName}
                      </button>
                      <span className="text-[9px] font-normal font-mono text-slate-500">{formatRelativeTimePolish(c.createdAt || c.timeString)}</span>
                    </div>
                    <p className="text-slate-400 leading-normal font-sans">{c.content}</p>
                  </div>
                </div>
              );
            })}
            {visibleComments.length === 0 && (
              <p className="text-[11px] text-center text-slate-500 italic py-2">Brak komentarzy. Bądź pierwszy!</p>
            )}
          </div>

          <form onSubmit={handleSubmitComment} className="flex gap-2">
            <input
              id={`input-comment-${post.id}`}
              type="text"
              placeholder="Napisz komentarz..."
              value={currentCommentValue}
              onChange={(e) => setNewCommentTexts(prev => ({
                ...prev,
                [post.id]: e.target.value
              }))}
              className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-indigo-500 text-white placeholder-slate-600"
            />
            <button
              id={`submit-comment-${post.id}`}
              type="submit"
              disabled={isSubmitting}
              className="bg-indigo-600 hover:bg-indigo-500 text-white px-3.5 py-2 rounded-lg flex items-center justify-center cursor-pointer transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>
      )}
    </div>
  );
};

function Community({
  posts,
  user,
  stats: _stats,
  allRegisteredUsers = [],
  onReactToPost, 
  onAddComment, 
  onAddPost, 
  onOpenNotifications, 
  onViewUserProfile,
  friends = [],
  sentRequests = [],
  receivedRequests = [],
  onAcceptFriendRequest,
  onRejectFriendRequest,
  onAddFriend,
  onRemoveFriend,
  onReportPost,
  blockedUserIds = [],
  onBlockUser,
  initialSubTab,
  onChangeSubTab,
  isRefreshing = false,
  onRefresh,
  onLoadMore,
  hasMore = false,
  isLoadingMore = false,
  onTogglePostVisibility
}: CommunityProps) {

  // Filter registered users in the application, excluding currently logged in user
  const SEARCHABLE_USERS = useMemo(() => {
    const currNick = (user?.nickname || "").trim().toLowerCase();
    const currName = (user?.name || "").trim().toLowerCase();

    // Exclude current user and blocked users from the searchable list
    return allRegisteredUsers.filter(u => {
      const uNick = (u.nickname || "").toLowerCase();
      const uName = (u.name || "").toLowerCase();
      if (u.id && blockedUserIds.includes(u.id)) return false;
      return uNick !== currNick && uName !== currName;
    });
  }, [allRegisteredUsers, user, blockedUserIds]);

  // Synchronous recommendation logic based on mutual connections counting (and other registered users)
  const friendSuggestions = useMemo(() => {
    // KROK 1: Pobranie listy znajomych aktualnie zalogowanego użytkownika (currentUserFriends)
    const currentUserFriends = friends.map(f => f.toLowerCase().trim());

    const list: { name: string; nickname: string; level: number; category: string; friends: string[]; mutualCount: number; mutualNames: string }[] = [];

    // KROK 2: Wykluczenie (SEARCHABLE_USERS już wyklucza samego zalogowanego użytkownika)
    SEARCHABLE_USERS.forEach(u => {
      const uNick = (u.nickname || "").toLowerCase().trim();
      const uName = (u.name || "").toLowerCase().trim();
      
      // Wykluczamy ludzi, którzy są już w gronie znajomych (currentUserFriends)
      if (currentUserFriends.includes(uNick) || currentUserFriends.includes(uName)) {
        return;
      }

      // Wykluczamy osoby, do których zostało już wysłane zaproszenie
      if (sentRequests.map(r => r.toLowerCase().trim()).includes(uNick)) {
        return;
      }

      // KROK 3: Pętla/Złączenie (Join) - pobieramy listę znajomych kandydata (candidateFriends)
      const candidateFriends: string[] = u.friends || [];
      const candidateFriendsLower = candidateFriends.map(f => f.toLowerCase().trim());

      // KROK 4: Intersekcja (Część wspólna) - porównujemy currentUserFriends z candidateFriends
      const mutual = candidateFriendsLower.filter(f => currentUserFriends.includes(f));
      
      // KROK 5: Warunek (Threshold) - sprawdzamy czy liczba wspólnych znajomych wynosi >= 3
      if (mutual.length < 3) {
        return; // odrzucamy kandydata
      }
      
      // Mapowanie nicków wspólnych znajomych na czytelne nazwy wyświetlane dla użytkownika
      const mutualNames = mutual
        .map(m => {
          const found = SEARCHABLE_USERS.find(s => (s.nickname || "").toLowerCase() === m || (s.name || "").toLowerCase() === m);
          return found ? found.name : `@${m}`;
        })
        .join(", ");

      list.push({
        name: u.name,
        nickname: u.nickname || "",
        level: u.level || 1,
        category: u.category || "Ogólne",
        friends: candidateFriends,
        mutualCount: mutual.length,
        mutualNames
      });
    });

    // KROK 6: Zwrócenie danych - gotowa lista przefiltrowanych obiektów, posortowana malejąco po mutualCount
    list.sort((a, b) => b.mutualCount - a.mutualCount || b.level - a.level);

    return list.slice(0, 6);
  }, [SEARCHABLE_USERS, friends, sentRequests]);

  // Fix the syntax error from automatic completion if needed
  const [activeSubTab, setActiveSubTab] = useState<"publications" | "friends" | "private">(initialSubTab || "publications");

  React.useEffect(() => {
    if (initialSubTab) {
      setActiveSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  // Automatically refresh publications on sub-tab switch and mount.
  useEffect(() => {
    if (onRefresh) {
      onRefresh(false);
    }
    // onRefresh (App.tsx's handleRefreshCommunity) isn't memoized there, so
    // adding it here would re-trigger a Firestore refetch on every parent
    // re-render instead of just on tab switches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSubTab]);

  const handleTabChange = (tabId: "publications" | "friends" | "private") => {
    setActiveSubTab(tabId);
    if (onChangeSubTab) {
      onChangeSubTab(tabId);
    }
  };

  const [showPostModal, setShowPostModal] = useState(false);
  const [newPostText, setNewPostText] = useState("");
  const [newPostCategory, setNewPostCategory] = useState("Ogólne");
  const [newPostVisibility, setNewPostVisibility] = useState<"private" | "friends" | "public">("friends");
  const [activePostCommentsId, setActivePostCommentsId] = useState<string | null>(null);
  const [newCommentTexts, setNewCommentTexts] = useState<{ [postId: string]: string }>({});
  const [brokenImages, setBrokenImages] = useState<{ [postId: string]: boolean }>({});

  // Pull-to-refresh gesture states
  const [startY, setStartY] = useState<number | null>(null);
  const [startX, setStartX] = useState<number | null>(null);
  const [pullProgress, setPullProgress] = useState<number>(0);
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!containerRef.current || isRefreshing) return;
    if (containerRef.current.scrollTop === 0) {
      setStartY(e.touches[0].clientY);
      setStartX(e.touches[0].clientX);
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (startY === null || startX === null || !containerRef.current || isRefreshing) return;
    const currentY = e.touches[0].clientY;
    const currentX = e.touches[0].clientX;
    const deltaY = currentY - startY;
    const deltaX = currentX - startX;

    if (deltaY > 0 && Math.abs(deltaY) > Math.abs(deltaX)) {
      const pull = Math.min(80, deltaY * 0.45);
      setPullProgress(pull);
      if (e.cancelable) {
        e.preventDefault();
      }
    } else if (deltaY < 0) {
      setPullProgress(0);
    }
  };

  const handleTouchEnd = () => {
    if (pullProgress >= 50 && onRefresh) {
      onRefresh(true);
    }
    setStartY(null);
    setStartX(null);
    setPullProgress(0);
  };

  // Friends search and list states
  const [friendSearchQuery, setFriendSearchQuery] = useState("");
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const [dbSearchResults, setDbSearchResults] = useState<any[]>([]);
  const [isDBSearchLoading, setIsDBSearchLoading] = useState(false);

  // Debounced prefix index-based query on Firestore users collection
  React.useEffect(() => {
    const q = friendSearchQuery.trim().toLowerCase();
    if (!q) {
      setDbSearchResults([]);
      return;
    }

    setIsDBSearchLoading(true);
    const delayDebounceFn = setTimeout(async () => {
      try {
        const { searchUsersByNicknameFromDB } = await import("../utils/friendsService");
        const results = await searchUsersByNicknameFromDB(q);
        setDbSearchResults(results);
      } catch (err) {
        console.error("Failed executing Firestore index search:", err);
      } finally {
        setIsDBSearchLoading(false);
      }
    }, 400);

    return () => clearTimeout(delayDebounceFn);
  }, [friendSearchQuery]);

  // Report post states
  const [reportedPostIds, setReportedPostIds] = useState<string[]>([]);
  const [showReportPostModal, setShowReportPostModal] = useState(false);
  const [isSubmittingReport, setIsSubmittingReport] = useState(false);
  const [targetReportPostId, setTargetReportPostId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState("Niezgodne z tematyką rozwoju");
  const [reportExplanation, setReportExplanation] = useState("");

  const categories =["Produktywność", "Fitness", "Uważność", "Biznes", "Finanse", "Przywództwo", "Relacje", "Ogólne"];

 // Filter posts based on activeSubTab and private ownership
  const filteredPosts = posts.filter(post => {
    // Hide reported posts immediately for clean moderation experience
    if (reportedPostIds.includes(post.id)) {
      return false;
    }

    // App Store release readiness review: hide content from anyone this
    // user has blocked, same as a reported post above. post.authorId is
    // always the real uid (unlike the name/nickname heuristics below,
    // which exist because older posts predate authorId being stamped).
    if (post.authorId && blockedUserIds.includes(post.authorId)) {
      return false;
    }

    const myName = (user?.name || "").trim().toLowerCase();
    const myNick = (user?.nickname || "").trim().toLowerCase();
    const postAuthorName = (post.authorName || "").trim().toLowerCase();
    const postAuthorNick = (post.authorNickname || "").trim().toLowerCase();

    const isMyPost = 
      (myName && postAuthorName === myName) || 
      (myNick && postAuthorNick === myNick) ||
      (myNick && postAuthorName === myNick) ||
      (myName && postAuthorNick === myName);

    // If post is private and not authored by the current user, never show it to them
    if (post.visibility === "private" && !isMyPost) {
      return false;
    }

    if (activeSubTab === "private") {
      return post.visibility === "private" && isMyPost;
    }
    
    if (activeSubTab === "publications") {
      // Weryfikacja czy post należy do znajomego (sprawdzamy zarówno Nick jak i Imię z uwzględnieniem pustych wartości)
      const isFriendPost = friends.some(f => {
        const cleanF = f.trim().toLowerCase();
        return (postAuthorName && postAuthorName === cleanF) || (postAuthorNick && postAuthorNick === cleanF);
      });

      // Jeśli post jest publiczny, pokaż go wszystkim
      if (post.visibility === "public") {
        return true;
      }

      // Jeśli post jest zablokowany tylko dla znajomych, pokaż go wyłącznie autorowi oraz znajomym
      if (post.visibility === "friends") {
        return isMyPost || isFriendPost;
      }

      return false;
    }

    return false;
  });
  const handleCreatePost = (e: React.FormEvent) => {
    e.preventDefault();
    if (newPostText.trim()) {
      feedback.medium();
      feedback.playSuccess();
      onAddPost(newPostText, newPostCategory, newPostVisibility);
      setNewPostText("");
      setNewPostVisibility("friends");
      setShowPostModal(false);
      onOpenNotifications("Twój wpis został pomyślnie zapisany!");
    }
  };

  return (
    <div 
      ref={containerRef}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      className="flex flex-col flex-1 overflow-y-auto bg-slate-950 text-white scrollbar-none pb-24 h-full relative font-sans"
    >
      {/* Pull-to-Refresh elegant banner */}
      {pullProgress > 0 && (
        <div 
          className="w-full flex justify-center items-center overflow-hidden bg-indigo-950/20 border-b border-indigo-900/10 transition-all duration-75 shrink-0"
          style={{ height: `${pullProgress}px` }}
        >
          <div className="flex items-center gap-2 text-xs text-indigo-400 font-bold font-sans">
            <RefreshCw className={`w-3.5 h-3.5 ${pullProgress >= 50 ? "rotate-180 scale-110 text-indigo-300" : "text-indigo-400/80"} transition-all duration-200`} />
            <span>{pullProgress >= 50 ? "Puść, aby odświeżyć" : "Przeciągnij w dół..."}</span>
          </div>
        </div>
      )}
      {isRefreshing && (
        <div className="w-full h-10 flex justify-center items-center bg-indigo-950/30 border-b border-indigo-900/15 shrink-0">
          <div className="flex items-center gap-2 text-xs text-indigo-400 font-bold font-sans">
            <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-400" />
            <span>Odświeżanie publikacji...</span>
          </div>
        </div>
      )}
      
      {/* Top Banner & Post action button */}
      <div className="p-6 bg-gradient-to-b from-slate-900 to-slate-950 flex justify-between items-center border-b border-slate-900/40">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Społeczność</h2>
          <p className="text-xs text-slate-400">Podziel się zaangażowaniem i buduj odpowiedzialność</p>
        </div>
      </div>

      {/* Sub Tabs */}
      <div className="px-6 py-3.5 bg-slate-950 border-b border-slate-900 flex justify-between items-center sticky top-0 z-10">
        <div id="community-sub-tabs" className="flex bg-slate-900 rounded-xl p-1 border border-slate-800/50 w-full justify-between gap-1">
          {[
            { id: "publications", name: "Publikacje" },
            { id: "friends", name: "Znajomi" },
            { id: "private", name: "Prywatne" }
          ].map(tab => (
            <button
              key={tab.id}
              id={`feed-filter-${tab.id}`}
              onClick={() => handleTabChange(tab.id as any)}
              className={`flex-1 text-xs font-bold py-2 rounded-lg text-center transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                activeSubTab === tab.id 
                  ? "bg-indigo-600 text-white shadow-md shadow-indigo-500/10" 
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <span>{tab.name}</span>
              {tab.id === "friends" && receivedRequests.length > 0 && (
                <span className="px-1.5 py-0.5 text-[9px] bg-rose-500 text-white rounded-full font-bold leading-none animate-pulse shrink-0">
                  {receivedRequests.length}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* If subtab is Znajomi (Friends), show search and manager */}
      {activeSubTab === "friends" && (
        <div className="px-6 py-4 space-y-4 animate-fadeIn">
          
          {/* 1. WYSZUKAJ ZNAJOMYCH (Zoptymalizowane zapytania indeksowane) */}
          {(isSearchFocused || friendSearchQuery.trim().length > 0) && (
            // audit H5: this is a modal scrim, not a control -- aria-hidden
            // keeps it out of the accessibility tree since it shouldn't be
            // keyboard-focusable itself (a real "Gotowe" button right below
            // already closes this overlay for keyboard/screen-reader users).
            //
            // Found via live QA (independent review, 2026-09-07): this
            // overlay's own visibility condition is
            // `isSearchFocused || friendSearchQuery.trim().length > 0` --
            // clicking it only cleared isSearchFocused, so with any search
            // text still typed (e.g. right after sending a friend request
            // from a search result, which doesn't clear the query either),
            // the condition stayed true from the query alone and the
            // full-screen scrim silently failed to dismiss. Tapping outside
            // the panel -- the obvious way a user would try to back out --
            // did nothing, with no visible feedback that anything even
            // happened; only the explicit "Gotowe" button worked. Now
            // clears both, matching what "Gotowe" already does below.
            <div
              className="fixed inset-0 bg-slate-950/80 backdrop-blur-xs z-40 transition-all duration-300 animate-fadeIn"
              onClick={() => { setIsSearchFocused(false); setFriendSearchQuery(""); }}
              aria-hidden="true"
            />
          )}

          <div 
            className={`transition-all duration-300 ${
              (isSearchFocused || friendSearchQuery.trim().length > 0)
                ? "fixed top-0 left-0 right-0 z-50 bg-slate-900/98 border-b border-slate-800 p-5 shadow-2xl pt-[calc(1.5rem+env(safe-area-inset-top))] max-h-[85vh] flex flex-col"
                : "p-5 rounded-[24px] bg-slate-900 border border-slate-800 shadow-md"
            }`}
          >
            <div className="flex justify-between items-start mb-2 shrink-0">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Search className="w-4 h-4 text-indigo-400" />
                Wyszukaj znajomych
              </h3>
              {(isSearchFocused || friendSearchQuery.trim().length > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    setIsSearchFocused(false);
                    setFriendSearchQuery("");
                  }}
                  className="text-xs text-indigo-400 hover:text-indigo-300 font-bold transition-colors"
                >
                  Gotowe
                </button>
              )}
            </div>
            
            {!(isSearchFocused || friendSearchQuery.trim().length > 0) && (
              <p className="text-xs text-slate-400 mb-4">
                Wpisz pseudonim użytkownika, aby go odnaleźć!
              </p>
            )}

            <div className="relative mb-2 shrink-0">
              <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-500" />
              <input
                type="text"
                placeholder="Szukaj pseudonimu..."
                value={friendSearchQuery}
                onFocus={() => setIsSearchFocused(true)}
                onChange={(e) => setFriendSearchQuery(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-4 py-2 text-xs focus:outline-none focus:border-indigo-500 text-white placeholder-slate-600"
              />
              {isDBSearchLoading ? (
                <div className="absolute right-3 top-2.5 flex items-center">
                  <div className="w-3.5 h-3.5 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin"></div>
                </div>
              ) : friendSearchQuery ? (
                <button
                  type="button"
                  onClick={() => setFriendSearchQuery("")}
                  className="absolute right-3 top-2.5 text-slate-400 hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : null}
            </div>

            {/* List search results -> Shows from very first typed letters */}
            {friendSearchQuery.trim().length > 0 && (
              <div className={`space-y-3 bg-slate-950 p-4 rounded-xl border border-slate-800/65 mt-2 animate-fadeIn overflow-y-auto scrollbar-none ${
                (isSearchFocused || friendSearchQuery.trim().length > 0)
                  ? "flex-1 max-h-[40vh] md:max-h-[50vh] pt-3"
                  : "max-h-60"
              }`}>
                <div className="flex justify-between items-center mb-1 border-b border-slate-900 pb-1.5">
                  <p className="text-[10px] uppercase font-bold text-slate-500 tracking-wider font-mono">
                    Wyniki z bazy danych
                  </p>
                  <span className="text-[9px] text-slate-500 font-mono">
                    {dbSearchResults.length > 0 
                      ? `Znaleziono: ${dbSearchResults.length}` 
                      : isDBSearchLoading ? "Wyszukiwanie..." : "Brak wyników"}
                  </span>
                </div>
                
                {/* Render results directly from indexed Firestore query */}
                {dbSearchResults.length > 0 ? (
                  dbSearchResults.map((u, index) => {
                    const uNickLower = (u.nickname || "").toLowerCase().trim();
                    const isFriend = friends.map(f => f.toLowerCase().trim()).includes(uNickLower) || 
                                     friends.map(f => f.toLowerCase().trim()).includes((u.name || "").toLowerCase().trim());
                    const hasSent = sentRequests.map(r => r.toLowerCase().trim()).includes(uNickLower);
                    const hasReceived = receivedRequests.map(r => r.toLowerCase().trim()).includes(uNickLower);

                    return (
                      <div key={u.id ? `${u.id}-${index}` : `${u.nickname || 'user'}-${index}`} className="flex items-center justify-between py-2 border-b border-slate-900 last:border-0">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-full overflow-hidden bg-indigo-950 text-indigo-300 font-bold border border-indigo-500/10 text-xs flex items-center justify-center shrink-0">
                            {u.avatarUrl ? (
                              <CachedImage 
                                src={u.avatarUrl} 
                                alt={u.name} 
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <span>{u.name.charAt(0).toUpperCase()}</span>
                            )}
                          </div>
                          <div>
                            <button type="button" onClick={() => onViewUserProfile?.(u.nickname || u.name)} className="text-xs font-bold text-slate-200 cursor-pointer hover:text-indigo-400 flex items-center gap-1 flex-wrap bg-transparent border-0 p-0 text-left">
                              {u.name}
                              {u.isPremium && (
                                <span className="shrink-0" title="Użytkownik Premium (VIP)">
                                  <Crown className="w-3 h-3 text-amber-400 fill-amber-400" />
                                </span>
                              )}
                              <span className="text-slate-400 font-normal">@{u.nickname}</span>
                            </button>
                            <span className="text-[9px] bg-slate-900 border border-slate-800 text-slate-400 px-1.5 py-0.5 rounded font-mono">
                              Poziom {u.level} • {u.category}
                            </span>
                          </div>
                        </div>
                        
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onViewUserProfile?.(u.nickname || u.id)}
                            className="px-2 py-1 bg-slate-900 hover:bg-slate-800 border border-slate-800 rounded-lg text-[9px] font-bold cursor-pointer transition-all"
                          >
                            Profil
                          </button>

                          {isFriend ? (
                            <span className="px-2.1 py-1 bg-emerald-950/40 text-emerald-400 border border-emerald-500/20 rounded-lg text-[9px] font-bold font-mono">
                              ✓ Znajomy
                            </span>
                          ) : hasSent ? (
                            <span className="px-2.1 py-1 bg-slate-900 text-slate-500 border border-slate-800 rounded-lg text-[9px] font-bold font-mono">
                              Oczekujące
                            </span>
                          ) : hasReceived ? (
                            <button
                              type="button"
                              onClick={() => onAcceptFriendRequest?.(u.nickname || "")}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[9px] font-bold cursor-pointer transition-all"
                            >
                              Zaakceptuj
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onAddFriend?.(u.nickname || "")}
                              className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[9px] font-bold cursor-pointer transition-all flex items-center gap-1"
                            >
                              <UserPlus className="w-2.5 h-2.5" /> Zaproś
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                ) : !isDBSearchLoading ? (
                  /* Fallback to local snapshot users if database does not return results */
                  <div>
                    <p className="text-[10px] text-slate-500 italic mb-2">Brak wyników w bazie. Sprawdź lokalną bazę demonstracyjną:</p>
                    {SEARCHABLE_USERS.filter(u => 
                      (u.nickname || "").toLowerCase().includes(friendSearchQuery.toLowerCase()) ||
                      (u.name || "").toLowerCase().includes(friendSearchQuery.toLowerCase())
                    ).slice(0, 5).map((u, index) => {
                      const uNickLower = (u.nickname || "").toLowerCase().trim();
                      const isFriend = friends.map(f => f.toLowerCase().trim()).includes(uNickLower) || 
                                       friends.map(f => f.toLowerCase().trim()).includes((u.name || "").toLowerCase().trim());
                      const hasSent = sentRequests.map(r => r.toLowerCase().trim()).includes(uNickLower);
                      const hasReceived = receivedRequests.map(r => r.toLowerCase().trim()).includes(uNickLower);

                      const matchedRegUser = allRegisteredUsers.find(ru => ru.name.toLowerCase() === u.name.toLowerCase() || ru.nickname.toLowerCase() === u.nickname.toLowerCase());
                      const avatarUrlToUse = matchedRegUser?.avatarUrl || (u as any).avatarUrl;

                      return (
                        <div key={`${u.nickname || 'user'}-${index}`} className="flex items-center justify-between py-2 border-b border-slate-900 last:border-0">
                          <div className="flex items-center gap-2.5">
                            <div className="w-8 h-8 rounded-full overflow-hidden bg-slate-800 text-indigo-300 font-bold border border-slate-700 text-xs flex items-center justify-center shrink-0">
                              {avatarUrlToUse ? (
                                <CachedImage 
                                  src={avatarUrlToUse} 
                                  alt={u.name} 
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <span>{u.name.charAt(0).toUpperCase()}</span>
                              )}
                            </div>
                            <div>
                              <button type="button" onClick={() => onViewUserProfile?.(u.nickname || u.name)} className="text-xs font-bold text-slate-200 cursor-pointer hover:text-indigo-400 bg-transparent border-0 p-0 text-left">
                                {u.name} <span className="text-slate-400 font-normal">@{u.nickname}</span>
                              </button>
                              <span className="text-[9px] bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 px-1.5 py-0.5 rounded-md font-mono font-bold">Poziom {u.level} • {u.category}</span>
                            </div>
                          </div>
                          
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => onViewUserProfile?.(u.nickname || u.name)}
                              className="px-2 py-1 bg-slate-900 hover:bg-slate-800 border border-slate-800 rounded-lg text-[9px] font-bold cursor-pointer transition-all"
                            >
                              Profil
                            </button>

                            {isFriend ? (
                              <span className="px-2.1 py-1 bg-emerald-950/40 text-emerald-400 border border-emerald-500/20 rounded-lg text-[9px] font-bold font-mono">
                                ✓ Znajomy
                              </span>
                            ) : hasSent ? (
                              <span className="px-2.1 py-1 bg-slate-900 text-slate-500 border border-slate-800 rounded-lg text-[9px] font-bold font-mono">
                                Oczekujące
                              </span>
                            ) : hasReceived ? (
                              <button
                                type="button"
                                onClick={() => onAcceptFriendRequest?.(u.nickname || "")}
                                className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[9px] font-bold cursor-pointer transition-all"
                              >
                                Zaakceptuj
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onAddFriend?.(u.nickname || "")}
                                className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[9px] font-bold cursor-pointer transition-all flex items-center gap-1"
                              >
                                <UserPlus className="w-2.5 h-2.5" /> Zaproś
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                {/* Removed fallback option for un-registered users search to adhere to registered-only constraints */}
              </div>
            )}
          </div>

          {/* 2. ZAPROSZENIA DO ZNAJOMYCH */}
          {receivedRequests.length > 0 && (
            <div className="p-5 rounded-[24px] bg-gradient-to-br from-indigo-950/40 to-slate-900 border border-indigo-500/20 shadow-lg relative overflow-hidden animate-fadeIn">
              <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-500/5 rounded-full blur-2xl pointer-events-none" />
              <h3 className="text-sm font-bold text-white mb-2 flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-indigo-400 animate-pulse" />
                Zaproszenia do znajomych ({receivedRequests.length})
              </h3>
              <p className="text-xs text-slate-400 mb-4">
                Otrzymałeś zaproszenia do grona znajomych od poniższych osób. Możesz je zaakceptować lub odrzucić.
              </p>
              
              <div className="space-y-3">
                {receivedRequests.map((reqNickname, index) => {
                  const reqNicknameLower = reqNickname.toLowerCase().trim();
                  const reqNicknameNoSpaces = reqNicknameLower.replace(/\s+/g, "");
                  const reqUser = SEARCHABLE_USERS.find(s => {
                    const sNick = (s.nickname || "").toLowerCase().trim();
                    const sName = (s.name || "").toLowerCase().trim();
                    return sNick === reqNicknameLower || 
                           sNick.replace(/\s+/g, "") === reqNicknameNoSpaces ||
                           sName === reqNicknameLower || 
                           sName.replace(/\s+/g, "") === reqNicknameNoSpaces;
                  }) || {
                    name: reqNickname,
                    nickname: reqNickname,
                    level: 1,
                    category: "Nawyki",
                    avatarUrl: ""
                  };
                  const matchedReqUser = allRegisteredUsers.find(ru => ru.name.toLowerCase() === reqUser.name.toLowerCase() || ru.nickname.toLowerCase() === reqUser.nickname.toLowerCase());
                  const reqAvatarUrl = matchedReqUser?.avatarUrl || reqUser.avatarUrl;
                  return (
                    <div key={`${reqNickname}-${index}`} className="flex items-center justify-between p-3.5 bg-slate-950 border border-slate-800 rounded-xl hover:border-indigo-500/20 transition-all">
                      <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-full overflow-hidden bg-indigo-900/30 text-indigo-300 font-bold border border-indigo-500/20 flex items-center justify-center text-xs">
                          {reqAvatarUrl ? (
                            <CachedImage 
                              src={reqAvatarUrl} 
                              alt={reqUser.name} 
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span>{reqUser.name.charAt(0).toUpperCase()}</span>
                          )}
                        </div>
                        <div>
                          <button type="button" onClick={() => onViewUserProfile?.(reqUser.nickname || reqUser.name)} className="text-xs font-bold text-white cursor-pointer hover:text-indigo-400 bg-transparent border-0 p-0 text-left">
                            {reqUser.name} <span className="text-slate-500 font-normal">@{reqUser.nickname}</span>
                          </button>
                          <p className="text-[10px] text-slate-400">Poziom {reqUser.level} • {reqUser.category}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onAcceptFriendRequest?.(reqUser.nickname || "")}
                          className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[10px] font-bold cursor-pointer transition-all flex items-center gap-1"
                        >
                          Zaakceptuj
                        </button>
                        <button
                          type="button"
                          onClick={() => onRejectFriendRequest?.(reqUser.nickname || "")}
                          className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-750 text-slate-300 rounded-lg text-[10px] font-bold cursor-pointer transition-all"
                        >
                          Odrzuć
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 3. PROPOZYCJE ZNAJOMOŚCI (Co najmniej 3 wspólnych znajomych) */}
          <div className="p-5 rounded-[24px] bg-slate-900 border border-slate-800 shadow-md">
            <h3 className="text-sm font-bold text-white mb-2 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-400" />
              Propozycje znajomości
            </h3>
            <p className="text-xs text-slate-400 mb-4">
              Osoby, z którymi masz co najmniej 3 wspólnych znajomych.
            </p>

            {friendSuggestions.length === 0 ? (
              <div className="text-center py-6 bg-slate-950/20 rounded-xl border border-slate-850/50">
                <Users className="w-6 h-6 text-slate-700 mx-auto mb-2" />
                <p className="text-xs text-slate-500 italic">Brak nowych propozycji na podstawie wspólnych znajomych. Dodaj więcej osób!</p>
              </div>
            ) : (
              <div className="space-y-3">
                {friendSuggestions.map((recUser, index) => {
                  const matchedRecUser = allRegisteredUsers.find(ru => ru.name.toLowerCase() === recUser.name.toLowerCase() || ru.nickname.toLowerCase() === recUser.nickname.toLowerCase());
                  const recAvatarUrl = matchedRecUser?.avatarUrl || (recUser as any).avatarUrl;
                  return (
                    <div key={`${recUser.nickname}-${index}`} className="flex items-center justify-between p-3.5 bg-slate-950 rounded-xl border border-slate-850/60 hover:border-slate-800 transition-all">
                      <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-full overflow-hidden bg-slate-900 text-indigo-300 font-bold border border-slate-800 flex items-center justify-center text-xs">
                          {recAvatarUrl ? (
                            <CachedImage 
                              src={recAvatarUrl} 
                              alt={recUser.name} 
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span>{recUser.name.charAt(0).toUpperCase()}</span>
                          )}
                        </div>
                      <div>
                        <button type="button" onClick={() => onViewUserProfile?.(recUser.nickname)} className="text-xs font-bold text-white cursor-pointer hover:text-indigo-400 flex items-center gap-1 flex-wrap bg-transparent border-0 p-0 text-left">
                          {recUser.name}
                          {(matchedRecUser?.isPremium || (recUser as any).isPremium) && (
                            <span className="shrink-0" title="Użytkownik Premium (VIP)">
                              <Crown className="w-3 h-3 text-amber-400 fill-amber-400" />
                            </span>
                          )}
                          <span className="text-indigo-400">@{recUser.nickname}</span>
                        </button>
                        <p className="text-[10px] text-slate-400">Poziom {recUser.level} • {recUser.category}</p>
                        <p className="text-[9px] text-indigo-300 font-mono mt-0.5">👥 Wspólni znajomi: {recUser.mutualNames}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onAddFriend?.(recUser.nickname)}
                      className="px-3 py-1.5 bg-indigo-600/20 hover:bg-indigo-600 text-indigo-300 hover:text-white border border-indigo-500/20 hover:border-indigo-500 rounded-lg text-[10px] font-bold cursor-pointer transition-all flex items-center gap-1 shrink-0"
                    >
                      <UserPlus className="w-3 h-3" /> Zaproś
                    </button>
                  </div>
                )})}
              </div>
            )}
          </div>

          {/* 4. LISTA TWOICH ZNAJOMYCH */}
          <div className="p-5 rounded-[24px] bg-slate-900 border border-slate-800 shadow-md">
            <h3 className="text-sm font-bold text-white mb-2 flex items-center gap-2">
              <Users className="w-4 h-4 text-emerald-400" />
              Twoi znajomi ({friends.length})
            </h3>
            <p className="text-xs text-slate-400 mb-4">
              Widzisz tylko wpisy z widocznością "Dla znajomych" od osób z tej listy. Kliknij na profil, aby go przejrzeć.
            </p>

            {friends.length === 0 ? (
              <div className="text-center py-6 bg-slate-950/40 rounded-xl border border-slate-850/50">
                <AlertCircle className="w-6 h-6 text-slate-600 mx-auto mb-2" />
                <p className="text-xs text-slate-500 italic">Brak znajomych na liście. Użyj wyszukiwarki powyżej, by dodać pierwszych znajomych!</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {friends.map((friendName, index) => {
                  const cleanFriend = friendName.trim();
                  const cleanFriendLower = cleanFriend.toLowerCase();
                  const cleanFriendNoSpaces = cleanFriendLower.replace(/\s+/g, "");
                  const dbProfile = allRegisteredUsers.find(e => {
                    const eName = (e.name || "").toLowerCase().trim();
                    const eNick = (e.nickname || "").toLowerCase().trim();
                    return eName === cleanFriendLower || 
                           eNick === cleanFriendLower ||
                           eName.replace(/\s+/g, "") === cleanFriendNoSpaces ||
                           eNick.replace(/\s+/g, "") === cleanFriendNoSpaces;
                  }) || SEARCHABLE_USERS.find(e => {
                    const eName = (e.name || "").toLowerCase().trim();
                    const eNick = (e.nickname || "").toLowerCase().trim();
                    return eName === cleanFriendLower || 
                           eNick === cleanFriendLower ||
                           eName.replace(/\s+/g, "") === cleanFriendNoSpaces ||
                           eNick.replace(/\s+/g, "") === cleanFriendNoSpaces;
                  }) || { 
                    level: Math.max(1, Math.min(20, (cleanFriend.length % 12) + 2)), 
                    category: "Nawyki", 
                    name: cleanFriend, 
                    nickname: cleanFriend,
                    avatarUrl: ""
                  };
                  return (
                    <div key={`${friendName}-${index}`} className="flex items-center justify-between p-3 bg-slate-950 rounded-xl border border-slate-850/70 hover:border-slate-800 transition-all">
                      <button
                        type="button"
                        onClick={() => onViewUserProfile?.(dbProfile.nickname || dbProfile.name)}
                        className="flex items-center gap-2.5 min-w-0 cursor-pointer group/friend bg-transparent border-0 p-0 text-left"
                      >
                        <div className="w-8 h-8 rounded-full overflow-hidden bg-gradient-to-tr from-indigo-500/30 to-slate-850 text-indigo-300 font-bold border border-indigo-500/10 text-xs flex items-center justify-center shrink-0">
                          {dbProfile.avatarUrl ? (
                            <CachedImage 
                              src={dbProfile.avatarUrl} 
                              alt={dbProfile.name} 
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span>{dbProfile.name.charAt(0).toUpperCase()}</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-white truncate group-hover/friend:text-indigo-400 transition-colors flex items-center gap-1">
                            {dbProfile.name}
                            {dbProfile.isPremium && (
                              <span className="shrink-0" title="Użytkownik Premium (VIP)">
                                <Crown className="w-3 h-3 text-amber-400 fill-amber-400" />
                              </span>
                            )}
                          </p>
                          <span className="text-[9px] font-mono font-bold text-slate-500">Poziom {dbProfile.level}</span>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveFriend?.(dbProfile.nickname || dbProfile.name)}
                        title="Usuń ze znajomych"
                        className="px-2.5 py-1 text-red-400 hover:text-red-300 bg-red-950/20 hover:bg-red-950/30 border border-red-500/20 rounded-lg text-[9px] font-bold cursor-pointer transition-all"
                      >
                        Usuń
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Posts list header section */}
      {activeSubTab !== "friends" && (
        <div className="px-6 py-4 space-y-4">
          <div className="flex justify-between items-center">
            <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400/90 font-mono">
              {activeSubTab === "private" ? "Twoje prywatne wpisy" : "Wpisy Twoje i Twoich znajomych"}
            </span>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-mono text-slate-400">{filteredPosts.length} wpisów</span>
              {onRefresh && (
                <button
                  type="button"
                  onClick={() => onRefresh(true)}
                  disabled={isRefreshing}
                  className={`p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-white hover:bg-slate-850 active:scale-95 transition-all cursor-pointer flex items-center justify-center ${isRefreshing ? "opacity-50 pointer-events-none" : ""}`}
                  title="Odśwież publikacje"
                >
                  <RefreshCw className={`w-3 h-3 ${isRefreshing ? "animate-spin text-indigo-400" : ""}`} />
                </button>
              )}
            </div>
          </div>
          
          {filteredPosts.map((post) => (
          <div
            key={post.id}
            id={`post-card-${post.id}`}
            className="p-5 rounded-[24px] bg-slate-900 border border-slate-800/80 shadow-md flex flex-col justify-between"
          >
            {/* Post Author info */}
            <div className="flex flex-wrap gap-2.5 justify-between items-start mb-3">
              <button
                type="button"
                onClick={() => onViewUserProfile?.(post.authorName)}
                className="flex items-center gap-3 min-w-0 cursor-pointer group/author bg-transparent border-0 p-0 text-left"
              >
                <div className="w-10 h-10 rounded-full overflow-hidden bg-gradient-to-tr from-indigo-500/30 to-slate-800 text-indigo-300 font-bold border border-indigo-500/10 text-sm flex items-center justify-center shrink-0 transition-transform group-hover/author:scale-105">
                  {(() => {
                    const authorUser = allRegisteredUsers.find(u => 
                      (u.id && post.authorId && u.id === post.authorId) || 
                      u.name.toLowerCase().trim() === post.authorName.toLowerCase().trim() || 
                      (post.authorNickname && u.nickname.toLowerCase().trim() === post.authorNickname.toLowerCase().trim())
                    );
                    const authorAvatarUrl = authorUser?.avatarUrl || (post as any).authorAvatar;
                    return authorAvatarUrl ? (
                      <CachedImage 
                        src={authorAvatarUrl} 
                        alt={post.authorName} 
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span>{post.authorName.charAt(0).toUpperCase()}</span>
                    );
                  })()}
                </div>
                <div className="min-w-0">
                  <div className="flex items-baseline gap-1.5 font-bold text-sm text-white flex-wrap">
                    <span className="truncate group-hover/author:text-indigo-400 transition-colors">{post.authorName}</span>
                    <span className="text-[10px] bg-indigo-500/10 border border-indigo-500/25 px-1.5 py-0.5 rounded-md font-mono font-bold flex items-center gap-0.5 whitespace-nowrap shrink-0">
                      <Award className="w-2.5 h-2.5" /> Poziom {post.authorLevel}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500 font-mono mt-0.5">{formatRelativeTimePolish(post.createdAt || post.timeString)}</div>
                </div>
              </button>

              <div className="flex flex-wrap gap-1.5 items-center justify-end">
                {post.visibility && (
                  ((post.authorName === user.name || (user.nickname && post.authorNickname === user.nickname)) && onTogglePostVisibility) ? (
                    <button
                      id={`toggle-vis-${post.id}`}
                      type="button"
                      onClick={() => {
                        const nextVisibility = post.visibility === "private" ? "friends" : "private";
                        onTogglePostVisibility(post.id, nextVisibility);
                      }}
                      className="px-2 py-1 bg-indigo-950/40 border border-indigo-500/30 text-[9px] font-mono tracking-wide text-indigo-300 rounded-md flex items-center gap-1 hover:bg-indigo-900/50 hover:border-indigo-400 transition-all cursor-pointer"
                      title="Zmień widoczność (Prywatny <-> Znajomi)"
                    >
                      {post.visibility === "private" ? (
                        <Lock className="w-2.5 h-2.5 text-indigo-400 animate-pulse" />
                      ) : (
                        <Users className="w-2.5 h-2.5 text-emerald-400" />
                      )}
                      <span>{post.visibility === "private" ? "Prywatny 🔒" : "Znajomi 👥"}</span>
                    </button>
                  ) : (
                    <span className="px-2 py-1 bg-slate-950 border border-slate-800 text-[9px] font-mono tracking-wide text-slate-400 rounded-md flex items-center gap-1">
                      {post.visibility === "private" ? (
                        <Lock className="w-2.5 h-2.5 text-indigo-400/70" />
                      ) : (
                        <Users className="w-2.5 h-2.5 text-indigo-400/70" />
                      )}
                      <span className="capitalize">{post.visibility === "private" ? "Prywatny" : "Znajomi"}</span>
                    </span>
                  )
                )}
                  {post.category && (
                    <span className="px-2.5 py-1 bg-white/10 rounded-full text-[10px] font-bold uppercase tracking-wider text-indigo-300 whitespace-nowrap">
                      {post.category}
                    </span>
                  )}
                </div>
              </div>
  
              {/* Post Content */}
              <p className="text-sm font-medium text-slate-200 leading-relaxed mb-4 whitespace-pre-wrap">
                {post.content}
              </p>
  
              {/* Media Attachment View */}
              {post.mediaUrl && (
                <div className="mb-4 rounded-xl overflow-hidden border border-slate-800/65 bg-slate-950 max-h-80 flex items-center justify-center">
                  {post.mediaType === "video" ? (
                    // audit H5: these are arbitrary user-uploaded proof videos
                    // with no transcript source -- there's no real caption
                    // track to add without a transcription pipeline, which is
                    // a separate feature, not a one-line accessibility fix.
                    // eslint-disable-next-line jsx-a11y/media-has-caption
                    <video src={post.mediaUrl} controls className="max-h-80 w-full object-contain" />
                  ) : brokenImages[post.id] ? (
                    <div className="p-6 text-center text-xs text-slate-400 font-medium font-sans flex flex-col items-center gap-2">
                      <span className="text-sm">📸 Załączony dowód nie jest dostępny</span>
                      <span className="text-[10px] text-slate-500 font-normal">(Tymczasowy plik na serwerze wygasł po restarcie systemu)</span>
                    </div>
                  ) : (
                    <img
                      src={post.mediaUrl}
                      alt="Dowód wykonania zadania"
                      className="max-h-80 w-full object-contain"
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      onError={() => {
                        setBrokenImages(prev => ({ ...prev, [post.id]: true }));
                      }}
                    />
                  )}
                </div>
              )}
  
              {/* Customizeable 4-Reactions Bar */}
              <div className="mt-2.5 mb-3.5 pt-3 border-t border-slate-800/40 flex flex-wrap gap-2 items-center justify-start relative">
                {(() => {
                  const REACTION_TYPES = [
                    { type: "like", label: "Polub", icon: "❤️", xpLabel: "+1" },
                    { type: "great", label: "Świetnie!", icon: "🔥", xpLabel: "+2" },
                    { type: "how", label: "Ale jak?", icon: "🤔", xpLabel: "+3" },
                    { type: "exaggeration", label: "Przesada", icon: "🤯", xpLabel: "+5" }
                  ];
                  
                  // audit (independent review, 2026-09-07): reactions are
                  // keyed on uid, not nickname (see
                  // functions/src/awardReactionXp.ts) -- matching against
                  // the signed-in uid here instead of a mutable nickname
                  // string closes an XP-farming hole where changing your
                  // own nickname let you re-react for repeat XP.
                  const currentUid = auth.currentUser?.uid;

                  return (
                    <div className="flex gap-2.5 items-center flex-wrap w-full">
                      {REACTION_TYPES.map(rx => {
                        const list = post.reactions?.[rx.type] || [];
                        const count = list.length;
                        const hasThis = !!currentUid && list.includes(currentUid);
                        
                        return (
                          <button
                            key={rx.type}
                            id={`react-badge-${post.id}-${rx.type}`}
                            onClick={() => {
                              feedback.light();
                              feedback.playTap();
                              onReactToPost?.(post.id, rx.type, post.authorId || "");
                            }}
                            className={`px-3 py-1.5 rounded-full text-xs font-bold flex items-center gap-2 border transition-all cursor-pointer ${
                              hasThis
                                ? "bg-indigo-600/20 border-indigo-500/50 text-indigo-300 shadow shadow-indigo-600/10 animate-pulse-subtle"
                                : "bg-slate-950 border-slate-900 text-slate-400 hover:text-slate-200 hover:border-slate-800"
                            }`}
                            title={`${rx.label} (+${rx.xpLabel} XP dla autora)${count > 0 ? ` — ${count}` : ""}`}
                          >
                            <span className="text-sm select-none">{rx.icon}</span>
                            <span className="text-[11px] font-sans font-medium flex items-center gap-1">
                              {rx.label}
                              <span className="text-[9px] text-indigo-400/80 font-bold font-mono">({rx.xpLabel} XP)</span>
                            </span>
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-md bg-slate-900 border border-slate-850 text-slate-400">{count}</span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
  
              {/* Micro-Interaction Bar */}
              <div className="flex justify-between items-center border-t border-slate-800/30 pt-3 text-xs mb-3">
                <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">
                  Suma interakcji: {post.likes}
                </span>
  
                <button
                  id={`comment-trigger-${post.id}`}
                  onClick={() => setActivePostCommentsId(activePostCommentsId === post.id ? null : post.id)}
                  className="flex items-center gap-1.5 font-bold text-slate-400 hover:text-white cursor-pointer"
                >
                  <MessageSquare className="w-4 h-4" />
                  {/* App Store release readiness review (independent audit
                      round 7): was the raw, unfiltered post.commentsCount --
                      CommentSection's own toggle/header just below shows
                      visibleComments.length (blocked-author comments
                      filtered out), so the two counters on the same card
                      visibly disagreed whenever a blocked user had
                      commented. Subtracting blocked authors' comments here
                      too keeps both numbers in sync without threading
                      CommentSection's filtered list back up to this
                      component. */}
                  <span>Komentarze ({post.commentsCount - post.comments.filter(c => c.authorId && blockedUserIds.includes(c.authorId)).length})</span>
                </button>
  
                <button
                  id={`share-post-btn-${post.id}`}
                  onClick={async () => {
                    // audit (independent review, 2026-09-07): this used to
                    // claim success (twice -- an alert() AND a
                    // notification) without ever calling
                    // navigator.clipboard or copying anything at all. The
                    // app has no dedicated per-post permalink route yet, so
                    // this copies a link back to the feed itself (real,
                    // working clipboard write) rather than a URL that would
                    // open this specific post -- a true deep link is a
                    // separate feature, not a one-line fix.
                    const shareUrl = `${window.location.origin}${window.location.pathname}`;
                    try {
                      if (!navigator.clipboard?.writeText) {
                        throw new Error("Clipboard API unavailable");
                      }
                      await navigator.clipboard.writeText(shareUrl);
                      onOpenNotifications("Skopiowano odnośnik do aplikacji Impuls do schowka.");
                    } catch (err) {
                      console.error("Failed to copy post link to clipboard:", err);
                      onOpenNotifications("❌ Nie udało się skopiować linku. Spróbuj ponownie.");
                    }
                  }}
                  className="flex items-center gap-1.5 font-bold text-slate-400 hover:text-white cursor-pointer"
                >
                  <Share2 className="w-4 h-4" />
                  <span className="sr-only">Udostępnij</span>
                </button>
  
                {!(post.authorName === user.name || (user.nickname && post.authorNickname === user.nickname)) && (
                  <>
                    <button
                      id={`report-post-btn-${post.id}`}
                      onClick={() => {
                        if (onReportPost) {
                          setTargetReportPostId(post.id);
                          setReportReason("Spam");
                          setReportExplanation("");
                          setShowReportPostModal(true);
                        } else {
                          onOpenNotifications("Zgłaszanie postów jest obecnie niedostępne.");
                        }
                      }}
                      className="flex items-center gap-1.5 font-bold text-slate-400 hover:text-red-400 cursor-pointer px-2.5 py-1.5 rounded-xl hover:bg-red-500/10 active:scale-95 transition-all"
                      title="Zgłoś niepoprawną treść"
                    >
                      <Flag className="w-3.5 h-3.5" />
                      <span className="text-[11px] font-sans font-bold">Zgłoś</span>
                    </button>
                    {/* App Store release readiness review: a block entry
                        point right on the post, not just on the profile --
                        this is the actual point of contact with an
                        unwanted author. */}
                    {onBlockUser && post.authorId && (
                      <button
                        id={`block-author-btn-${post.id}`}
                        onClick={() => onBlockUser(post.authorId!, post.authorNickname || post.authorName)}
                        className="flex items-center gap-1.5 font-bold text-slate-400 hover:text-red-400 cursor-pointer px-2.5 py-1.5 rounded-xl hover:bg-red-500/10 active:scale-95 transition-all"
                        title="Zablokuj autora"
                      >
                        <UserX className="w-3.5 h-3.5" />
                        <span className="text-[11px] font-sans font-bold sr-only">Zablokuj</span>
                      </button>
                    )}
                  </>
                )}
              </div>
  
              {/* Expanded comments engine */}
              <CommentSection 
                post={post}
                activePostCommentsId={activePostCommentsId}
                setActivePostCommentsId={setActivePostCommentsId}
                newCommentTexts={newCommentTexts}
                setNewCommentTexts={setNewCommentTexts}
                onAddComment={onAddComment}
                onOpenNotifications={onOpenNotifications}
                onViewUserProfile={onViewUserProfile}
                allRegisteredUsers={allRegisteredUsers}
                blockedUserIds={blockedUserIds}
              />
            </div>
          ))}

          {hasMore && (
            <div className="flex justify-center mt-6 mb-4">
              <button
                id="load-more-posts-btn"
                onClick={onLoadMore}
                disabled={isLoadingMore}
                className="px-6 py-2.5 rounded-full border border-slate-800 bg-slate-900/50 hover:bg-slate-900 text-xs font-medium text-slate-300 hover:text-white transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {isLoadingMore ? (
                  <>
                    <span className="w-3.5 h-3.5 border-2 border-slate-400/80 border-t-transparent rounded-full animate-spin"></span>
                    <span>Wczytywanie...</span>
                  </>
                ) : (
                  <span>Wczytaj więcej wpisów</span>
                )}
              </button>
            </div>
          )}
  
          {filteredPosts.length === 0 && (
            <div className="text-center py-12 border border-dashed border-slate-800 rounded-2xl bg-slate-900/20 px-4">
              <AlertCircle className="w-8 h-8 text-indigo-400/60 mx-auto mb-3" />
              <p className="text-xs text-slate-500 italic leading-relaxed">
                Brak aktywnych wpisów w tej podkategorii. Dodaj swój post jako pierwszy i zmotywuj innych!
              </p>
            </div>
          )}
        </div>
      )}

      {/* Posting Dialog Modal */}
      {showPostModal && (
        <Modal
          id="post-creator-modal"
          onClose={() => setShowPostModal(false)}
          ariaLabel="Nowy post"
          className="fixed inset-0 z-40 bg-black/80 backdrop-blur-xs flex items-center justify-center p-5 select-none animate-fade-in transition-opacity"
        >
          <div className="w-full max-w-sm rounded-[24px] bg-slate-900 border border-slate-800 p-5 shadow-2xl relative">
            <button
              id="close-post-modal"
              onClick={() => setShowPostModal(false)}
              aria-label="Zamknij"
              className="absolute top-4 right-4 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <h3 className="text-base font-bold text-white mb-4">Nowy post</h3>

            <form onSubmit={handleCreatePost} className="space-y-4">
              {/* Category picker */}
              <div>
                <div id="lbl-post-category" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2 font-mono">
                  Kategoria postu
                </div>
                <div role="group" aria-labelledby="lbl-post-category" className="flex gap-1.5 flex-wrap">
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      id={`pcategory-tag-${cat}`}
                      type="button"
                      onClick={() => setNewPostCategory(cat)}
                      className={`text-[10px] font-bold px-3 py-1.5 rounded-full border uppercase transition-all cursor-pointer ${
                        newPostCategory === cat 
                          ? "bg-indigo-600 text-white border-indigo-600 shadow shadow-indigo-500/20" 
                          : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              </div>

              {/* Visibility picker */}
              <div>
                <div id="lbl-post-visibility" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2 font-mono">
                  Widoczność wpisu
                </div>
                <div role="group" aria-labelledby="lbl-post-visibility" className="grid grid-cols-2 gap-2">
                  {[
                    { id: "friends", label: "Znajomi", icon: Users },
                    { id: "private", label: "Prywatny", icon: Lock }
                  ].map((vis) => {
                    const IconComp = vis.icon;
                    const isSelected = newPostVisibility === vis.id;
                    return (
                      <button
                        key={vis.id}
                        id={`vis-btn-${vis.id}`}
                        type="button"
                        onClick={() => setNewPostVisibility(vis.id as any)}
                        className={`flex flex-col items-center justify-center p-2 rounded-xl border text-center cursor-pointer transition-all ${
                          isSelected 
                            ? "bg-indigo-500/10 border-indigo-500 text-white" 
                            : "bg-slate-950 border-slate-850/60 border-slate-800 text-slate-400 hover:text-white"
                        }`}
                      >
                        <IconComp className={`w-3.5 h-3.5 mb-1 ${isSelected ? "text-indigo-400" : "text-slate-500"}`} />
                        <span className="font-bold text-[9px] leading-tight">{vis.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Text Area */}
              <div>
                <label htmlFor="textarea-post" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1.5">
                  Podziel się refleksją
                </label>
                <textarea
                  id="textarea-post"
                  rows={4}
                  required
                  maxLength={500}
                  placeholder="Dzisiejsza poranna walka wygrana! Jaki krok dzisiaj zrobiłeś w stronę swoich celów? Czym chcesz się podzielić ze społecznością?"
                  value={newPostText}
                  onChange={(e) => setNewPostText(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800/80 rounded-xl p-3.5 text-xs text-white focus:outline-none focus:border-indigo-500 placeholder-slate-600 resize-none h-28"
                />
                <div className="text-[10px] text-slate-500 text-right mt-1 font-mono">
                  {newPostText.length}/500 znaków
                </div>
              </div>

              <div className="pt-2">
                <button
                  id="submit-new-post"
                  type="submit"
                  disabled={!newPostText.trim()}
                  className={`w-full py-3.5 rounded-full font-bold text-center text-xs tracking-wider uppercase transition-all cursor-pointer ${
                    newPostText.trim()
                      ? "bg-white text-slate-950 shadow-lg shadow-indigo-500/10"
                      : "bg-slate-800 text-slate-500 cursor-not-allowed"
                  }`}
                >
                  Opublikuj
                </button>
              </div>
            </form>
          </div>
        </Modal>
      )}

      {/* Report Post Modal */}
      {showReportPostModal && targetReportPostId && (
        <Modal
          onClose={() => setShowReportPostModal(false)}
          ariaLabel="Zgłoś post"
          className="fixed inset-0 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4 z-50 animate-in fade-in duration-200"
        >
          <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-[28px] shadow-2xl p-6 relative overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="absolute top-0 right-0 w-32 h-32 bg-red-500/5 rounded-full blur-2xl pointer-events-none" />

            <div className="flex justify-between items-center mb-5 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Flag className="w-4 h-4 text-red-500 animate-pulse" />
                  Dlaczego zgłaszasz ten post?
                </h3>
                <p className="text-[10px] text-slate-400">Pomóż nam dbać o wysoką jakość społeczności</p>
              </div>
              <button
                type="button"
                onClick={() => setShowReportPostModal(false)}
                aria-label="Zamknij"
                className="w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!onReportPost || !targetReportPostId || isSubmittingReport) return;
                // audit (independent review, 6th audit round): used to fire
                // onReportPost without awaiting it, then unconditionally
                // show its own "sent for review" toast and hide the post --
                // handleReportPost (App.tsx) already shows its own success/
                // failure toast, so every successful report showed the
                // identical message TWICE, and on failure the user had
                // already been told it worked and the post was already
                // hidden with nothing actually recorded. Now waits for the
                // real outcome and only hides the post (no toast of its
                // own -- handleReportPost's is the single source of truth)
                // when it actually succeeded.
                setIsSubmittingReport(true);
                try {
                  const succeeded = await onReportPost(targetReportPostId, reportReason, reportExplanation);
                  if (succeeded) {
                    setReportedPostIds([...reportedPostIds, targetReportPostId]);
                    setShowReportPostModal(false);
                  }
                } finally {
                  setIsSubmittingReport(false);
                }
              }}
              className="space-y-4"
            >
              <div className="space-y-2">
                {[
                  "Spam",
                  "Nieodpowiednie treści",
                  "Oszustwo w wyzwaniu",
                  "Mowa nienawiści"
                ].map((option) => (
                  <label
                    key={option}
                    className={`flex items-center justify-between p-3 rounded-xl border transition-all cursor-pointer ${
                      reportReason === option
                        ? "bg-red-500/10 border-red-500 text-white"
                        : "bg-slate-950/50 border-slate-800/80 text-slate-400 hover:bg-slate-950 hover:border-slate-700 hover:text-slate-200"
                    }`}
                  >
                    <span className="text-xs font-bold font-sans">{option}</span>
                    <input
                      type="radio"
                      name="reportReason"
                      value={option}
                      checked={reportReason === option}
                      onChange={() => setReportReason(option)}
                      className="w-4 h-4 text-red-500 bg-slate-900 border-slate-800 focus:ring-red-500 focus:ring-offset-slate-900 focus:ring-2 accent-red-500"
                    />
                  </label>
                ))}
              </div>

              <div>
                <label htmlFor="report-post-explanation" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2 font-mono">
                  Dodatkowe wyjaśnienie (opcjonalnie)
                </label>
                <textarea
                  id="report-post-explanation"
                  rows={3}
                  placeholder="Napisz dlaczego ten post narusza zasady..."
                  value={reportExplanation}
                  onChange={(e) => setReportExplanation(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-red-500 placeholder-slate-600 resize-none h-20"
                />
              </div>

              <div className="pt-2 flex gap-3">
                <button
                  type="button"
                  disabled={isSubmittingReport}
                  onClick={() => setShowReportPostModal(false)}
                  className={`flex-1 py-3 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-center text-xs tracking-wider uppercase transition-all ${isSubmittingReport ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
                >
                  Anuluj
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingReport}
                  className={`flex-1 py-3 rounded-full bg-red-600 hover:bg-red-500 text-white font-bold text-center text-xs tracking-wider uppercase shadow-lg shadow-red-500/10 transition-all ${isSubmittingReport ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
                >
                  {isSubmittingReport ? "Wysyłanie..." : "Wyślij zgłoszenie"}
                </button>
              </div>
            </form>
          </div>
        </Modal>
      )}

      {/* Footer watermark */}
      <div className="w-full text-center py-8 text-[11px] text-slate-500 font-mono tracking-wide mt-4 border-t border-slate-900/50 flex items-center justify-center gap-1.5 select-none animate-fadeIn">
        <span>Made with</span>
        <Heart className="w-3.5 h-3.5 text-rose-500 animate-pulse fill-rose-500" />
        <span>in Poland</span>
      </div>
    </div>
  );
}

export default memo(Community);
