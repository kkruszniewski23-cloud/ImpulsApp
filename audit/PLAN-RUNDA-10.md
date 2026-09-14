# Plan audytu — runda 10

**Wykonawca:** Claude Sonnet 5 (Claude Code)
**Autor planu:** Claude Opus 5, 2026-09-14
**Zakres:** funkcjonalność, wzajemne połączenia kodu, UX, UI, backdoory/bezpieczeństwo

---

## 0. Jak używać tego planu

Audyt jest podzielony na **9 sesji**. Każda sesja ma własny gotowy prompt startowy
(sekcja 7) i własny plik wynikowy. Nie próbuj zrobić wszystkiego w jednej sesji —
kodu jest ~42 000 linii i kontekst się skończy w połowie, zostawiając pracę
w połowie zrobioną.

**Kolejność ma znaczenie.** Faza 0 buduje mapę, z której korzystają wszystkie
kolejne fazy. Fazy 1–5 to zbieranie ustaleń (bez napraw). Faza 6 to naprawy.

**Zasada nadrzędna: audyt ≠ naprawa.** W fazach 0–5 **nie wprowadzasz zmian
w kodzie**. Zbierasz ustalenia do pliku. Naprawy idą dopiero w fazie 6, po tym
jak właściciel zaakceptuje listę. Powód: 9 poprzednich rund pokazało, że
naprawianie w trakcie szukania kończy się półzrobionymi zmianami i regresjami
(patrz zadania #113, #163 — obie regresje powstały z naprawy zrobionej w biegu).

---

## 1. Kontekst: czym jest ta aplikacja

**Impuls** — aplikacja mobilna (Capacitor: iOS + Android) i webowa do budowania
nawyków: codzienne wyzwania generowane przez AI, XP/poziomy, odznaki, ligi
tygodniowe, pojedynki (duele) między użytkownikami, feed społecznościowy,
tryb skupienia (Pomodoro), cele SMART, plan Premium (RevenueCat).

### Architektura — cztery warstwy, które muszą się zgadzać

| Warstwa | Gdzie | Rozmiar | Rola |
|---|---|---|---|
| Klient React | `src/` | 26 749 linii, 34 komponenty | UI + stan aplikacji |
| Serwer Express | `server.ts` | 1 436 linii | 8 tras API: Gemini, OTP e-mail, reset hasła, subskrypcje |
| Cloud Functions | `functions/src/` | 24 eksportowane funkcje | Autorytatywna logika: XP, duele, ligi, RODO |
| Reguły Firestore/Storage | `firestore.rules` (1 379 linii), `storage.rules` | 21 bloków `match` | Ostatnia linia obrony |

**Krytyczna właściwość:** te cztery warstwy opisują **ten sam model danych**
w czterech różnych miejscach. Każda rozbieżność między nimi to potencjalny błąd
— i to jest historycznie najbogatsze źródło błędów w tym projekcie (faza 2).

### Powierzchnia ataku (pełna lista)

**24 Cloud Functions** (`functions/src/index.ts`):
`onDuelStakeRaised`, `processWeeklyLeagues`, `revenueCatWebhook`,
`completeChallenge`, `createDuel`, `resolveDuelAction`, `submitDuelDay`,
`adminResolveDuel`, `awardReactionXp`, `awardRewardXp`, `completeHabitAction`,
`getFriendsDuelsFeed`, `activateRestDay`, `awardBadgeUnlocks`,
`startFocusSession`, `endFocusSession`, `migratePublicUserPii`,
`deleteUserAccount`, `exportUserData`, `sendStreakReminders`,
`checkNicknameAvailable`, `createSmartGoal`, `banUser`,
`cleanupOldOperationalData`

**8 tras API** (`server.ts`):
`GET /api/health`, `POST /api/challenge/generate`, `POST /api/analytics/ai-insight`,
`GET /api/feed`, `POST /api/subscription/cancel`, `POST /api/send-code`,
`POST /api/verify-code`, `POST /api/password-reset`

**21 bloków `match`** w `firestore.rules` — 18 kolekcji najwyższego poziomu + 3 podkolekcje (`users/private/pii`, `posts/comments`, `posts/likes`):
`nicknames`, `users` (+ podkolekcja `private/pii`), `posts` (+ `comments`, `likes`),
`goals`, `reflections`, `notifications`, `reports`, `friend_requests`,
`blocked_users`, `hashed_phones`, `deletions_feedback`, `daily_tasks`, `habits`,
`notification_logs`, `duels`, `dailyReviews`, `otp_verifications`, `rate_limits`

**Kolekcje używane w kodzie, ale BEZ własnego bloku `match` w regułach**
(polegają na domyślnym deny — do zweryfikowania w fazie 5):
`league_runs`, `revenuecat_processed_events`, oraz podkolekcje `users/{uid}/`:
`focusSessions`, `history`, `badgeProgress`, `reactedPosts`, `timeline`

**4 ścieżki Storage:** `post_images/`, `avatars/{userId}/`, `duel-proofs/{userId}/`,
`users/{userId}/`

---

## 2. Co już zostało zrobione (NIE audytuj tego od zera)

Za aplikacją stoi **9 rund audytu i 175 zamkniętych zadań**. Kod jest gęsto
okomentowany odwołaniami do poprzednich ustaleń (`// audit D14`,
`// audit finding #25`, `// independent review, 5th audit round`).

**Obowiązkowa zasada przed zgłoszeniem czegokolwiek:**

1. `grep` w okolicy podejrzanego miejsca — czy jest komentarz `audit`
   tłumaczący, że tak ma być?
2. `git log -S "<fragment kodu>" --oneline` — czy to było już raz naprawiane?
3. Jeśli tak — **nie zgłaszaj tego ponownie**, chyba że masz konkretny dowód,
   że naprawa nie działa. Wtedy zgłoś to jako **regresję** z odwołaniem do
   commita, który miał to naprawić.

### Rzeczy, które wyglądają jak błąd, ale są świadomą decyzją

Nie zgłaszaj ich. Jeśli uważasz, że któraś jest jednak zła — zgłoś jako
osobną kategorię „decyzja do rewizji", nie jako błąd.

| Rzecz | Dlaczego jest celowo |
|---|---|
| Liczniki rate-limit w `server.ts` to zwykłe `Map` w pamięci procesu | Udokumentowane ograniczenie single-instance; ryzyko oszacowane jako niskie (README, sekcja „Deploying server.ts") |
| `/api/challenge/generate` nie ma fallbacku i zwraca 503 bez internetu | Świadoma decyzja produktowa z 2026-09-11 — każde wyzwanie ma być od AI |
| Bloki `allow read, write: if false` dla kolekcji obsługiwanych tylko przez Admin SDK | Defense-in-depth/dokumentacja; Admin SDK i tak omija reguły |
| Podgląd XP na kliencie różni się od wyniku serwera | Klient pokazuje podgląd, serwer jest autorytetem — celowe rozdzielenie |
| Duplikacja helperów strefy Europe/Warsaw (`src/domain/xp.ts` i `functions/src/domain/xp.ts`) | Klient i funkcje to osobne pakiety npm, nie współdzielą kodu |

---

## 3. Zasady prowadzenia audytu (obowiązkowe)

### 3.1. Weryfikacja empiryczna, nie spekulacja

To jest ustalona praktyka w tym projekcie i najważniejsza zasada tego planu.
**Nie zgłaszasz ustalenia, którego nie potwierdziłeś.** Typecheck i przeczytanie
kodu to za mało.

Masz do dyspozycji:

```bash
# emulatory Firestore + Storage (+ auth, jeśli dopiszesz port do firebase.json)
firebase emulators:start --only firestore,storage

# serwer dev pod emulatory
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 \
FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 \
GCLOUD_PROJECT=crypto-cirrus-ncf5x npx tsx server.ts

# prawdziwy token użytkownika testowego z emulatora Auth
curl -X POST "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key" \
  -H "Content-Type: application/json" \
  -d '{"email":"test@example.com","password":"TestPass123!","returnSecureToken":true}'
```

Chromium i Playwright są preinstalowane (`PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers`)
— **nie uruchamiaj `playwright install`**. Do faz UI/UX uruchamiasz aplikację
i **patrzysz na nią**, nie czytasz CSS-a.

Jeśli emulator Auth jest potrzebny, a nie ma go w `firebase.json` — dopisz
`"auth": { "port": 9099 }` do sekcji `emulators`, **a po testach cofnij tę
zmianę** (`git checkout -- firebase.json`). To zmiana tylko na czas testu.

Każde ustalenie oznacz jednym z:
- **POTWIERDZONE** — odtworzone empirycznie, opisz jak
- **PRAWDOPODOBNE** — wynika jednoznacznie z lektury kodu, ale nie odtworzone
  (napisz, czego zabrakło do odtworzenia)

Ustalenia „PRAWDOPODOBNE" są dopuszczalne, ale muszą być tak oznaczone.
Ustalenia bez żadnego z tych znaczników są nieważne.

### 3.2. Skala ważności

| Poziom | Znaczenie | Przykład z historii projektu |
|---|---|---|
| **KRYTYCZNY** | Utrata/wyciek danych, obejście płatności, cudze konto, funkcja całkowicie niedziałająca dla wszystkich | `hasOnly()` bez `commentAuthorIds` — autor nie mógł edytować własnego posta |
| **HIGH** | Poważna funkcja zepsuta dla części użytkowników, exploit ekonomii XP, zablokowanie użytkownika w martwym stanie | Nieskończona pętla odczytów przy usuniętym koncie przeciwnika |
| **MEDIUM** | Błąd zauważalny, ale z obejściem; niespójność danych; UX wprowadzający w błąd | Ranking ignorował blokady i bany |
| **LOW** | Kosmetyka, martwy kod, dług techniczny | Nieużywany stan `isTestMode` |

### 3.3. Format każdego ustalenia

```markdown
### [POZIOM] Krótki tytuł po polsku

- **Status:** POTWIERDZONE / PRAWDOPODOBNE
- **Plik:** `ścieżka/do/pliku.ts:123`
- **Na czym polega:** 1–3 zdania.
- **Scenariusz awarii:** Konkretnie: użytkownik robi X → dzieje się Y → skutek Z.
  Nie „może wystąpić problem", tylko konkretne wejście i konkretny zły wynik.
- **Jak potwierdzono:** polecenie / kroki / odpowiedź HTTP. Dla PRAWDOPODOBNE:
  czego zabrakło.
- **Dlaczego to ma znaczenie:** wpływ na użytkownika lub biznes.
- **Proponowana naprawa:** 1–3 zdania, bez pisania kodu na tym etapie.
- **Sprawdzone, że to nie duplikat:** wynik `grep`/`git log`.
```

### 3.4. Czego NIE robić

- **Nie refaktoryzuj.** `App.tsx` ma 5 584 linie i to nie jest przedmiotem audytu.
  Nie proponuj rozbicia go na moduły.
- **Nie dopisuj funkcji.** Brak funkcji ≠ błąd, chyba że coś w UI ją obiecuje.
- **Nie zgłaszaj „brak testów" jako ustalenia** samo w sobie. Zgłaszaj błędy;
  brak pokrycia testami wymieniaj tylko przy konkretnym błędzie, który test
  by złapał.
- **Nie zgłaszaj rzeczy z sekcji 2.**
- **Nie commituj w fazach 0–5.** Wyjątek: plik z ustaleniami.

---

## 4. Fazy audytu

### Faza 0 — Mapa aplikacji (1 sesja)

**Cel:** zbudować dokument, z którego korzystają wszystkie kolejne fazy. Bez tego
każda następna faza marnuje pół kontekstu na ponowne odkrywanie struktury.

**Wynik:** `audit/runda-10/00-mapa.md`

Zawartość:

1. **Inwentarz funkcji użytkownika** — lista wszystkich ekranów i akcji, jakie
   użytkownik może wykonać. Źródło: nawigacja w `App.tsx` + komponenty.
   Format: `Nazwa funkcji | Komponent wejściowy | Co użytkownik może zrobić`

2. **Tabela przepływów** — dla każdej akcji użytkownika jeden wiersz:

   | Akcja | Komponent | Funkcja klienta | Endpoint/CF | Kolekcje | Blok reguł |
   |---|---|---|---|---|---|

   To jest najważniejszy artefakt całego audytu. Fazy 1, 2 i 5 czytają go zamiast
   kodu.

3. **Graf stanu w `App.tsx`** — jakie stany globalne istnieją (`user`, `stats`,
   `currentChallenge`, `drawnChallengesThisDay`, `blockedUserIds`, ...), kto je
   ustawia i kto je czyści przy wylogowaniu/usunięciu konta.

4. **Lista miejsc, których nie udało się zmapować** — martwy kod, funkcje bez
   wywołań, komponenty bez importu. To wejście do fazy 5.

---

### Faza 1 — Funkcjonalność (2 sesje)

**Cel:** czy każda funkcja faktycznie działa od początku do końca.

**Wynik:** `audit/runda-10/01-funkcjonalnosc.md`

Podział na sesje:
- **1a:** rejestracja/logowanie, onboarding, wyzwania, nawyki, cele, tryb skupienia
- **1b:** duele, ligi, feed społecznościowy, znajomi, blokowanie, profil, Premium, panel admina

Dla każdej funkcji z mapy odpowiedz na cztery pytania:

1. **Czy pełna ścieżka istnieje?** Przycisk → handler → zapis → odczyt → UI się
   odświeża. Szukaj ścieżek urwanych w połowie (historycznie: przycisk
   „Udostępnij" pokazywał sukces i nie robił nic).
2. **Co się dzieje, gdy się nie uda?** Serwer zwraca błąd, brak sieci, brak
   uprawnień. Czy użytkownik widzi prawdę? Historycznie największa klasa błędów
   w tym projekcie: **fałszywy sukces** — UI mówi „gotowe", a serwer odrzucił
   operację.
3. **Czy stan lokalny zgadza się z serwerem po operacji?** Szczególnie: XP,
   streak, liczniki dzienne, listy znajomych/zablokowanych.
4. **Czy da się doprowadzić do stanu bez wyjścia?** Duel bez możliwości
   zakończenia, wyzwanie, którego nie da się ani ukończyć, ani porzucić,
   modal bez przycisku zamknięcia.

**Szczególnie sprawdź (świeże zmiany, najmniej przetestowane):**
- Nowa ścieżka rejestracji z rollbackiem konta Auth (`registerUserInFirebase`
  w `App.tsx`) — co się dzieje, gdy rezerwacja pseudonimu się nie powiedzie
- OTP na Firestore (`otp_verifications`) — wygaśnięcie, limit prób, cooldown,
  ponowne wysłanie
- Onboarding nowego użytkownika, gdy `/api/challenge/generate` zwróci 503
  (`App.tsx:2221`) — czy nowy użytkownik zostaje bez wyzwania i bez informacji?

---

### Faza 2 — Wzajemne połączenia i kontrakty (2 sesje)

**To najbogatsza w błędy faza w tym projekcie.** Cztery warstwy opisują ten sam
model danych; po 9 rundach łatania przez różne sesje rozjazdy są nieuniknione.

**Wynik:** `audit/runda-10/02-polaczenia.md`

To faza **mechaniczna** — buduj tabele, nie czytaj kodu „na wyczucie".

**2a — Kontrakty danych:**

1. **`hasOnly()` vs rzeczywistość.** Dla każdego bloku `match` w
   `firestore.rules`: wypisz allowlistę pól, potem wygrepuj wszystkie miejsca
   w `src/` i `functions/src/`, które piszą do tej kolekcji, i wypisz pola,
   które faktycznie zapisują. Każda różnica to ustalenie.
   **Ta klasa błędów wywołała już dwie regresje KRYTYCZNE (#113, #163)** —
   potraktuj ją najpoważniej.
2. **`types.ts` vs `firebase-blueprint.json` vs rzeczywiste zapisy.** Trzy opisy
   schematu. Znajdź pola, które istnieją w jednym, a nie ma ich w pozostałych.
3. **Argumenty callable functions.** Co klient wysyła w `httpsCallable(...)({...})`
   vs co funkcja odczytuje z `request.data`. Literówki w nazwach pól tu nie
   wychodzą w typecheck.
4. **Indeksy vs zapytania.** Każde zapytanie z `where` + `orderBy` lub wieloma
   `where` wymaga wpisu w `firestore.indexes.json`. Historycznie: 2 błędy
   z brakującym indeksem. Wypisz wszystkie zapytania i porównaj.

**2b — Spójność logiki i cyklu życia danych:**

5. **Ekonomia XP.** `src/domain/xp.ts` (podgląd na kliencie) vs
   `functions/src/domain/xp.ts` (autorytet). Progi poziomów, mnożniki, limity.
   Czy użytkownik widzi inną liczbę, niż dostaje?
6. **RODO — kompletność.** Weź **pełną listę kolekcji z sekcji 1** i sprawdź,
   czy każda jest obsłużona w `deleteUserAccount.ts` **i** `exportUserData.ts`.
   Każda nowa kolekcja musi trafić do obu. Podejrzani kandydaci:
   `dailyReviews`, `daily_tasks`, `notification_logs`, `otp_verifications`,
   `focusSessions`, `history`, `badgeProgress`, `reactedPosts`.
7. **Czyszczenie stanu przy wylogowaniu i usunięciu konta.** Z grafu stanu
   z fazy 0: czy każdy stan globalny jest czyszczony? Czy `localStorage` jest
   czyszczony? (Historycznie: `blockedUserIds` zostawało po wylogowaniu.)
8. **Strefa czasowa.** Wszystko rozliczane dziennie/tygodniowo musi używać
   Europe/Warsaw, nie czasu urządzenia. Wygrepuj `new Date()`, `setDate`,
   `getDay`, `toISOString().slice(0,10)` i sprawdź każde wystąpienie
   w kontekście rozliczeń.
9. **Wzajemne wykluczenia.** Blokada użytkownika vs: duele, feed, komentarze,
   reakcje, rankingi, znajomi, powiadomienia. Ban vs te same. Każda para
   „mechanizm × funkcja" to komórka macierzy — wypełnij ją.

---

### Faza 3 — UX (1 sesja)

**Wynik:** `audit/runda-10/03-ux.md`

**Uruchom aplikację i przejdź ją jako użytkownik.** Nie audytuj UX z lektury kodu.

1. **Stany błędu, ładowania i pustki.** Każdy ekran w trzech stanach: ładowanie,
   pusto (nowy użytkownik, zero znajomych, zero postów), błąd. Ekran bez stanu
   pustego to ustalenie.
2. **Brak internetu.** Od 2026-09-11 wyzwania wymagają AI. Przejdź całą
   aplikację offline: co się psuje, czy komunikaty są zrozumiałe, czy użytkownik
   wie, co zrobić. **Szczególnie: pierwszy dzień nowego użytkownika bez sieci.**
3. **Uczciwość komunikatów.** Czy aplikacja obiecuje coś, czego nie robi?
   (Historycznie: fałszywy sukces zgłoszenia posta, FAQ sprzeczne z paywallem,
   „prywatność" realizowana rozmyciem CSS.) Czy paywall mówi prawdę o tym, co
   daje Premium?
4. **Akcje nieodwracalne.** Usunięcie konta, usunięcie posta, zablokowanie,
   porzucenie duela — czy jest potwierdzenie i czy opisuje realne konsekwencje?
5. **Limity i liczniki.** 3 losowania dziennie, limit celów w planie darmowym,
   limity XP. Czy użytkownik wie, ile mu zostało, **zanim** kliknie? Czy
   nieudana próba zużywa limit?
6. **Onboarding i walkthrough.** Czy da się go pominąć? Czy wraca po
   ponownym zalogowaniu? Czy da się w nim utknąć?
7. **Język polski.** Literówki, niespójna terminologia (ten sam obiekt nazwany
   różnie na dwóch ekranach), nieprzetłumaczone komunikaty błędów z Firebase,
   zwroty do użytkownika raz per „ty", raz bezosobowo.

---

### Faza 4 — UI (1 sesja)

**Wynik:** `audit/runda-10/04-ui.md` + zrzuty ekranu w `audit/runda-10/screens/`

**Ta faza wymaga zrzutów ekranu.** Ustalenie UI bez zrzutu jest nieważne.

1. **Szerokość telefonu.** To aplikacja mobilna — audytuj przy 390×844 (iPhone)
   i 360×800 (typowy Android). Przewijanie w poziomie, ucięte teksty, przyciski
   poza ekranem.
2. **Bezpieczne obszary (safe areas).** Capacitor: notch u góry, pasek
   gestów u dołu. Czy coś wchodzi pod nie?
3. **Treści skrajne.** Bardzo długi pseudonim, bardzo długi tytuł celu, 4-cyfrowe
   liczby XP, awatar, który się nie załadował, użytkownik z 0 i z 999 dni streaka.
   To jest najczęstsza przyczyna rozjeżdżonego layoutu.
4. **Cele dotykowe.** Minimum 44×44 px (wytyczne Apple). Zmierz na zrzutach
   te najmniejsze — ikony, przyciski zamknięcia modali.
5. **Dostępność.** `npm run lint` zawiera już `eslint-plugin-jsx-a11y` —
   przejrzyj jego ostrzeżenia. Dodatkowo: kontrast tekstu, opisy obrazków,
   czy da się obsłużyć klawiaturą.
6. **Spójność wizualna.** Czy przyciski tej samej rangi wyglądają tak samo na
   różnych ekranach? Odstępy, zaokrąglenia, kolory statusów (sukces/błąd).
7. **Wydajność wizualna.** Feed z wieloma postami, animacje, obrazki base64
   w dokumentach postów (limit 1 MiB na dokument) — czy coś się zacina.

---

### Faza 5 — Backdoory i bezpieczeństwo (2 sesje)

**Wynik:** `audit/runda-10/05-bezpieczenstwo.md`

„Backdoor" rozumiemy szeroko: **każda ścieżka dostępu, która omija normalną
kontrolę** — celowa czy przypadkowa.

**5a — Ukryte i uprzywilejowane ścieżki:**

1. **Tryby deweloperskie w produkcji.** Najważniejszy punkt tej fazy.
   `server.ts` ma gałąź „sandbox", która **zwraca kod OTP wprost w odpowiedzi
   HTTP** (`server.ts:910`), gdy nie ma skonfigurowanego dostawcy e-mail.
   Jest osłonięta `isProductionEnv()` — **zweryfikuj tę osłonę empirycznie**,
   uruchamiając serwer z `NODE_ENV=production` bez `RESEND_API_KEY` i bez
   `SMTP_HOST`, i sprawdzając, czy kod wycieka. Przeszukaj cały kod pod kątem
   innych takich gałęzi: `NODE_ENV`, `isProductionEnv`, `__DEV__`, `debug`,
   `test`, `mock`, `bypass`, `skip`.
2. **Ścieżki administracyjne.** `src/utils/adminAccess.ts`, `isAdmin()`
   i `isAdminUser()` w regułach, `AdminPanel.tsx`, oraz funkcje `banUser`,
   `adminResolveDuel`, `migratePublicUserPii`. Pytania: kto dokładnie jest
   adminem, skąd to wiadomo, czy da się to podrobić, czy wymagane jest
   `email_verified`, czy lista adminów jest w jednym miejscu.
3. **Zaufanie do danych od klienta.** Każda callable function: czy używa
   `request.auth.uid`, czy `uid` z ciała żądania? Każde miejsce z drugim
   wariantem to potencjalne IDOR.
4. **Endpointy bez uwierzytelnienia.** `GET /api/feed` nie ma `requireAuth`
   i zwraca tablicę `feedPosts`, która wygląda na martwą pozostałość po
   wersji demo (`server.ts:555`). Ustal, czy jest martwa — jeśli tak, do
   usunięcia; jeśli nie, do zabezpieczenia.
5. **Webhooki.** `revenueCatWebhook` — czy weryfikuje podpis/sekret nadawcy?
   Czy da się podrobić zdarzenie i nadać sobie Premium? Czy zdarzenia są
   idempotentne (`revenuecat_processed_events`)?

**5b — Reguły, sekrety, zależności:**

6. **Reguły Firestore — przegląd systematyczny.** Dla każdego z 21 bloków
   `match`: kto może czytać, kto pisać, jakie warunki. Szukaj: `if true`,
   warunków tylko na `request.auth != null` bez sprawdzenia właściciela,
   `list` bez limitu, `get()` na nieistniejącym dokumencie.
7. **Kolekcje bez bloku reguł.** Lista z sekcji 1 (`league_runs`,
   `revenuecat_processed_events`, podkolekcje `focusSessions`, `history`,
   `badgeProgress`, `reactedPosts`, `timeline`). Dla każdej **potwierdź
   empirycznie** przez emulator, że klient nie ma do niej dostępu.
8. **Storage.** 4 ścieżki — czy da się wgrać plik w cudzym katalogu, czy są
   limity rozmiaru i typu, czy `duel-proofs` są czytelne tylko dla stron duela.
9. **Sekrety w repozytorium.** `.gitleaks.toml` istnieje — uruchom skan.
   Dodatkowo ręcznie: klucze API, hasła, tokeny w kodzie i w historii gita.
   Sprawdź też, czy klucze klienta Firebase (`src/firebase.ts`) są tylko tymi,
   które i tak są publiczne.
10. **Zależności.** `npm audit` w katalogu głównym i w `functions/`. Zgłaszaj
    tylko podatności realnie osiągalne w tej aplikacji — nie surową listę CVE.
11. **Nagłówki i CORS.** Konfiguracja `helmet`, allowlista origin (`server.ts:127`),
    czy `localhost` jest dopuszczony tylko poza produkcją.

---

### Faza 6 — Naprawy (1+ sesja)

Dopiero po akceptacji listy przez właściciela.

1. Zbierz wszystkie ustalenia w jedną listę posortowaną: KRYTYCZNY → HIGH →
   MEDIUM → LOW.
2. Przedstaw ją właścicielowi **po polsku, bez żargonu**, z oszacowaniem
   ryzyka naprawy. Poczekaj na decyzję, co naprawiać.
3. Naprawiaj **partiami tematycznymi** (np. wszystkie ustalenia z reguł naraz),
   nie wszystko naraz. Po każdej partii: pełna weryfikacja (sekcja 5) + commit.
4. Do każdej naprawy dopisz test, jeśli błąd był testowalny — szczególnie
   w `tests/firestore.rules.test.ts` i `functions/src/*.integration.test.ts`.
5. **Uwaga na regresje.** Dwie regresje KRYTYCZNE w historii tego projektu
   powstały z napraw reguł. Po każdej zmianie w `firestore.rules` uruchom
   **pełny** `npm run test:rules`, nie pojedynczy test.

---

## 5. Weryfikacja przed każdym commitem (obowiązkowa)

```bash
npx tsc --noEmit                       # typecheck głównego projektu
npm run lint                           # eslint (zawiera jsx-a11y)
npm run test:unit                      # 58 testów jednostkowych
npm run test:rules                     # 232 testy reguł Firestore/Storage
npm run test:functions                 # 167 testów integracyjnych Cloud Functions
npm run build                          # Vite + esbuild
cd functions && npm run build          # tsc Cloud Functions
```

Wszystkie muszą przejść. Jeśli któryś test nie przechodzi z powodu
niezwiązanego z twoją zmianą — napisz to wprost, nie ukrywaj.

**Sprzątanie:** jeśli uruchamiałeś emulatory lub serwer dev — ubij procesy po
sobie (łącznie z procesem `java` emulatora Firestore, który przeżywa ubicie
procesu nadrzędnego `node`). Jeśli modyfikowałeś `firebase.json` na czas testu
— cofnij.

**Commit:** gałąź `main`, wiadomość po polsku, wyjaśniająca *dlaczego*, nie
tylko *co*. Stopkę atrybucji weź z komunikatu systemowego swojej sesji (będzie
wskazywać model, na którym faktycznie pracujesz).

---

## 6. Znane leady — konkretne miejsca do sprawdzenia

Lista wyjściowa, nie wyczerpująca. Zebrana przy tworzeniu planu.

| # | Miejsce | Podejrzenie | Faza |
|---|---|---|---|
| L1 | `server.ts:910` gałąź „sandbox" | Zwraca kod OTP w odpowiedzi HTTP; osłona `isProductionEnv()` niezweryfikowana empirycznie | 5a |
| L2 | `server.ts:555` `GET /api/feed` | Bez `requireAuth`, zwraca pustą tablicę w pamięci — prawdopodobnie martwy kod z wersji demo | 5a |
| L3 | `App.tsx:2221` onboarding | Nowy użytkownik przy błędzie AI może zostać bez pierwszego wyzwania | 1a, 3 |
| L4 | `deleteUserAccount.ts` / `exportUserData.ts` | Nowe kolekcje (`otp_verifications`, `dailyReviews`, `daily_tasks`, `notification_logs`) mogły nie zostać dodane | 2b |
| L5 | Wszystkie `hasOnly()` w `firestore.rules` | Klasa błędów odpowiedzialna za 2 regresje KRYTYCZNE | 2a |
| L6 | `revenueCatWebhook.ts` | Weryfikacja podpisu nadawcy i idempotencja | 5a |
| L7 | Kolekcje bez bloku `match` | `league_runs`, `revenuecat_processed_events`, `focusSessions`, `history`, `badgeProgress`, `reactedPosts`, `timeline` | 5b |
| L8 | `duelActions.ts` (831 linii) + `ActiveDuelScreen.tsx` (940 linii) | Najbardziej złożona maszyna stanów w aplikacji — stany nieosiągalne i bez wyjścia | 1b |
| L9 | `App.tsx` (5 584 linie) | Rozjazd stanu globalnego między funkcjami; czyszczenie przy wylogowaniu | 2b |
| L10 | `firestore.indexes.json` | Zapytania dodane w ostatnich rundach mogły nie dostać indeksów | 2a |
| L11 | `adminAccess.ts` + `isAdmin()` w regułach | Dwa źródła prawdy o tym, kto jest adminem | 5a |
| L12 | `PomodoroTimer.tsx` (1 128 linii) + `focusSessions.ts` | Stan licznika vs sesja na serwerze przy zamknięciu aplikacji | 1a |

---

## 7. Gotowe prompty startowe

Wklej jeden na sesję. Każdy jest samodzielny — zakłada, że sesja nic nie wie.

---

**Sesja 1 (Faza 0 — mapa):**

> Przeczytaj `audit/PLAN-RUNDA-10.md` w tym repozytorium i wykonaj **Fazę 0**.
> Zbuduj mapę aplikacji zgodnie z opisem i zapisz ją w `audit/runda-10/00-mapa.md`.
> Nie zmieniaj żadnego innego pliku. Nie naprawiaj niczego. Na koniec zacommituj
> i wypchnij sam plik z mapą, a w odpowiedzi napisz mi po polsku podsumowanie:
> ile funkcji znalazłeś i co cię zaskoczyło.

---

**Sesja 2 (Faza 1a) / Sesja 3 (Faza 1b):**

> Przeczytaj `audit/PLAN-RUNDA-10.md` oraz `audit/runda-10/00-mapa.md`.
> Wykonaj **Fazę 1a** (rejestracja/logowanie, onboarding, wyzwania, nawyki, cele,
> tryb skupienia). [dla sesji 3: **Fazę 1b** — duele, ligi, feed, znajomi,
> blokowanie, profil, Premium, panel admina]
> Obowiązuje sekcja 3 planu: weryfikacja empiryczna, oznaczanie POTWIERDZONE/
> PRAWDOPODOBNE, sprawdzenie czy to nie duplikat z poprzednich rund.
> **Nie naprawiaj niczego.** Zapisz ustalenia w
> `audit/runda-10/01-funkcjonalnosc.md` (dopisuj, nie nadpisuj).
> Na koniec podsumuj mi po polsku: ile ustaleń, w tym ile KRYTYCZNYCH i HIGH.

---

**Sesja 4 (Faza 2a) / Sesja 5 (Faza 2b):**

> Przeczytaj `audit/PLAN-RUNDA-10.md` oraz `audit/runda-10/00-mapa.md`.
> Wykonaj **Fazę 2a** (kontrakty danych: hasOnly vs rzeczywiste zapisy, types.ts
> vs blueprint, argumenty callable, indeksy vs zapytania).
> [dla sesji 5: **Fazę 2b** — ekonomia XP, kompletność RODO, czyszczenie stanu,
> strefa czasowa, macierz blokada/ban × funkcje]
> To faza mechaniczna — buduj tabele porównawcze, nie czytaj kodu „na wyczucie".
> Obowiązuje sekcja 3 planu. **Nie naprawiaj niczego.**
> Zapisz w `audit/runda-10/02-polaczenia.md`. Podsumuj po polsku.

---

**Sesja 6 (Faza 3 — UX):**

> Przeczytaj `audit/PLAN-RUNDA-10.md`. Wykonaj **Fazę 3 (UX)**.
> **Uruchom aplikację** (Chromium i Playwright są preinstalowane, nie instaluj
> ich ponownie) i przejdź ją jako użytkownik — nie audytuj UX z lektury kodu.
> Sprawdź szczególnie zachowanie bez internetu, bo od 2026-09-11 generowanie
> wyzwań wymaga AI i nie ma trybu offline.
> Obowiązuje sekcja 3 planu. **Nie naprawiaj niczego.**
> Zapisz w `audit/runda-10/03-ux.md`. Podsumuj po polsku.

---

**Sesja 7 (Faza 4 — UI):**

> Przeczytaj `audit/PLAN-RUNDA-10.md`. Wykonaj **Fazę 4 (UI)**.
> Uruchom aplikację i **zrób zrzuty ekranu** przy 390×844 i 360×800 — ustalenie
> UI bez zrzutu jest nieważne. Zrzuty zapisz w `audit/runda-10/screens/`.
> Sprawdź szczególnie treści skrajne: bardzo długi pseudonim, długi tytuł celu,
> 4-cyfrowe XP, brakujący awatar.
> Obowiązuje sekcja 3 planu. **Nie naprawiaj niczego.**
> Zapisz w `audit/runda-10/04-ui.md`. Podsumuj po polsku.

---

**Sesja 8 (Faza 5a) / Sesja 9 (Faza 5b):**

> Przeczytaj `audit/PLAN-RUNDA-10.md`. Wykonaj **Fazę 5a** (tryby deweloperskie
> w produkcji, ścieżki administracyjne, zaufanie do danych klienta, endpointy
> bez auth, webhooki).
> [dla sesji 9: **Fazę 5b** — przegląd 22 bloków reguł, kolekcje bez reguł,
> Storage, sekrety, zależności, nagłówki i CORS]
> Zacznij od leadów L1, L2, L6, L11 z sekcji 6 planu — L1 (gałąź „sandbox"
> zwracająca kod OTP) potwierdź empirycznie, uruchamiając serwer
> z `NODE_ENV=production` bez `RESEND_API_KEY` i `SMTP_HOST`.
> Obowiązuje sekcja 3 planu. **Nie naprawiaj niczego.**
> Zapisz w `audit/runda-10/05-bezpieczenstwo.md`. Podsumuj po polsku.

---

**Sesja 10+ (Faza 6 — naprawy):**

> Przeczytaj `audit/PLAN-RUNDA-10.md` (sekcja: Faza 6) i wszystkie pliki
> z `audit/runda-10/`. Zbierz wszystkie ustalenia w jedną listę posortowaną
> według ważności i przedstaw mi ją po polsku, bez żargonu, z oceną ryzyka
> naprawy. **Poczekaj na moją decyzję, zanim cokolwiek naprawisz.**

---

## 8. Oczekiwany efekt

Po dziewięciu sesjach powinieneś mieć:

- `audit/runda-10/00-mapa.md` — mapa aplikacji użyteczna także poza tym audytem
- pięć plików z ustaleniami, każde z konkretnym plikiem, linią i scenariuszem awarii
- listę priorytetową do decyzji właściciela

Realistyczne oczekiwanie po 9 rundach audytu: **najwięcej ustaleń w fazach 2
(połączenia), 3 (UX) i 4 (UI)** — bo poprzednie rundy koncentrowały się na
bezpieczeństwie i logice serwerowej, a najmniej uwagi dostały warstwa
prezentacji i spójność kontraktów między warstwami.
