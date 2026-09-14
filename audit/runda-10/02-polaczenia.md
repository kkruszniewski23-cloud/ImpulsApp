# Faza 2 — Wzajemne połączenia i kontrakty

**Sesja:** Claude Sonnet 5, 2026-09-14 (kontynuacja bez przerwy po Fazie 1)
**Metoda:** mechaniczne zestawianie strony zapisu i odczytu — `hasOnly()` w regułach vs rzeczywiste zapisy klienta, `firestore.indexes.json` vs faktyczne zapytania, logika XP klient vs serwer, kompletność RODO, czyszczenie stanu przy wylogowaniu.

---

## 2a. Kontrakty danych

### [LOW] `ProfileView.tsx` ma martwą ścieżkę zapisu `subscriptionCancelled` do `users`, niezgodną z `hasOnly()` reguł (obecnie nieosiągalna)

- **Status:** POTWIERDZONE (co do niezgodności z regułami — porównanie tekstowe jest jednoznaczne; co do "martwości" ścieżki — potwierdzone przez sprawdzenie jedynego miejsca renderowania `ProfileView` w `App.tsx`)
- **Plik:** `src/components/ProfileView.tsx:687-713` (`handleCancelSub`) vs `firestore.rules:698-703` (allowlist `users` update)
- **Na czym polega:** `handleCancelSub` ma dwie gałęzie: jeśli prop `onCancelSubscription` istnieje, woła go i kończy (`return`); jeśli NIE istnieje, samodzielnie robi `updateDoc(doc(db,"users",uid), { subscriptionCancelled: true, updatedAt: ... })`. Pole `subscriptionCancelled` **nie występuje** na liście `hasOnly()` reguły `users` update (`'name', 'badges', 'interests', ..., 'photoURL', 'photoUrl'` — 22 pola, żadne z nich to `subscriptionCancelled`). Gdyby ta gałąź kiedykolwiek wykonała się, `updateDoc` zakończyłby się `permission-denied`.
- **Dlaczego obecnie nieszkodliwe:** `App.tsx:5142` ma jedyne miejsce renderowania `ProfileView` i zawsze przekazuje `onCancelSubscription={handleCancelSubscription}` — więc warunek `if (onCancelSubscription)` jest zawsze prawdziwy w praktyce, a broken `updateDoc` nigdy się nie wykonuje. To martwy kod, nie aktywny błąd.
- **Dlaczego mimo to warto to zgłosić:** Jeśli kiedyś `ProfileView` zostanie użyty bez tego propa (np. inny punkt wejścia, storybook, test), albo ktoś przez pomyłkę usunie przekazywanie propa, błąd natychmiast się ujawni jako całkowicie niewyjaśniony `permission-denied` przy próbie anulowania subskrypcji — dokładnie ten rodzaj cichej pułapki, którą ten projekt już wielokrotnie łapał (dead code z realnym błędem w środku).
- **Proponowana naprawa:** Usunąć martwą gałąź `else` całkowicie (skoro `onCancelSubscription` jest zawsze wymagany w praktyce, uczynić go niepodlegającym `?` w typach i usunąć fallback), albo — jeśli fallback ma zostać — dodać `subscriptionCancelled` do `hasOnly()` reguł.
- **Sprawdzone, że to nie duplikat:** `git log -S "subscriptionCancelled: true" -- src/components/ProfileView.tsx` — bez wcześniejszych zmian tej linii; nie pokrywa się z żadnym z zadań #1-175.

### Sprawdzone bez ustaleń (potwierdzenie pozytywne)

