# Faza 0 — Mapa aplikacji

**Sesja:** Claude Sonnet 5, 2026-09-14
**Metoda:** statyczna analiza kodu (grep + skrypty python) na całym `src/`, `functions/src/`, `server.ts`, `firestore.rules`. Nie uruchamiano aplikacji w tej fazie — to jest mapa struktury, nie test działania (to robią fazy 1–5).

---

## 1. Inwentarz funkcji użytkownika

### Ekrany główne (nawigacja dolna, `activeTab` w `App.tsx:354`)

| Zakładka | Komponent | `activeTab` | Kto widzi |
|---|---|---|---|
| Wyzwania (dom) | `Dashboard` (lazy) | `"home"` | wszyscy |
| Społeczność | `Community` (lazy) | `"community"` | wszyscy |
| Rankingi | `Leaderboard` / `LeagueScreen` (lazy) | `"leaderboard"` | wszyscy (przełącznik `rankingSubTab`: `global` / `leagues`) |
| Pojedynki | `DuelsScreen` (lazy) | `"duels"` | wszyscy |
| Cele | `GoalsView` (lazy) | `"goals"` | wszyscy |
| Profil | `ProfileView` (lazy) | `"profile"` | wszyscy (przełącznik `profileSubTab`: `profile` / `analytics`) |
| Panel admina | `AdminPanel` (lazy) | `"admin"` | tylko `isAdminUser()` |

### Ekrany przed zalogowaniem (eager-loaded)

`WelcomeScreen` → `Onboarding` (3 kroki: `step 1/2/3`, `src/components/Onboarding.tsx:170,239,312`) → `EmailConfirmation` (weryfikacja kodu OTP) → `LoginScreen` (dla powracających) → `ForgotPasswordModal`.

### Modale/nakładki (niezależne od `activeTab`)

`UserProfileModal`, `NotificationConsentModal`, `GoogleAuthErrorModal`, `CreateDuelModal`, `DailyReviewModal`, `WalkthroughOverlay` (onboarding w aplikacji), plus wewnętrzne modale w `ProfileView`/`DuelsScreen`/`AdminPanel`/`Dashboard` (nie osobne pliki — patrz sekcja 2).

### Sub-nawigacje wewnątrz ekranów

- `Community`: `communitySubTab` = `publications` / `friends` / `private` (`App.tsx:356`)
- Rankingi: `rankingSubTab` = `global` (→ `Leaderboard`) / `leagues` (→ `LeagueScreen`) (`App.tsx:357`)
- `ProfileView`: `profileSubTab` = `profile` / `analytics` (AnalyticsDashboard wewnątrz) (`ProfileView.tsx:100`)
- `AdminPanel`: `activeTab` = `posts` (zgłoszenia) / `duels` (sporne pojedynki) (`AdminPanel.tsx:70`)
- `DuelsScreen`: trzy listy jednocześnie — `activeDuels`, `myCompletedDuels`, `friendsDuels` (`DuelsScreen.tsx:86-88`), plus modale: tworzenie pojedynku, podniesienie stawki, spór

---

## 2. Tabela przepływów

Format: **Akcja | Komponent | Funkcja klienta | Endpoint/CF/Firestore | Kolekcje | Blok reguł**

Zbudowana automatycznie (grep + skrypt python ekstrahujący `httpsCallable`, `fetch(getApiUrl(...))`, `collection(db,...)`/`doc(db,...)`, operacje zapisu) z ręczną korektą. Numery linii z commita `5fb8717` (2026-09-14).

### 2a. Rejestracja, logowanie, sesja

