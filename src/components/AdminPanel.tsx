import React, { useEffect, useRef, useState, memo } from "react";
import {
  collection,
  query,
  where,
  limit,
  orderBy,
  onSnapshot,
  doc,
  deleteDoc,
  writeBatch,
  getDocs,
  getDoc,
  documentId
} from "firebase/firestore";
import { db, auth, functions, handleFirestoreError, OperationType, CALLABLE_TIMEOUT_MS } from "../firebase";
import { isAdminUser } from "../utils/adminAccess";
import { httpsCallable } from "firebase/functions";
import { Report } from "../types";
import {
  Shield,
  Trash2,
  Ban,
  ThumbsUp,
  AlertTriangle,
  Eye,
  Loader,
  Swords,
  Check,
  X,
  RotateCcw
} from "lucide-react";

interface FirestoreDuel {
  id: string;
  player1Id: string;
  player1Name: string;
  player1Nickname: string;
  player1Avatar?: string;
  player1Level?: number;
  player1Progress: number;

  player2Id: string;
  player2Name: string;
  player2Nickname: string;
  player2Avatar?: string;
  player2Level?: number;
  player2Progress: number;

  challengeTitle: string;
  category: string;
  xpPool: number;
  player1XpBet: number;
  player2XpBet: number;
  physicalStakes: string[];
  status: string;
  winnerId?: string;
  winnerName?: string;
  createdAt?: string;
  updatedAt?: string;
  disputeReason?: string;
  disputeReportedBy?: string;
}

interface AdminPanelProps {
  onOpenNotifications: (msg: string) => void;
}