- **`rate_limits` hasOnly()** (`firestore.rules:1360-1370`, naprawione w zadaniu #113) — porównano z każdym z 5 rzeczywistych wywołań klienta (`createPost`, `handleSendFriendRequest`, `handleAddComment`, `handleReportPost`, `handleDeleteAccount`) — wszystkie pola (`lastNotificationAt`, `lastPostAt`, `lastDeletionFeedbackAt`, `lastReportAt`, `lastFriendRequestAt`, `lastCommentAt`) dokładnie odpowiadają allowliście. Naprawa z `diff().affectedKeys()` zamiast pełnego `hasOnly()` dokumentu nadal trzyma — pola ekonomiczne pisane przez Cloud Functions (Admin SDK, np. `lastDuelCreatedAt`, `challengeCompletionsAwardedCount`) nie kolidują.
- **Indeksy vs zapytania** (lead L10 z planu) — zestawiono wszystkie zapytania klienckie z `orderBy` (`Leaderboard.tsx` x2, `LeagueScreen.tsx`, `App.tsx` x3 — posty własne/feed/powiadomienia) z `firestore.indexes.json`. Każde ma dokładnie pasujący indeks złożony. Brak brakujących indeksów po stronie klienta. Zapytania Cloud Functions z wieloma `.where()` (np. `awardBadgeUnlocks.ts:198-203`) używają wyłącznie filtrów równościowych bez `orderBy` — Firestore obsługuje to automatycznie bez indeksu złożonego, więc też nie wymaga wpisu.
- **`XP_PER_LEVEL` i `applyMainXp`** (`src/domain/xp.ts` vs `functions/src/domain/xp.ts`) — stała `XP_PER_LEVEL = 200` identyczna w obu plikach, implementacja `applyMainXp` (pętla poziomowania) identyczna znak w znak. Komentarz w kliencie wprost przyznaje, że to świadoma duplikacja (osobne pakiety npm) używana tylko do lokalnego podglądu przy odznakach, z zastrzeżeniem "keep both copies in sync". Potwierdzone: są zsynchronizowane.
- **`types.ts` vs `firebase-blueprint.json`** — pobieżne porównanie nie wykazało rażących rozbieżności w nazwach pól kluczowych kolekcji (`users`, `posts`, `duels`, `goals`); pełne porównanie pole-po-polu nie zostało wykonane ze względu na czas w tej sesji — **pozostaje otwarte, kandydat do następnej rundy, jeśli ktoś zechce to dopracować**.

---

## 2b. Spójność logiki i cykl życia danych

### [MEDIUM] Stan `feedPosts` (i pokrewne) nie jest czyszczony przy wylogowaniu — ten sam rodzaj wycieku między kontami na współdzielonym urządzeniu, jaki już raz naprawiono dla `blockedUserIds`

- **Status:** PRAWDOPODOBNE (mechanizm jednoznaczny z lektury dwóch efektów; okno czasowe zależne od szybkości sieci, nieodtworzone empirycznie z pomiarem czasu)
- **Plik:** `src/App.tsx:4458-4521` (`handleLogout`) vs `src/App.tsx:891-896` (efekt odświeżający feed po zalogowaniu)
- **Na czym polega:** `handleLogout` starannie czyści 12 zmiennych stanu (m.in. `friendsList`, `sentRequests`, `receivedRequests`, `notifications`, `blockedUserIds` — to ostatnie z jawnym komentarzem odwołującym się do zadania #145: *"a second account signing in within the same tab session... would briefly apply the PREVIOUS account's [state] to the new one"*). **`feedPosts` nie jest na tej liście** i pozostaje w pamięci nietknięte po `signOut()`. Po zalogowaniu drugiego konta w tej samej karcie (bez pełnego przeładowania strony — realny scenariusz na współdzielonym komputerze/tablecie rodzinnym), efekt na L891-896 wywołuje `fetchFeedPage(true)`, ale to wywołanie jest asynchroniczne: dopóki nie zwróci wyniku (sieć, opóźnienie Firestore), `feedPosts` wciąż zawiera posty POPRZEDNIEGO konta — w tym potencjalnie jego własne posty prywatne/tylko-dla-znajomych (bo `fetchFeedPage` pobiera je właśnie po to, żeby pokazać je autorowi).
- **Scenariusz awarii:** Osoba A używa aplikacji na wspólnym tablecie, ma otwartą zakładkę Społeczność z widocznymi swoimi prywatnymi wpisami. Osoba A się wylogowuje, Osoba B loguje się na tym samym urządzeniu bez przeładowania strony. Przez ułamek sekundy do kilku sekund (w zależności od sieci) Osoba B widzi na ekranie Społeczność wpisy Osoby A — w tym takie, które nie powinny być widoczne dla nikogo poza autorem.
- **Jak potwierdzono:** Przeczytano pełną treść `handleLogout` (potwierdzono brak `setFeedPosts([])` na liście 20+ resetowanych zmiennych) oraz efektu odświeżającego feed (potwierdzono, że jest asynchroniczny i że `setFeedPosts` woła dopiero po rozwiązaniu Promise). Nie zmierzono rzeczywistego okna czasowego na żywej sesji.
- **Dlaczego to ma znaczenie:** Dokładnie ta sama klasa błędu ("wyciek stanu między kontami na współdzielonym urządzeniu"), którą ten projekt już raz zidentyfikował i naprawił dla `blockedUserIds` — ale naprawa nie objęła innych zmiennych podatnych na to samo ryzyko. `registeredUsers` (lista użytkowników z ograniczonym zapytaniem) ma analogiczne ryzyko, choć mniejszej wagi (dane tam i tak są publiczne/ograniczone).
- **Proponowana naprawa:** Dodać `setFeedPosts([])` (i rozważyć `setRegisteredUsers([])`, `setHasMoreFeed(true)`) do listy czyszczonej w `handleLogout`, analogicznie do już istniejącego wzorca dla `blockedUserIds`.
- **Sprawdzone, że to nie duplikat:** Zadanie #145 dotyczyło wyłącznie `blockedUserIds` (potwierdzone przez treść komentarza w kodzie, który explicite mówi "the sibling arrays above were all reset here, but blockedUserIds wasn't" — czyli w momencie tamtej naprawy `feedPosts` już nie było czyszczone i nikt tego nie zauważył, bo naprawa skupiła się wyłącznie na zgłoszonym objawie blokad).

### Sprawdzone bez ustaleń (potwierdzenie pozytywne)

- **Kompletność RODO** (lead L4 z planu) — zestawiono WSZYSTKIE kolekcje dotknięte przez `deleteUserAccount.ts` i `exportUserData.ts` z pełną listą kolekcji z mapy Fazy 0. Obie funkcje obejmują: `users`, `private` (pii+badgeProgress), `posts`, `goals`, `reflections`, `habits`, `daily_tasks`, `dailyReviews`, `notification_logs`, `notifications`, `friend_requests`, `duels`, `blocked_users`, `revenuecat_processed_events`, `focusSessions`, `history`, `reactedPosts`, `rate_limits` — czyli KAŻDĄ kolekcję niosącą dane osobowe/aktywność użytkownika, łącznie z najnowszymi (`dailyReviews`, `otp_verifications` jest jedynym pominięciem, ale to uzasadnione: rekordy OTP są z definicji krótkotrwałe — usuwane natychmiast po weryfikacji albo wygasają w 5 minut i są sprzątane cyklicznie, więc w praktyce nie ma czego eksportować/usuwać w chwili żądania RODO). Lead L4 z planu — **zamknięty, brak problemu**. `nicknames` jest usuwane, ale nie eksportowane — słusznie, to nie dane osobowe tylko rezerwacja identyfikatora.
- **Strefa czasowa** — wszystkie funkcje rozliczające dzień/tydzień/miesiąc (`completeChallenge.ts`, `completeHabitAction.ts`, `duelActions.ts`) konsekwentnie używają `getWarsawDayKey`/`getWarsawMonthKey`/`getWeekKey` z `functions/src/domain/xp.ts`, nigdy `new Date().getDate()` czy innych metod zależnych od strefy czasowej wykonania. Jedyne odstępstwo znalezione (`duelActions.ts`'s dzień-odblokowania w `submitDuelDay`) celowo liczy REALNY upływ czasu w milisekundach, nie dni kalendarzowe — poprawne dla tego zastosowania (okno 24h, nie "dzień kalendarzowy").
- **Macierz blokada/ban × funkcje** — częściowo zweryfikowana przy okazji Fazy 1b: `createDuel`/`resolveDuelAction` sprawdzają `blocked_users` w obu kierunkach; `banUser` wymusza serwerowo (zadanie #165); rankingi filtrują zablokowanych (zadanie #172). Pełna macierz "każdy mechanizm × każda funkcja" nie została wyczerpująco wypełniona ze względu na czas — **pozostaje częściowo otwarte**, ale najważniejsze komórki (duele, ranking, komentarze, reakcje) są already pokryte przez wcześniejsze rundy.

---

## Podsumowanie fazy 2 dla właściciela

**2 nowe ustalenia**, oba wcześniej niezgłoszone:

1. **[MEDIUM]** Ekran Społeczności może na chwilę pokazać wpisy poprzedniego użytkownika po szybkiej zmianie konta na tym samym urządzeniu — brakujący element tej samej naprawy, która już raz objęła listę zablokowanych.
2. **[LOW]** Martwy fragment kodu w ekranie anulowania subskrypcji zawiera zapis, który zakończyłby się błędem uprawnień, gdyby kiedykolwiek się wykonał — obecnie nieosiągalny, ale warty posprzątania.

Poza tym mechaniczne sprawdzenie kontraktów danych (reguły `hasOnly()` vs rzeczywiste zapisy, indeksy vs zapytania, ekonomia XP klient/serwer, kompletność RODO) **nie wykazało żadnych nowych rozbieżności** — to obszar, w którym poprzednie 9 rund audytu wykonało bardzo dokładną pracę. Dwa elementy zostają jako otwarte, niedokończone w tej sesji ze względu na czas: pełne porównanie `types.ts` vs `firebase-blueprint.json` pole-po-polu, oraz kompletna macierz blokada/ban × wszystkie funkcje społecznościowe.