| Akcja | Komponent | Funkcja | Endpoint/CF | Kolekcje | Blok reguł |
|---|---|---|---|---|---|
| Rejestracja e-mail+hasło | `Onboarding` → `App.tsx` | `handleOnboardingComplete` (L2632) → `registerUserInFirebase` | `createUserWithEmailAndPassword` (Auth) + `setDoc` | `users`, `users/{uid}/private/pii`, `nicknames` | `users`, `users/private/pii`, `nicknames` |
| Sprawdzenie dostępności pseudonimu | `Onboarding` | — | CF `checkNicknameAvailable` | `nicknames` (odczyt) | `nicknames` |
| Wysłanie kodu OTP | `EmailConfirmation` | `handleSubmit` | `POST /api/send-code` | `otp_verifications` (Admin SDK, omija reguły) | `otp_verifications` (deny-all) |
| Weryfikacja kodu OTP | `EmailConfirmation` | `handleSubmit` (L81) | `POST /api/verify-code` | `otp_verifications` | j.w. |
| Logowanie e-mail+hasło | `LoginScreen` → `App.tsx` | `handleLoginMock` (L4690) | `signInWithEmailAndPassword` + `getDoc` | `users` | `users` |
| Logowanie Google (web) | `App.tsx` | `handleGoogleSignIn` (L2838) | `signInWithPopup`/`signInWithCredential` + `getDoc` | `users` | `users` |
| Logowanie Google (native, Capacitor) | `App.tsx` | `handleGoogleSignIn` | `FirebaseAuthentication` plugin (dynamic import) + `signInWithCredential` | `users` | `users` |
| Logowanie Apple | `App.tsx` | `handleAppleSignIn` (L2945) | jw. z `OAuthProvider` | `users` | `users` |
| Reset hasła | `ForgotPasswordModal` | `handleSubmit` (L21) | `POST /api/password-reset` | — (Admin SDK / `sendPasswordResetEmail`) | — |
| Wylogowanie | `App.tsx` | `handleLogout` (L4458) | `signOut` (Auth) + czyszczenie `localStorage` | — | — |
| Usunięcie konta | `ProfileView` → `App.tsx` | `handleDeleteAccount` (L4551) | CF `deleteUserAccount` + `writeBatch` (feedback) | `deletions_feedback`, `rate_limits` | `deletions_feedback`, `rate_limits` |
| Eksport danych (RODO) | `ProfileView` → `App.tsx` | `handleExportData` (L4526) | CF `exportUserData` | wiele (patrz Faza 2b) | — |

### 2b. Wyzwania dnia

| Akcja | Komponent | Funkcja | Endpoint/CF | Kolekcje | Blok reguł |
|---|---|---|---|---|---|
| Wylosowanie nowego wyzwania | `Dashboard`/`App.tsx` | `generateNewChallenge` (`App.tsx:1948`) | `POST /api/challenge/generate` (tylko Gemini, bez fallbacku od 2026-09-11) | `users.currentChallenge` (`updateDoc`) | `users` |
| Wybór jednego z wylosowanych wyzwań | `Dashboard` | `handleSelectDrawnChallenge` (L2082) | `updateDoc` | `users` | `users` |
| Ukończenie wyzwania | `Dashboard` | `handleCompleteChallenge` (L2257) | CF `completeChallenge` | `users`, `users/{uid}/history` (server-side) | `users` |
| Zmiana poziomu trudności | `Dashboard`/`ProfileView` | `handleUpdateDifficulty` (L2042) | `updateDoc` | `users` | `users` |
| Przyznanie XP (różne źródła) | wiele | `handleAwardXp` (L2410) | CF `awardRewardXp` | `users`, `rate_limits` (server-side) | — |
| Odznaki — sprawdzenie/odblokowanie | `App.tsx` (efekt uboczny) | `handlePushNotification` (L1268) woła CF | CF `awardBadgeUnlocks` | `users/{uid}/private/badgeProgress`, `users/{uid}/history` | — |

### 2c. Nawyki i cele