function AdminPanel({ onOpenNotifications }: AdminPanelProps) {
  const [activeTab, setActiveTab] = useState<"posts" | "duels">("posts");
  const [isMigratingPii, setIsMigratingPii] = useState<boolean>(false);

  // audit C1 cleanup: strips email/phone/notification_token/fcmToken/
  // aiInsight off any existing public users/{uid} doc into private/pii.
  // firestore.rules only blocks NEW writes of these fields -- accounts
  // created before that fix still have them sitting on the public doc,
  // readable by any signed-in user, until this runs once.
  const handleMigratePublicUserPii = async () => {
    setIsMigratingPii(true);
    try {
      const callMigrate = httpsCallable(functions, "migratePublicUserPii", { timeout: CALLABLE_TIMEOUT_MS });
      const result = await callMigrate();
      const data = result.data as { scanned: number; migrated: number };
      onOpenNotifications(
        `Migracja PII zakończona. Sprawdzono ${data.scanned} kont, wyczyszczono ${data.migrated}.`
      );
    } catch (err: any) {
      console.error("Failed to run migratePublicUserPii:", err);
      onOpenNotifications(err?.message || "Wystąpił błąd podczas migracji PII.");
    } finally {
      setIsMigratingPii(false);
    }
  };

  // Master check protecting everything at the root of the component
  if (!isAdminUser(auth.currentUser?.email, auth.currentUser?.uid)) {
    return (
      <div className="flex flex-col flex-1 items-center justify-center bg-slate-950 p-6 text-red-400 min-h-[50vh]">
        <Shield className="w-10 h-10 mb-3" />
        <h3 className="text-base font-bold">Brak uprawnień administratora</h3>
        <p className="text-xs text-slate-400 text-center mt-1 max-w-[280px]">
          Tylko uprawnieni administratorzy mają dostęp do tego panelu moderacji.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col flex-1 overflow-y-auto bg-slate-950 text-slate-100 p-6 scrollbar-none pb-24 h-full relative font-sans">
      {/* Header with Title & Stats */}
      <div className="mb-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center">
            <Shield className="w-5 h-5 text-indigo-400" />
          </div>
          <div>
            <h2 className="text-xl font-bold tracking-tight text-white">
              Panel Administratora
            </h2>
            <p className="text-xs text-slate-400">Moderacja postów społeczności oraz rozstrzyganie sporów 1v1</p>
          </div>
        </div>

        {/* Tab Selection */}
        <div className="flex gap-2 p-1 bg-slate-900 rounded-xl border border-slate-850/60">
          <button
            onClick={() => setActiveTab("posts")}
            className={`flex-1 py-2 px-3 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === "posts"
                ? "bg-indigo-600 text-white shadow"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            Zgłoszone Posty
          </button>
          <button
            onClick={() => setActiveTab("duels")}
            className={`flex-1 py-2 px-3 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === "duels"
                ? "bg-indigo-600 text-white shadow"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Swords className="w-3.5 h-3.5" />
            Spory w Pojedynkach
          </button>
        </div>

        {/* One-time cleanup for audit C1: strips PII off pre-existing public
            user docs. Safe to click more than once -- a fully migrated
            account is a no-op. */}
        <div className="mt-3 flex items-center justify-between gap-3 p-3 bg-slate-900 rounded-xl border border-slate-850/60">
          <div>
            <p className="text-xs font-bold text-slate-200">Migracja PII (audyt C1)</p>
            <p className="text-[11px] text-slate-500">Usuwa email/telefon/token/aiInsight ze starych, publicznych kont użytkowników.</p>
          </div>
          <button
            onClick={handleMigratePublicUserPii}
            disabled={isMigratingPii}
            className="shrink-0 py-2 px-3 text-xs font-bold rounded-lg bg-indigo-600 text-white shadow hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1.5"
          >
            {isMigratingPii ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Shield className="w-3.5 h-3.5" />}
            {isMigratingPii ? "Migruję..." : "Uruchom migrację"}
          </button>
        </div>
      </div>

      {/* Render selected manager component */}
      {activeTab === "posts" ? (
        <PostsManager onOpenNotifications={onOpenNotifications} />
      ) : (
        <DuelsManager onOpenNotifications={onOpenNotifications} />
      )}
    </div>
  );
}

// ----------------------------------------------------
// 1. POSTS MANAGER COMPONENT (Isolated Existing Logic)
// ----------------------------------------------------
function PostsManager({ onOpenNotifications }: { onOpenNotifications: (msg: string) => void }) {
  const [reports, setReports] = useState<Report[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [actionInProgress, setActionInProgress] = useState<string | null>(null);

  useEffect(() => {
    // audit (independent review, 6th audit round): was an unbounded
    // onSnapshot over the WHOLE collection -- unlike DuelsManager's own
    // listener a few hundred lines below (`where("status","==","disputed"),
    // limit(100)`, added for exactly this reason, audit I3), this one had
    // no limit at all. Every admin session live-synced every report ever
    // filed on every change to any of them. A `where` filter isn't needed
    // here the way it was for duels -- every resolution path below
    // (handleIgnore/handleDeleteOnly/handleBanAndDelete) deletes the report
    // doc rather than marking it resolved, so this collection only ever
    // holds reports genuinely awaiting moderation -- but it still had no
    // upper bound on how many of those could pile up before an admin
    // clears the queue.
    const q = query(collection(db, "reports"), orderBy("createdAt", "desc"), limit(200));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const loadedReports: Report[] = [];
      snapshot.forEach((doc) => {
        const d = doc.data();
        loadedReports.push({
          id: doc.id,
          reportedPostId: d.reportedPostId || "",
          reporterId: d.reporterId || d.reportedBy || "",
          reportedBy: d.reportedBy || "",
          reporterName: d.reporterName || "Anonim",
          reason: d.reason || "Brak powodu",
          explanation: d.explanation || "",
          status: d.status || "pending",
          postContent: d.postContent || "",
          postAuthor: d.postAuthor || "Brak autora",
          authorOfPostId: d.authorOfPostId || "",
          createdAt: d.createdAt
        });
      });
      // Sort reports by newest if timestamp is available
      loadedReports.sort((a, b) => {
        const tA = a.createdAt?.seconds || 0;
        const tB = b.createdAt?.seconds || 0;
        return tB - tA;
      });
      setReports(loadedReports);
      setLoading(false);
    }, (error) => {
      setLoading(false);
      handleFirestoreError(error, OperationType.LIST, "reports");
    });

    return () => unsubscribe();
  }, []);

  const handleIgnore = async (reportId: string) => {
    setActionInProgress(reportId);
    try {
      await deleteDoc(doc(db, "reports", reportId));
      onOpenNotifications("Zgłoszenie zostało zignorowane i usunięte z kolejki.");
    } catch (err) {
      console.error("Failed to delete report:", err);
      onOpenNotifications("Wystąpił błąd podczas ignorowania zgłoszenia.");
    } finally {
      setActionInProgress(null);
    }
  };

  const handleDeleteOnly = async (report: Report) => {
    setActionInProgress(report.id);
    try {
      const batch = writeBatch(db);

      // 1. Delete post
      if (report.reportedPostId) {
        batch.delete(doc(db, "posts", report.reportedPostId));
      }

      // 2. Delete report
      batch.delete(doc(db, "reports", report.id));

      await batch.commit();
      onOpenNotifications(`Wpis został pomyślnie usunięty z bazy danych.`);
    } catch (err) {
      console.error("Failed to delete post:", err);
      onOpenNotifications("Wystąpił błąd podczas usuwania wpisu.");
    } finally {
      setActionInProgress(null);
    }
  };

  const handleBanAndDelete = async (report: Report) => {
    setActionInProgress(report.id);
    try {
      // audit C13: report.authorOfPostId is a field the REPORTER supplied
      // when filing the report -- isValidReport never checked it, so a
      // malicious reporter could report their own post but name an
      // innocent victim's uid as authorOfPostId, getting that victim
      // banned the moment an admin clicked this button. The only
      // trustworthy source for "who actually wrote this post" is the post
      // document itself.
      if (!report.reportedPostId) {
        onOpenNotifications("Zgłoszenie nie wskazuje wpisu do usunięcia.");
        setActionInProgress(null);
        return;
      }
      const postSnap = await getDoc(doc(db, "posts", report.reportedPostId));
      const realAuthorId = postSnap.exists() ? (postSnap.data().authorId as string | undefined) : undefined;

      // Independent round-9 audit: this used to only ever write
      // users/{uid}.isBanned = true via this same client batch -- nothing
      // server-side (rules, Cloud Functions) checked that field, so a
      // banned account's still-valid token kept working everywhere except
      // its own client UI. banUser (Admin SDK) actually disables the
      // Firebase Auth account and revokes its refresh tokens -- a real
      // lockout, not just a Firestore flag -- and itself writes isBanned on
      // success, so the post/report are only deleted once the ban has
      // genuinely taken effect (called first, and awaited, for that reason).
      if (realAuthorId) {
        const callBanUser = httpsCallable(functions, "banUser", { timeout: CALLABLE_TIMEOUT_MS });
        await callBanUser({ targetUid: realAuthorId });
      }

      const batch = writeBatch(db);
      batch.delete(doc(db, "posts", report.reportedPostId));
      batch.delete(doc(db, "reports", report.id));
      await batch.commit();

      onOpenNotifications(
        realAuthorId
          ? `Wpis został usunięty, a jego faktyczny autor został pomyślnie zbanowany.`
          : `Wpis został usunięty. Nie udało się ustalić autentycznego autora (wpis mógł już zostać usunięty), więc nikogo nie zbanowano.`
      );
    } catch (err) {
      console.error("Failed to execute ban and delete:", err);
      onOpenNotifications("Wystąpił błąd podczas usuwania wpisu i banowania użytkownika.");
    } finally {
      setActionInProgress(null);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center p-12 text-slate-400">
        <Loader className="w-6 h-6 text-indigo-400 animate-spin mb-2" />
        <p className="text-xs font-mono">Wczytywanie zgłoszeń postów...</p>
      </div>
    );
  }

  if (reports.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center p-8 rounded-3xl bg-slate-900/40 border border-slate-850/40 text-center select-none">
        <div className="w-12 h-12 rounded-full bg-emerald-500/10 flex items-center justify-center mb-3 border border-emerald-500/20 text-emerald-400">
          <ThumbsUp className="w-5 h-5" />
        </div>
        <span className="text-sm font-bold text-slate-200">Brak nowych zgłoszeń</span>
        <p className="text-xs text-slate-400 mt-1 max-w-[250px]">
          Społeczność jest bezpieczna i nikt nie zgłasza nieodpowiednich treści!
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-xs font-mono text-slate-500 uppercase tracking-wider px-2">
        <span>Zgłoszone Wpisy ({reports.length})</span>
        <span>Najnowsze pierwsze</span>
      </div>

      <div className="grid gap-4">
        {reports.map((report) => (
          <div 
            key={report.id}
            className="p-5 rounded-3xl bg-slate-900/60 border border-slate-800/80 hover:border-slate-700/80 transition-all flex flex-col gap-4 relative overflow-hidden"
          >
            {/* Reason header */}
            <div className="flex justify-between items-start gap-4">
              <div className="flex flex-col gap-1">
                <span className="text-[10px] font-bold uppercase tracking-widest text-red-400 bg-red-500/10 border border-red-500/20 px-2.5 py-1 rounded-full w-fit">
                  {report.reason}
                </span>
                {report.explanation && (
                  <p className="text-xs text-slate-300 italic mt-1.5 font-sans">
                    &ldquo;{report.explanation}&rdquo;
                  </p>
                )}
              </div>
              <span className="text-[10px] text-slate-500 font-mono">
                id: {report.id}
              </span>
            </div>

            {/* Post content preview */}
            <div className="p-4 rounded-2xl bg-slate-950/60 border border-slate-850/40 flex flex-col gap-2">
              <div className="flex items-center justify-between border-b border-slate-850/40 pb-2">
                <span className="text-xs font-bold text-indigo-400">
                  Wpis użytkownika: {report.postAuthor}
                </span>
                <span className="text-[10px] text-slate-500 font-mono">
                  UID: {report.authorOfPostId || "N/A"}
                </span>
              </div>
              <p className="text-xs text-slate-200 font-sans leading-relaxed break-words whitespace-pre-wrap">
                {report.postContent || "⚠️ [Brak treści posta]"}
              </p>
              <span className="text-[9px] text-slate-600 font-mono mt-1">
                ID Posta: {report.reportedPostId}
              </span>
            </div>

            {/* Reporter information */}
            <div className="flex items-center gap-2 text-xs text-slate-400 border-t border-slate-850/40 pt-3">
              <Eye className="w-3.5 h-3.5 text-indigo-400" />
              <span>Zgłoszone przez: <strong className="text-slate-300 font-bold">{report.reporterName}</strong></span>
              <span className="text-slate-600 font-mono">•</span>
              <span className="text-slate-500 font-mono text-[10px]">Reporter UID: {report.reporterId}</span>
            </div>

            {/* Actions */}
            <div className="flex flex-col sm:flex-row gap-3 mt-1 border-t border-slate-850/40 pt-4">
              <button
                disabled={actionInProgress !== null}
                onClick={() => handleIgnore(report.id)}
                className="flex-1 py-3 px-4 rounded-full border border-slate-800 bg-slate-950/40 text-slate-300 hover:text-white hover:bg-slate-900 font-bold text-xs tracking-wider uppercase flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition-all active:scale-95"
              >
                {actionInProgress === report.id ? (
                  <Loader className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ThumbsUp className="w-3.5 h-3.5 text-emerald-400" />
                )}
                Ignoruj
              </button>

              <button
                disabled={actionInProgress !== null}
                onClick={() => handleDeleteOnly(report)}
                className="flex-1 py-3 px-4 rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-300 hover:text-amber-200 hover:bg-amber-500/20 font-bold text-xs tracking-wider uppercase flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition-all active:scale-95"
              >
                {actionInProgress === report.id ? (
                  <Loader className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5 text-amber-400" />
                )}
                Usuń wpis
              </button>

              <button
                disabled={actionInProgress !== null}
                onClick={() => handleBanAndDelete(report)}
                className="flex-1 py-3 px-4 rounded-full bg-red-600 hover:bg-red-500 text-white font-bold text-xs tracking-wider uppercase flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition-all shadow-lg shadow-red-600/10 active:scale-95"
              >
                {actionInProgress === report.id ? (
                  <Loader className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Ban className="w-3.5 h-3.5" />
                )}
                Usuń wpis i zbanuj
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ----------------------------------------------------
// 2. DUELS MANAGER COMPONENT (Disputes Moderator)
// ----------------------------------------------------
function DuelsManager({ onOpenNotifications }: { onOpenNotifications: (msg: string) => void }) {
  const [disputedDuels, setDisputedDuels] = useState<FirestoreDuel[]>([]);
  const [usersMap, setUsersMap] = useState<Record<string, { name: string; nickname: string; avatarUrl: string }>>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [actionInProgress, setActionInProgress] = useState<string | null>(null);

  // audit I4: this used to grab an arbitrary limit(50) slice of the whole
  // `users` collection once on mount -- almost never the actual disputed
  // duels' participants, who fell back to the duel's own (possibly stale)
  // denormalized name/avatar fields instead. Once disputedDuels has loaded,
  // the exact participant uids are known; fetch only those, in parallel
  // chunks of <=30 (Firestore's "in" cap), skipping any already cached.
  //
  // attemptedIds (independent audit round 7): the effect used to compute
  // idsToFetch as "needed but not already a key in usersMap" and depend on
  // usersMap itself. Any duel referencing a uid with no users/{uid} doc
  // (a deleted account) never gets a key added to usersMap -- so every
  // .then() still produces a content-different-but-reference-different
  // usersMap update (even chunks with nothing new still spread into a new
  // object), which re-triggers this same effect, which sees that id still
  // "not fetched" and re-fetches it, forever, one round-trip per render,
  // for as long as DuelsManager stays mounted. Tracking attempted ids
  // separately (regardless of whether the fetch actually found a doc) lets
  // idsToFetch converge to empty, and dropping usersMap from the
  // dependency array means this effect only reacts to disputedDuels
  // actually introducing new participant ids, not to its own writes.
  const attemptedIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const neededIds = new Set<string>();
    disputedDuels.forEach((d) => {
      if (d.player1Id) neededIds.add(d.player1Id);
      if (d.player2Id) neededIds.add(d.player2Id);
    });

    const idsToFetch = Array.from(neededIds).filter((id) => !attemptedIdsRef.current.has(id));
    if (idsToFetch.length === 0) return;
    idsToFetch.forEach((id) => attemptedIdsRef.current.add(id));

    const CHUNK_SIZE = 30;
    const chunks: string[][] = [];
    for (let i = 0; i < idsToFetch.length; i += CHUNK_SIZE) {
      chunks.push(idsToFetch.slice(i, i + CHUNK_SIZE));
    }

    Promise.all(
      chunks.map((chunk) =>
        getDocs(query(collection(db, "users"), where(documentId(), "in", chunk), limit(CHUNK_SIZE)))
      )
    ).then((snapshots) => {
      const found = snapshots.some((snapshot) => !snapshot.empty);
      if (!found) return;
      setUsersMap((prev) => {
        const next = { ...prev };
        snapshots.forEach((snapshot) => {
          snapshot.forEach((docSnap) => {
            const data = docSnap.data();
            next[docSnap.id] = {
              name: data.name || data.nickname || "Użytkownik",
              nickname: data.nickname || "uzytkownik",
              avatarUrl: data.avatarUrl || data.photoURL || ""
            };
          });
        });
        return next;
      });
    }).catch((error) => {
      console.error("Error fetching users map in AdminPanel:", error);
    });
  }, [disputedDuels]);

  // Sync disputed duels
  useEffect(() => {
    // audit I3: this used to listen to the entire duels collection (a
    // variable literally named `q` that was just collection(db, "duels")
    // with no query applied) and filter to disputed ones in memory --
    // every admin session downloaded every duel in the app, active or
    // completed, just to find the handful actually in dispute.
    const q = query(collection(db, "duels"), where("status", "==", "disputed"), limit(100));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const loadedDuels: FirestoreDuel[] = [];
      snapshot.forEach((doc) => {
        const d = doc.data();
        loadedDuels.push({
          id: doc.id,
          player1Id: d.player1Id || "",
          player1Name: d.player1Name || "Gracz 1",
          player1Nickname: d.player1Nickname || "gracz1",
          player1Avatar: d.player1Avatar || "",
          player1Level: d.player1Level || 1,
          player1Progress: d.player1Progress || 0,
          player2Id: d.player2Id || "",
          player2Name: d.player2Name || "Gracz 2",
          player2Nickname: d.player2Nickname || "gracz2",
          player2Avatar: d.player2Avatar || "",
          player2Level: d.player2Level || 1,
          player2Progress: d.player2Progress || 0,
          challengeTitle: d.challengeTitle || "Wyzwanie",
          category: d.category || "Ogólne",
          xpPool: d.xpPool || 0,
          player1XpBet: d.player1XpBet || 0,
          player2XpBet: d.player2XpBet || 0,
          physicalStakes: d.physicalStakes || [],
          status: d.status || "disputed",
          winnerId: d.winnerId || "",
          winnerName: d.winnerName || "",
          createdAt: d.createdAt,
          updatedAt: d.updatedAt,
          disputeReason: d.disputeReason || "",
          disputeReportedBy: d.disputeReportedBy || ""
        });
      });
      setDisputedDuels(loadedDuels);
      setLoading(false);
    }, (error) => {
      setLoading(false);
      handleFirestoreError(error, OperationType.LIST, "duels");
    });

    return () => unsubscribe();
  }, []);

  // All three actions below call the adminResolveDuel Cloud Function --
  // firestore.rules has no isAdmin() bypass on /duels (unlike /users), so a
  // direct client updateDoc() here always failed with permission-denied;
  // this is the server-side counterpart that actually works.
  const callAdminResolveDuel = httpsCallable(functions, "adminResolveDuel", { timeout: CALLABLE_TIMEOUT_MS });

  const handleResolveDuelWinner = async (duel: FirestoreDuel, winnerId: string, winnerName: string) => {
    setActionInProgress(duel.id);
    try {
      await callAdminResolveDuel({ duelId: duel.id, action: "resolve_winner", winnerId });
      onOpenNotifications(`Spór rozstrzygnięty! Zwycięzcą ogłoszono ${winnerName}, przyznano +${duel.xpPool} XP.`);
    } catch (err: any) {
      console.error("Failed to resolve duel winner:", err);
      onOpenNotifications(err?.message || "Wystąpił błąd podczas rozstrzygania pojedynku.");
    } finally {
      setActionInProgress(null);
    }
  };

  const handleRestoreToActive = async (duelId: string) => {
    setActionInProgress(duelId);
    try {
      await callAdminResolveDuel({ duelId, action: "restore_to_active" });
      onOpenNotifications("Pojedynek został przywrócony do statusu aktywnego.");
    } catch (err: any) {
      console.error("Failed to restore duel:", err);
      onOpenNotifications(err?.message || "Wystąpił błąd podczas przywracania pojedynku.");
    } finally {
      setActionInProgress(null);
    }
  };

  const handleCancelDuelWithRefund = async (duel: FirestoreDuel) => {
    setActionInProgress(duel.id);
    try {
      await callAdminResolveDuel({ duelId: duel.id, action: "cancel_with_refund" });
      onOpenNotifications(`Pojedynek został anulowany. Zwrócono stawki XP graczom.`);
    } catch (err: any) {
      console.error("Failed to cancel duel:", err);
      onOpenNotifications(err?.message || "Wystąpił błąd podczas anulowania pojedynku.");
    } finally {
      setActionInProgress(null);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center p-12 text-slate-400">
        <Loader className="w-6 h-6 text-indigo-400 animate-spin mb-2" />
        <p className="text-xs font-mono">Wczytywanie sporów w pojedynkach...</p>
      </div>
    );
  }

  if (disputedDuels.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center p-8 rounded-3xl bg-slate-900/40 border border-slate-850/40 text-center select-none">
        <div className="w-12 h-12 rounded-full bg-emerald-500/10 flex items-center justify-center mb-3 border border-emerald-500/20 text-emerald-400">
          <Check className="w-5 h-5" />
        </div>
        <span className="text-sm font-bold text-slate-200">Brak spornych pojedynków</span>
        <p className="text-xs text-slate-400 mt-1 max-w-[250px]">
          Wszystkie 1v1 pojedynki przebiegają pomyślnie lub zostały już rozstrzygnięte!
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-xs font-mono text-slate-500 uppercase tracking-wider px-2">
        <span>Aktywne spory ({disputedDuels.length})</span>
        <span>Wymaga decyzji administratora</span>
      </div>

      <div className="grid gap-4">
        {disputedDuels.map((duel) => {
          const p1Live = usersMap[duel.player1Id];
          const p2Live = usersMap[duel.player2Id];

          const p1Name = p1Live?.name || duel.player1Name;
          const p1Nickname = p1Live?.nickname || duel.player1Nickname;
          const p1Avatar = p1Live?.avatarUrl || duel.player1Avatar;

          const p2Name = p2Live?.name || duel.player2Name;
          const p2Nickname = p2Live?.nickname || duel.player2Nickname;
          const p2Avatar = p2Live?.avatarUrl || duel.player2Avatar;

          return (
            <div 
              key={duel.id}
              className="p-5 rounded-3xl bg-slate-900/60 border border-slate-800/80 hover:border-slate-700/80 transition-all flex flex-col gap-4 relative overflow-hidden"
            >
              {/* Header: Duel Info */}
              <div className="flex justify-between items-start gap-4">
                <div className="space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-widest text-indigo-400 bg-indigo-500/10 border border-indigo-500/20 px-2.5 py-1 rounded-full w-fit">
                    {duel.category}
                  </span>
                  <h4 className="text-sm font-bold text-white leading-snug break-words">
                    {duel.challengeTitle}
                  </h4>
                </div>
                <span className="text-[10px] text-slate-500 font-mono shrink-0">
                  id: {duel.id}
                </span>
              </div>

              {/* Contestants side-by-side card */}
              <div className="grid grid-cols-2 gap-4 p-4 rounded-2xl bg-slate-950/60 border border-slate-850/40 relative">
                {/* Player 1 */}
                <div className="flex flex-col items-center text-center gap-1.5 min-w-0">
                  <div className="relative">
                    {p1Avatar ? (
                      <img
                        src={p1Avatar}
                        alt={p1Name}
                        className="w-10 h-10 rounded-full object-cover border-2 border-indigo-500"
                        referrerPolicy="no-referrer"
                        loading="lazy"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-indigo-600/20 border-2 border-indigo-500 flex items-center justify-center text-white font-black text-sm uppercase">
                        {p1Name.charAt(0)}
                      </div>
                    )}
                    <span className="absolute -bottom-1 -right-1 bg-indigo-600 text-[8px] font-bold text-white px-1.5 py-0.5 rounded-full border border-slate-950 font-mono">
                      Lvl {duel.player1Level}
                    </span>
                  </div>
                  <div className="min-w-0 w-full">
                    <p className="text-xs font-bold text-slate-200 truncate">{p1Name}</p>
                    <p className="text-[10px] text-slate-500 font-mono truncate">@{p1Nickname}</p>
                  </div>
                  <div className="mt-1.5 w-full bg-slate-900/80 rounded-lg p-1.5 border border-slate-850 text-left font-mono">
                    <p className="text-[9px] text-slate-400">Postęp: <strong className="text-indigo-400">{duel.player1Progress}%</strong></p>
                    <p className="text-[9px] text-slate-400">Stawka: <strong className="text-slate-200">{duel.player1XpBet} XP</strong></p>
                  </div>
                </div>

                {/* VS Divider */}
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-slate-950 border border-slate-800 text-[9px] font-black italic text-red-500 px-2 py-1 rounded-full z-10 shrink-0">
                  VS
                </div>

                {/* Player 2 */}
                <div className="flex flex-col items-center text-center gap-1.5 min-w-0">
                  <div className="relative">
                    {p2Avatar ? (
                      <img
                        src={p2Avatar}
                        alt={p2Name}
                        className="w-10 h-10 rounded-full object-cover border-2 border-rose-500"
                        referrerPolicy="no-referrer"
                        loading="lazy"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-rose-500/20 border-2 border-rose-500 flex items-center justify-center text-white font-black text-sm uppercase">
                        {p2Name.charAt(0)}
                      </div>
                    )}
                    <span className="absolute -bottom-1 -right-1 bg-rose-600 text-[8px] font-bold text-white px-1.5 py-0.5 rounded-full border border-slate-950 font-mono">
                      Lvl {duel.player2Level}
                    </span>
                  </div>
                  <div className="min-w-0 w-full">
                    <p className="text-xs font-bold text-slate-200 truncate">{p2Name}</p>
                    <p className="text-[10px] text-slate-500 font-mono truncate">@{p2Nickname}</p>
                  </div>
                  <div className="mt-1.5 w-full bg-slate-900/80 rounded-lg p-1.5 border border-slate-850 text-left font-mono">
                    <p className="text-[9px] text-slate-400">Postęp: <strong className="text-rose-400">{duel.player2Progress}%</strong></p>
                    <p className="text-[9px] text-slate-400">Stawka: <strong className="text-slate-200">{duel.player2XpBet} XP</strong></p>
                  </div>
                </div>
              </div>

              {/* Total Stakes Info */}
              <div className="p-3 rounded-2xl bg-slate-950/40 border border-slate-850/40 flex flex-col gap-1.5 text-xs text-slate-400 font-mono">
                <div className="flex justify-between items-center">
                  <span>Pula do wygrania:</span>
                  <span className="font-bold text-amber-400">💰 {duel.xpPool} XP</span>
                </div>
                {duel.physicalStakes && duel.physicalStakes.length > 0 && (
                  <div className="flex justify-between items-center border-t border-slate-850/40 pt-1.5 mt-0.5">
                    <span>Nagroda fizyczna:</span>
                    <span className="font-bold text-slate-200 truncate max-w-[200px]">{duel.physicalStakes.join(", ")}</span>
                  </div>
                )}
              </div>

              {/* Reported dispute reason */}
              {duel.disputeReason && (
                <div className="p-3 rounded-2xl bg-amber-500/5 border border-amber-500/20 flex flex-col gap-1">
                  <span className="text-[9px] font-bold text-amber-400 uppercase tracking-wider font-mono">
                    Powód zgłoszenia {duel.disputeReportedBy === duel.player1Id ? `(od ${p1Name})` : duel.disputeReportedBy === duel.player2Id ? `(od ${p2Name})` : ""}
                  </span>
                  <p className="text-xs text-slate-300 break-words whitespace-normal">{duel.disputeReason}</p>
                </div>
              )}

              {/* Moderate dispute actions */}
              <div className="flex flex-col gap-2.5 mt-1 border-t border-slate-850/40 pt-4">
                <div className="text-[10px] font-mono text-slate-500 uppercase tracking-wider mb-1">Rozstrzygnij zwycięzcę:</div>
                <div className="flex flex-col sm:flex-row gap-3">
                  <button
                    disabled={actionInProgress !== null}
                    onClick={() => handleResolveDuelWinner(duel, duel.player1Id, p1Name)}
                    className="flex-1 py-3 px-4 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs tracking-wider uppercase flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition-all active:scale-95"
                  >
                    {actionInProgress === duel.id ? (
                      <Loader className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    Wygrał {p1Name}
                  </button>

                  <button
                    disabled={actionInProgress !== null}
                    onClick={() => handleResolveDuelWinner(duel, duel.player2Id, p2Name)}
                    className="flex-1 py-3 px-4 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs tracking-wider uppercase flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition-all active:scale-95"
                  >
                    {actionInProgress === duel.id ? (
                      <Loader className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    Wygrał {p2Name}
                  </button>
                </div>

                <div className="text-[10px] font-mono text-slate-500 uppercase tracking-wider mt-2 mb-1">Inne akcje:</div>
                <div className="flex flex-col sm:flex-row gap-3">
                  <button
                    disabled={actionInProgress !== null}
                    onClick={() => handleRestoreToActive(duel.id)}
                    className="flex-1 py-2.5 px-4 rounded-full border border-slate-800 bg-slate-950/40 text-slate-300 hover:text-white hover:bg-slate-900 font-bold text-xs tracking-wider uppercase flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition-all active:scale-95"
                  >
                    {actionInProgress === duel.id ? (
                      <Loader className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
                    )}
                    Przywróć jako aktywny
                  </button>

                  <button
                    disabled={actionInProgress !== null}
                    onClick={() => handleCancelDuelWithRefund(duel)}
                    className="flex-1 py-2.5 px-4 rounded-full border border-red-500/30 bg-red-500/10 text-red-300 hover:text-red-200 hover:bg-red-500/20 font-bold text-xs tracking-wider uppercase flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition-all active:scale-95"
                  >
                    {actionInProgress === duel.id ? (
                      <Loader className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <X className="w-3.5 h-3.5 text-red-400" />
                    )}
                    Anuluj i zwróć XP
                  </button>
                </div>
              </div>

            </div>
          );
        })}
      </div>
    </div>
  );
}

export default memo(AdminPanel);