| Akcja | Komponent | Funkcja | Endpoint/CF | Kolekcje | Blok reguł |
|---|---|---|---|---|---|
| Dodanie celu SMART | `GoalsView` → `App.tsx` | `handleAddGoal` (L3946) | CF `createSmartGoal` (serwer-only create) | `goals` | `goals` |
| Zaznaczenie kroku celu | `GoalsView` → `App.tsx` | `handleToggleGoalStep` (L3989) | `runTransaction` + `updateDoc` | `goals` | `goals` |
| Dodanie kroku do celu | `GoalsView` → `App.tsx` | `handleAddStepToGoal` (L4079) | `runTransaction` + `updateDoc` | `goals` | `goals` |
| Usunięcie celu | `GoalsView` → `App.tsx` | `handleDeleteGoal` (L4058) | `deleteDoc` | `goals` | `goals` |
| Ukończenie nawyku | `HabitCard` → `App.tsx` | `handleCompleteHabit` (L4140) | CF `completeHabitAction` (action=`complete`) | `habits` (server-side) | `habits` |
| Podniesienie poziomu nawyku | `HabitCard` → `App.tsx` | `handleLevelUpHabit` (L4177) | CF `completeHabitAction` (action=`levelup`) | `habits` | `habits` |
| Zachowanie obecnego nawyku | `HabitCard` → `App.tsx` | `handleKeepCurrentHabit` (L4216) | CF `completeHabitAction` (action=`keep`) | `habits` | `habits` |

### 2d. Tryb skupienia (Pomodoro)

| Akcja | Komponent | Funkcja | Endpoint/CF | Kolekcje | Blok reguł |
|---|---|---|---|---|---|
| Start sesji skupienia | `PomodoroTimer` | wywołanie bezpośrednie | CF `startFocusSession` | `users/{uid}/focusSessions` | brak własnego bloku — patrz L7 w sekcji 4 |
| Koniec sesji skupienia | `PomodoroTimer` | wywołanie bezpośrednie | CF `endFocusSession` | `users/{uid}/focusSessions` | jw. |
| Odliczenie/przejście do `FocusModeScreen` | `Dashboard`→`FocusModeScreen`→`PomodoroTimer` | callbacki `onSuccess`/`onFail`/`onMinutes` | — (UI only, faktyczny zapis przez CF powyżej) | — | — |

### 2e. Duele (pojedynki)

| Akcja | Komponent | Funkcja | Endpoint/CF | Kolekcje | Blok reguł |
|---|---|---|---|---|---|
| Utworzenie pojedynku | `CreateDuelModal` | `handleCreateDuel` (L197) | CF `createDuel` | `duels`, `users` (odczyt listy znajomych) | `duels`, `users` |
| Lista pojedynków znajomych | `DuelsScreen` | wywołanie przy montowaniu | CF `getFriendsDuelsFeed` | `duels` (server-side agregacja) | `duels` |
| Akcje na pojedynku (akceptacja/odrzucenie/podniesienie stawki/ultimatum) | `DuelsScreen` | `callDuelAction` | CF `resolveDuelAction` | `duels` | `duels` |
| Zgłoszenie dnia w aktywnym pojedynku | `ActiveDuelScreen` | `callDuelDay` (L189) | CF `submitDuelDay` | `duels` | `duels` |
| Upload dowodu (zdjęcie/wideo) | `ActiveDuelScreen` | `handleFileChange` (L285) | Storage `uploadBytes`+`getDownloadURL` | Storage `duel-proofs/{userId}/` | `storage.rules: duel-proofs` |
| Suwak postępu dnia | `DuelsScreen` | `handleUpdateProgress` (L320) | `updateDoc` bezpośrednio (nie CF!) | `duels` | `duels` |
| Rozstrzygnięcie sporu przez admina | `AdminPanel` | `handleBanAndDelete` (L272) | CF `adminResolveDuel` | `duels`, `users`, `posts`, `reports` | wiele |

**Uwaga:** `handleUpdateProgress` w `DuelsScreen.tsx:320` jest jedynym miejscem, gdzie klient pisze bezpośrednio do `duels` przez `updateDoc`, podczas gdy wszystkie inne akcje na pojedynkach idą przez Cloud Functions. To wygląda na celowy wyjątek (suwak postępu = częsta, drobna aktualizacja), ale wart potwierdzenia w Fazie 2a, czy reguła `duels` dla tego pola jest równie rygorystyczna jak walidacja w CF.

### 2f. Społeczność (feed, komentarze, reakcje, znajomi)

| Akcja | Komponent | Funkcja | Endpoint/CF | Kolekcje | Blok reguł |
|---|---|---|---|---|---|
| Wczytanie feedu | `App.tsx` | `fetchFeedPage` (wywoływane w wielu miejscach, m.in. `handleRefreshCommunity` L1878) | `getDocs` (3 równoległe zapytania: public/own/audience) | `posts` | `posts` |
| Dodanie posta | `Community` → `App.tsx` | `handleAddPost` (L3736) | (deleguje niżej — patrz uwaga) | `posts`, `rate_limits` | `posts` |
| Reakcja na post | `Community` → `App.tsx` | `handleReactToPost` (L3487) | CF `awardReactionXp` | `posts` (serwer), `users/{uid}/private/badgeProgress/reactedPosts` | `posts` |
| Dodanie komentarza | `Community` → `App.tsx` | `handleAddComment` (L3582) | `updateDoc` (Tier 2, `arrayUnion`) bezpośrednio, NIE CF | `posts`, `rate_limits` | `posts` |
| Zmiana widoczności posta | `Community`/`ProfileView` → `App.tsx` | `handleTogglePostVisibility` (L3801) | `updateDoc` | `posts` | `posts` |
| Zgłoszenie posta | `Community` → `App.tsx` | `handleReportPost` (L3860) | `writeBatch` | `posts`, `reports`, `rate_limits` | `reports` |
| Wysłanie zaproszenia do znajomych | `Community`/`UserProfileModal` → `App.tsx` | `handleSendFriendRequest` (L3138) | `writeBatch` | `friend_requests`, `rate_limits`, `users` (odczyt) | `friend_requests` |
| Akceptacja zaproszenia | `App.tsx` | `handleAcceptFriendRequest` (L3222) | `updateDoc`+`deleteDoc` | `friend_requests` | `friend_requests` |
| Usunięcie znajomego | `App.tsx` | `handleRemoveFriend` (L3324) | `writeBatch` | `friend_requests` (i pole `friends` na `users`) | `friend_requests`, `users` |
| Zablokowanie użytkownika | `UserProfileModal` → `App.tsx` | `handleBlockUser` (L3402) | `blockService.ts` + `deleteDoc` (usuwa relację znajomych) | `blocked_users`, `friend_requests` | `blocked_users`, `friend_requests` |
| Odblokowanie | `UserProfileModal` → `App.tsx` | `handleUnblockUser` (L3441) | `blockService.ts` | `blocked_users` | `blocked_users` |
| Powiadomienia — oznacz przeczytane | `App.tsx` | `handleMarkNotificationRead`/`handleMarkAllNotificationsRead` | `updateDoc`/`writeBatch` | `notifications` | `notifications` |

**Sprawdzone ręcznie:** `handleAddPost` (L3736) i `handlePublishAutomaticReflectionPost` (L4257) nie pokazały operacji Firestore w automatycznym skanie, ale to fałszywy negatyw — obie wołają wspólny helper `createPost` (`App.tsx:3719`), który zapisuje przez `writeBatch` do `posts` (`batch.set(postRef, newPost)`) i `rate_limits` (stempel `lastPostAt`) atomowo. Brak błędu — usunięto z listy niezmapowanych miejsc (było L14).

### 2g. Ligi i rankingi

| Akcja | Komponent | Funkcja | Endpoint/CF | Kolekcje | Blok reguł |
|---|---|---|---|---|---|
| Wyświetlenie rankingu globalnego | `Leaderboard` | zapytania przy montowaniu | `getDocs`/`query` (4 miejsca: `Leaderboard.tsx:47,85,109,144` — prawdopodobnie warianty top/miesięczny/znajomi) | `users` | `users` |
| Wyświetlenie ligi tygodniowej | `LeagueScreen` | zapytanie przy montowaniu | `getDocs` | `users` (pole `league`) | `users` |
| Cykliczne przetworzenie lig | — (brak UI, scheduler) | — | CF `processWeeklyLeagues` (scheduled) | `users`, `league_runs` | `league_runs` — **brak własnego bloku, patrz sekcja 4** |

### 2h. Premium / subskrypcja

| Akcja | Komponent | Funkcja | Endpoint/CF | Kolekcje | Blok reguł |
|---|---|---|---|---|---|
| Anulowanie subskrypcji | `ProfileView` → `App.tsx` | `handleCancelSubscription` (L4368) | `POST /api/subscription/cancel` | — | — |
| Wznowienie | `ProfileView` → `App.tsx` | `handleResubscribe` (L4398) | (RevenueCat SDK, poza Firestore) | — | — |
| Webhook RevenueCat (serwer→serwer) | — | — | CF `revenueCatWebhook` (HTTP, bez UI) | `revenuecat_processed_events` | **brak własnego bloku, patrz sekcja 4** |
| Odświeżenie analizy AI (Premium) | `ProfileView` | `handleRefreshAI` (L590) | `POST /api/analytics/ai-insight` | `users/{uid}/private/pii.aiInsight` | `users/private/pii` |

### 2i. Panel administratora

| Akcja | Komponent | Funkcja | Endpoint/CF | Kolekcje | Blok reguł |
|---|---|---|---|---|---|
| Migracja PII (jednorazowa) | `AdminPanel` | `handleMigratePublicUserPii` (L78) | CF `migratePublicUserPii` | `users` | — |
| Ignorowanie zgłoszenia | `AdminPanel` | `handleIgnore` (L236) | `deleteDoc` | `reports` | `reports` |
| Usunięcie posta ze zgłoszenia | `AdminPanel` | `handleDeleteOnly` (L249) | `writeBatch` | `posts`, `reports` | `posts`, `reports` |
| Ban + usunięcie | `AdminPanel` | `handleBanAndDelete` (L272) | CF `banUser` + `writeBatch` | `users`, `posts`, `reports`, `duels` | wiele |
| Rozstrzygnięcie spornego pojedynku | `AdminPanel` | `handleAdminResolveDuel` | CF `adminResolveDuel` | `duels` | `duels` |

### 2j. Cykliczne zadania serwerowe (bez UI, dla kompletności)

| Zadanie | Funkcja | Trigger | Kolekcje |
|---|---|---|---|
| Przypomnienia o streaku | `sendStreakReminders` | scheduled | `users` |
| Sprzątanie starych danych | `cleanupOldOperationalData` | scheduled (co tydzień) | `league_runs`, `focusSessions`, `otp_verifications` |
| Powiadomienie o podniesieniu stawki | `onDuelStakeRaised` | Firestore trigger (`onUpdate` na `duels`) | `duels`, `notifications` |

---

## 3. Graf stanu w `App.tsx`

46 zmiennych stanu najwyższego poziomu (`useState` bezpośrednio w komponencie `App`). Pogrupowane funkcjonalnie:

| Grupa | Zmienne | Ustawiane przez | Czyszczone przy wylogowaniu (`handleLogout`, L4458)? | Czyszczone przy usunięciu konta (`handleDeleteAccount`, L4551)? |
|---|---|---|---|---|
| Sesja/ekran pre-auth | `isRegistered`, `showLogin`, `showForgotPassword`, `showOnboarding`, `currentSlide`, `showEmailVerify`, `tempUser`, `isEmailConfirmed`, `unconfirmedEmailToVerify` | różne handlery rejestracji/logowania | do zweryfikowania w Fazie 2b | do zweryfikowania |
| Nawigacja | `activeTab`, `profileInitialSubTab`, `communitySubTab`, `rankingSubTab` | `handleTabClick`, `handleNavigateToTab` | nie dotyczy (czysto UI) | nie dotyczy |
| Profil użytkownika | `user`, `goals`, `habits`, `reflections`, `stats` | ładowanie z Firestore po zalogowaniu | do zweryfikowania | do zweryfikowania |
| Wyzwania | `isGoldenDay`, `xpMultiplier`, `currentChallenge`, `drawnChallengesThisDay`, `history` | `generateNewChallenge`, `handleCompleteChallenge` | do zweryfikowania | do zweryfikowania |
| Feed/społeczność | `feedPosts`, `hasMoreFeed`, `isLoadingFeedMore`, `registeredUsers` | `fetchFeedPage` | do zweryfikowania | do zweryfikowania |
| Znajomi/blokady | `friendsList`, `sentRequests`, `receivedRequests`, `blockedUserIds` | handlery znajomych/blokad | **znane ryzyko — patrz sekcja 2 planu, wcześniej naprawione (#145), zweryfikować że nadal działa** | jw. |
| Premium | `premiumPlan`, `paymentPlan`, `dismissedPaywall`, `trialStartDate`, `_subscriptionStartDate`, `subscriptionCancelled`, `subscriptionEndDate` | RevenueCat + handlery subskrypcji | do zweryfikowania | do zweryfikowania |
| UI/preferencje | `theme` | `handleToggleTheme` | nie powinno (preferencja urządzenia, nie konta) | nie powinno |
| Powiadomienia | `notifications`, `showNotificationsModal`, `showNotificationConsent`, `userIdForConsent`, `pendingUserPrefs` | handlery powiadomień | do zweryfikowania | do zweryfikowania |
| Modale/UX pomocnicze | `showShareReflectionModal`, `reflectionText`, `lastFinishedChallenge`, `alertText`, `googleAuthErrorDetail`, `showGoogleMockSelection` | różne | nie dotyczy (efemeryczne) | nie dotyczy |
| Logowanie | `registeredAccounts`, `loginEmail`, `loginPassword`, `loginError`, `selectedProfileName` | ekran logowania | powinno się czyścić po wylogowaniu (dane logowania w polu) | nie dotyczy |

**To jest zadanie wprost dla Fazy 2b (punkt 7 planu — czyszczenie stanu przy wylogowaniu/usunięciu konta).** Mapa celowo NIE ocenia tu poprawności — tylko wskazuje, gdzie sprawdzić. `localStorage` jest też dotykany przez `handleLogout`/`handleDeleteAccount` (oba mają `localStorage.` w wykrytych operacjach) — trzeba sprawdzić, czy każdy klucz zapisany gdziekolwiek w aplikacji (`grep -rn "localStorage.setItem" src/`) ma odpowiednik czyszczący.

---

## 4. Lista miejsc, których nie udało się zmapować / wymagają uwagi

To są surowe sygnały ze statycznej analizy — część może się okazać fałszywymi negatywami skryptu, część to realne nowe leady. Każdy wymaga potwierdzenia w kolejnych fazach, **nie zgłaszać wprost jako ustalenie bez weryfikacji**.

### L13 — `posts/{postId}/comments` i `posts/{postId}/likes` — reguły bez klienta (NOWY LEAD)

`firestore.rules:886-895` ma pełne bloki `match /comments/{commentId}` i `match /likes/{userId}` pod `posts/{postId}`, z działającymi regułami read/create/delete. **Zero wystąpień** w `src/` — cały system komentarzy/reakcji działa przez pola tablicowe na samym dokumencie posta (`comments`, `commentsCount`, `commentAuthorIds` — patrz Tier 2 update w `firestore.rules:800-885`), nie przez te subkolekcje.

To wygląda na pozostałość sprzed migracji do modelu tablicowego (podobnie jak usunięty `timeline`, ale ten nigdy nie dostał analogicznego sprzątania/jawnego `deny`). **Kandydat do Fazy 5b**: czy te bloki reguł to martwy, nieszkodliwy kod (nikt nigdy tam nic nie zapisze, bo klient o nich nie wie) — czy realny wektor: dowolny podpisany użytkownik może dziś zapisać dokument w `posts/{cudzyPostId}/comments/{id}` z dowolną treścią (reguła `create` sprawdza tylko `authorId == request.auth.uid`, nic więcej), co nigdzie się nie wyświetli w UI, ale zaśmieca bazę i ominie wszystkie zabezpieczenia Tier 2 (limit 40 komentarzy, blokady, rate limit, sprawdzenie widoczności posta).

### L14 — `Leaderboard.tsx` ma 4 osobne zapytania do `users` (linie 47, 85, 109, 144)

Prawdopodobnie warianty rankingu (globalny/miesięczny/znajomi — zgodnie z zamkniętymi zadaniami #172-173 z poprzednich rund, które naprawiały dokładnie te zakładki). Do zweryfikowania w Fazie 2a, czy wszystkie 4 mają teraz poprawne `limit()` i indeksy (był to punkt zapalny w poprzednich rundach).

### L15 — `AdminPanel.tsx` ma DWIE zmienne `loading`/`actionInProgress` w różnych zakresach (linie 184-185 i 455-456)

To sugeruje dwa osobne pod-komponenty w tym samym pliku (widoczne też: `activeTab: "posts" | "duels"`, L70) — czyli plik zawiera de facto dwa niezależne panele. Nieistotne samo w sobie, ale ważne dla Fazy 1b: sprawdzać oba niezależnie, nie zakładać wspólnego stanu ładowania.

### L16 — kolekcje/podkolekcje bez własnego bloku `match` w `firestore.rules`

Potwierdzone z Fazy 0 (grep na `firestore.rules`), zgodnie z sekcją 6 planu (L7):

- `league_runs` — pisane przez `processWeeklyLeagues` (scheduled CF, Admin SDK) i czytane/kasowane przez `cleanupOldOperationalData`. Brak UI klienckiego.
- `revenuecat_processed_events` — pisane tylko przez `revenueCatWebhook` (HTTP webhook, Admin SDK). Brak UI klienckiego.
- `users/{uid}/focusSessions` — pisane tylko przez CF `startFocusSession`/`endFocusSession`. Klient nigdy nie pisze bezpośrednio (potwierdzone grepem, L998 wcześniejszej rundy audytu też to ustalił).
- `users/{uid}/history` — pisane tylko przez `completeChallenge`/`awardBadgeUnlocks` (Admin SDK).
- `users/{uid}/private/badgeProgress` (+ `reactedPosts` pod spodem) — pisane tylko przez `awardReactionXp`/`awardBadgeUnlocks`.

Wszystkie pięć wygląda na **celowo server-only** (Admin SDK omija reguły, więc brak bloku = tylko domyślny `deny` dla klienta, co jest poprawne, o ile nikt nigdy nie próbuje pisać tam z klienta — co powyższe grepy potwierdzają). Do **empirycznego** potwierdzenia w Fazie 5b (emulator + próba zapisu z tokenem klienckim), nie tylko lektury kodu.

### L17 — `users/{uid}/timeline` — SPROSTOWANIE do planu

Plan (`PLAN-RUNDA-10.md`, sekcja 1) wymieniał `timeline` jako "kolekcję bez bloku reguł, do zweryfikowania". To nieaktualne — `timeline` zostało **jawnie usunięte** wraz z testami potwierdzającymi `deny` nawet dla właściciela (`firestore.rules:735-745`, `tests/firestore.rules.test.ts:1582-1614`, odwołanie: „post-merge review finding #13"). **Nie traktować jako lead** — w pełni domknięte w poprzedniej rundzie.

### L18 — `dailyReviews` — mało zbadana kolekcja

`Dashboard.tsx:handleDailyReviewSubmit` (sprawdzone ręcznie: L408-457, nie L1957 jak sugerował automatyczny skrypt — jego granicznik "następny `const handle*`" nie znalazł kolejnego dopasowania blisko i sięgnął za daleko) zapisuje `setDoc({merge:true})` do `dailyReviews/{review-userId-data}`, a następnie woła `onAddXp("daily_review", ...)` → `handleAwardXp` (`App.tsx:2410`) → CF `awardRewardXp`. Komentarz w kodzie (L432-439) tłumaczy, że kolejność zapis-przed-XP jest celowa: `awardRewardXp` wymaga istnienia tego dokumentu jako dowodu zgłoszenia. To nowsza kolekcja (ma własny blok reguł, `firestore.rules:1274`) — słabo reprezentowana w historii poprzednich rund audytu (nie pojawia się w żadnym zamkniętym zadaniu #1-175). Kandydatka do dokładniejszego sprawdzenia w Fazie 1a/2b (czy jest w eksporcie RODO i usuwaniu konta — patrz plan, lead L4).

---

## 5. Zgodność liczb z planem

Zweryfikowano względem stanu repo na commit `5fb8717`:

- Cloud Functions: **24** (zgodnie z poprawioną wersją planu)
- Trasy API `server.ts`: **8**
- Bloki `match` w `firestore.rules`: **21** wliczając podkolekcje (`private/pii`, `posts/comments`, `posts/likes`)
- Wywołania `httpsCallable` z klienta: **19** unikalnych nazw CF (z 24 — pozostałe 5 to `onDuelStakeRaised`, `processWeeklyLeagues`, `revenueCatWebhook`, `sendStreakReminders`, `cleanupOldOperationalData`, żadne nie ma wywołania klienckiego, co się zgadza z ich charakterem: trigger/scheduled/webhook)
- Wywołania `fetch(getApiUrl(...))`: **7** z 8 tras (`/api/health` nie jest wołane z klienta — to endpoint healthcheck dla infrastruktury, nie dla aplikacji)

---

## Podsumowanie dla właściciela

Zmapowałem całą aplikację: **7 ekranów głównych + 3 ekrany pre-auth + ~10 modali**, **56 handlerów w `App.tsx`** i kilkanaście dodatkowych w komponentach ekranowych, wszystkie połączenia do **19 wywoływanych z klienta Cloud Functions**, **7 z 8 tras REST** i **~20 kolekcji Firestore**.

Największe zaskoczenie: w regułach Firestore wciąż istnieją w pełni sprawne bloki `posts/{id}/comments` i `posts/{id}/likes` jako osobne podkolekcje (L13) — ale cały system komentarzy i reakcji faktycznie działa przez pola na samym dokumencie posta. Te subkolekcje nie są używane przez żadną znaną ścieżkę w aplikacji, ale reguły wciąż pozwalają każdemu zalogowanemu użytkownikowi w nie pisać. To nie było jeszcze zgłoszone w żadnej z 9 poprzednich rund.

Drugie ustalenie (sprawdzone i zamknięte w tej samej sesji): dwie funkcje tworzenia posta (`handleAddPost`, `handlePublishAutomaticReflectionPost`) początkowo nie pokazały żadnej operacji zapisu w automatycznej analizie — po ręcznym sprawdzeniu potwierdziłem, że to tylko ślepy punkt skryptu: obie wołają wspólny helper `createPost`, który poprawnie zapisuje przez `writeBatch`. Nie ma tu błędu.

Wszystkie inne "znane niezmapowane kolekcje" z oryginalnego planu (poza jedną korektą — `timeline` jest już w pełni domknięte, nie trzeba go dalej badać) potwierdziły się jako rzeczywiście server-only, co jest zgodne z architekturą — ale wymaga jeszcze potwierdzenia empirycznego na emulatorze w Fazie 5b, nie tylko lektury kodu.
