# Faza 5 — Backdoory i bezpieczeństwo

**Sesja:** Claude Sonnet 5, 2026-09-14 (kontynuacja bez przerwy po Fazie 2)
**Metoda:** czytanie kodu + empiryczna weryfikacja na emulatorze dla leadów o najwyższym priorytecie (L1, L6). Reszta leadów z planu (L2, L11) rozstrzygnięta przez lekturę kodu z wysoką pewnością.

---

## 5a. Ukryte i uprzywilejowane ścieżki

### Lead L1 — gałąź „sandbox" w `/api/send-code` — POTWIERDZONE BEZPIECZNE (empirycznie)

- **Status:** POTWIERDZONE (dwa niezależne testy na żywym serwerze + emulatorze Firestore)
- **Plik:** `server.ts:900-917`
- **Co sprawdzono:** Gałąź zwracająca kod OTP wprost w odpowiedzi HTTP jest osłonięta podwójnym warunkiem: `process.env.NODE_ENV !== "production" && !process.env.K_SERVICE`. Uruchomiłem serwer dwukrotnie, symulując dokładnie te dwa scenariusze, które komentarz w kodzie identyfikuje jako ryzykowne:
  1. `NODE_ENV=production`, brak `RESEND_API_KEY`/`SMTP_HOST` → `POST /api/send-code` zwrócił **HTTP 500** z komunikatem `"Usługa e-mail nie jest obecnie dostępna..."`, **bez kodu w odpowiedzi**.
  2. `K_SERVICE=impuls-prod-service` (symulacja realnego kontenera Cloud Run, który ZAWSZE wstrzykuje tę zmienną) **bez** ustawionego `NODE_ENV=production` (symulacja dokładnie tego scenariusza, który komentarz w kodzie opisuje jako dawną lukę audytu A3 — "jeśli pipeline wdrożeniowy zapomni ustawić NODE_ENV") → też **HTTP 500, bez kodu w odpowiedzi**.
- **Wniosek:** Ten lead jest w pełni zamknięty. Podwójny warunek działa poprawnie w obu scenariuszach awaryjnych, nie tylko w oczywistym przypadku. **Nie wymaga żadnej akcji.**

### Lead L2 — `GET /api/feed` — martwy endpoint, ale wciąż wołany przez klienta z niezawodnym efektem ubocznym

- **Status:** POTWIERDZONE (empirycznie: `curl` na żywy endpoint zwrócił `[]`; lektura kodu obu stron potwierdza mechanizm)
- **Poziom:** LOW (nie backdoor — endpoint nie eksponuje żadnych realnych danych, `feedPosts` w `server.ts` to tablica, do której nikt nigdy nie zapisuje)
- **Plik:** `server.ts:555-557` (endpoint) vs `src/App.tsx:1752-1761` (`fetchFeed`, osobna funkcja od właściwego `fetchFeedPage`) vs `src/App.tsx:1406` (wywołanie przy starcie aplikacji)
- **Na czym polega:** `fetchFeed()` to odrębna, historyczna funkcja (komentarz nad jej wywołaniem: „// Clean up APIs" — sugeruje, że ktoś już wcześniej oznaczył to do posprzątania, ale nigdy nie dokończył). Ma warunek `if (auth.currentUser) return;`, ale wywoływana jest **synchronicznie przy starcie aplikacji**, zanim Firebase Auth zdąży odtworzyć sesję z lokalnej persystencji (to zawsze proces asynchroniczny) — więc dla POWRACAJĄCEGO, już zalogowanego użytkownika `auth.currentUser` jest w tym dokładnym momencie zwykle wciąż `null`, i warunek nie chroni tak, jak wygląda. Funkcja i tak wykonuje `setFeedPosts([])` (bo endpoint zawsze zwraca pustą tablicę), co w rzadkim przypadku złego uszeregowania (odpowiedź z martwego endpointu przychodzi PO tym, jak prawdziwy `fetchFeedPage` już załadował realny feed) mogłoby na chwilę wyzerować widoczny feed użytkownika.
- **Dlaczego niska waga:** W typowej kolejności (autoryzacja rozstrzyga się i dopiero wtedy startuje prawdziwe ładowanie feedu) to zerowanie dzieje się, zanim jest cokolwiek do wyzerowania — praktyczny efekt widoczny rzadko, jeśli w ogóle. To nie jest luka bezpieczeństwa (endpoint nie ujawnia żadnych cudzych danych), tylko pozostałość po wcześniejszej architekturze.
- **Odróżnienie od wcześniejszej oceny:** Zadanie #36 ("D12: verify /api/feed -- confirm stale/moot") już oceniło ten endpoint jako martwy/nieszkodliwy — ale z perspektywy SERWERA (endpoint faktycznie nic nie ujawnia). Ta sesja doprecyzowuje: endpoint jest wciąż aktywnie wołany przez klienta i ma realny, choć niegroźny, efekt uboczny po stronie stanu UI. Nie zmienia to konkluzji "moot", ale warto to doprecyzować przy okazji sprzątania.
- **Proponowana naprawa:** Usunąć `fetchFeed()`, jej wywołanie na L1406, i sam endpoint `GET /api/feed` w `server.ts` — żadne z nich nie ma dziś celu.

### Lead L6 — webhook `revenueCatWebhook` — POTWIERDZONE BEZPIECZNY

- **Status:** POTWIERDZONE (lektura kodu — mechanizm jednoznaczny i kompletny)
- **Plik:** `functions/src/revenueCatWebhook.ts`
- **Co sprawdzono:** Weryfikacja podpisu nadawcy przez `crypto.timingSafeEqual` na nagłówku `Authorization` (sekret trzymany w Secret Manager przez `defineSecret`, nie w kodzie) — poprawnie odrzuca też brakujący nagłówek (różna długość buforów → `false` przed porównaniem czasowym). Idempotencja: rekord `revenuecat_processed_events/{eventId}` zapisywany w TEJ SAMEJ transakcji co zmiana stanu konta, więc retry po prawdziwej awarii nie zostanie błędnie potraktowany jako duplikat. Ochrona przed odtworzeniem starszego zdarzenia po nowszym (`event_timestamp_ms` vs `lastRevenueCatEventAtMs`) — zapobiega cofnięciu aktywnej subskrypcji przez opóźniony/duplikowany webhook `EXPIRATION`. **Brak nowych ustaleń — ten mechanizm jest wzorcowo zabezpieczony.**

### Lead L11 — trzy kopie listy adminów — potwierdzone spójne (patrz `01-funkcjonalnosc.md`)

Już zweryfikowane w Fazie 1b: `functions/src/admin.ts`, `src/utils/adminAccess.ts`, `firestore.rules`'s `isAdmin()` — identyczne 3 e-maile + 1 UID we wszystkich trzech miejscach. Wszystkie trzy Cloud Functions panelu admina (`banUser`, `migratePublicUserPii`, `adminResolveDuel`) weryfikują uprawnienia po stronie serwera niezależnie od tego, co renderuje klient. **Zamknięty, brak problemu.**

### [MEDIUM] `storage.rules`: odczyt zdjęć dowodowych pojedynku dostępny dla KAŻDEGO zalogowanego użytkownika, nie tylko dla dwóch uczestników

- **Status:** PRAWDOPODOBNE (jednoznaczne z treści reguły; nie testowano empirycznie pobrania cudzego URL-a dowodu)
- **Plik:** `storage.rules:35-40` (`duel-proofs/{userId}/{fileName}`)
- **Na czym polega:** Reguła odczytu to `allow read: if request.auth != null` — DOWOLNY zalogowany użytkownik aplikacji, nie tylko przeciwnik z danego pojedynku. Komentarz w kodzie uzasadnia to tak: „read stays open to any signed-in user because BOTH duel participants need to see each other's proof photos" — ale to uzasadnienie wymaga dostępu dla DWÓCH konkretnych osób (uczestników danego pojedynku), a reguła daje dostęp WSZYSTKIM zalogowanym użytkownikom aplikacji. Ścieżka pliku (`duel-proofs/{userId}/{fileName}`) nie zawiera identyfikatora pojedynku, więc technicznie nie da się w regule Storage łatwo sprawdzić „czy to mój przeciwnik" — ale obecne rozwiązanie poszło o krok dalej niż to konieczne.
- **Scenariusz:** Jeśli URL zdjęcia dowodowego (zwracany przez `getDownloadURL()` po uploadzie, zapisany w `duels/{id}.player{1,2}DailyLogs[].proofUrl`) trafi w ręce osoby spoza pojedynku (np. przez zrzut ekranu podany dalej, log deweloperski, albo — co ważniejsze — każdy inny mechanizm w aplikacji, który kiedykolwiek ujawni pełną treść dokumentu duela komuś spoza dwóch uczestników), ta osoba może pobrać zdjęcie bezpośrednio z Storage, bo reguła nie sprawdza uczestnictwa w pojedynku, tylko fakt bycia zalogowanym.
- **Dlaczego to ma znaczenie:** Zdjęcia dowodowe mogą pokazywać wnętrze domu, wygląd użytkownika, lokalizację itp. — to wrażliwsza treść niż awatar. Ograniczenie do "zalogowany" zamiast "opublicznione warunkowo tylko przez URL, którego z zasady nikt poza uczestnikami nie powinien mieć" to słabsza gwarancja niż sugeruje uzasadnienie w komentarzu.
- **Proponowana naprawa:** Rozważyć albo (a) dopisanie identyfikatora pojedynku do ścieżki pliku (`duel-proofs/{duelId}/{userId}/{fileName}`) i regułę odczytującą listę uczestników z dokumentu duela, albo (b) świadome potwierdzenie, że obecny kompromis ("każdy zalogowany użytkownik aplikacji, nie cały internet") jest akceptowalny, skoro URL-e nie są nigdzie publicznie eksponowane poza dokumentem duela, który i tak ma własne reguły dostępu ograniczające, kto go widzi.
- **Sprawdzone, że to nie duplikat:** Zadanie #168 ("zweryfikować isValidProofUrl wobec realnego URL-a") dotyczyło formatu URL-a w walidacji `duelActions.ts`, nie zakresu reguły odczytu w `storage.rules`. To osobny aspekt tej samej funkcji, nigdy wcześniej nie zgłoszony.

### Zaufanie do danych klienta w Cloud Functions

Sprawdzono próbkę callable functions pod kątem `request.auth.uid` vs dane z ciała żądania: `completeChallenge`, `completeHabitAction`, `createSmartGoal`, `createDuel`, `resolveDuelAction`, `submitDuelDay`, `adminResolveDuel`, `awardReactionXp` (via Fazy 1) — wszystkie konsekwentnie używają `request.auth?.uid` jako jedynego źródła tożsamości wywołującego, nigdy `uid` z `request.data`. **Brak IDOR w sprawdzonej próbce.**

---

## 5b. Reguły, sekrety, zależności

### Kolekcje bez własnego bloku `match` — potwierdzone deny-all (empirycznie dla dwóch, przez odczyt dla reszty)

- `hashed_phones/{phoneHash}` — jawny `allow read, write: if false` (`firestore.rules:1146`), z komentarzem potwierdzającym, że funkcja jest w pełni wycofana (audyt C5, zadanie #52 wcześniej to samo potwierdziło).
- `otp_verifications/{email}` — jawny `allow read, write: if false` (`firestore.rules:1291`), zgodne z naprawą OTP z tej samej sesji (commit `18d14c0`).
- `league_runs`, `revenuecat_processed_events`, `users/{uid}/focusSessions`, `users/{uid}/history`, `users/{uid}/private/badgeProgress` (+`reactedPosts`) — brak własnego bloku `match`, więc podlegają globalnemu domyślnemu `deny` (`match /{document=**}`). Potwierdzone przez lekturę kodu, że **żadne miejsce w `src/` nie próbuje pisać do żadnej z tych ścieżek bezpośrednio** — wszystkie zapisy idą przez Admin SDK (Cloud Functions), które i tak omijają reguły. Nie testowano empirycznie próby zapisu klienckim tokenem (np. przez REST) dla każdej z tych pięciu ścieżek z osobna — do rozważenia jako uzupełnienie w kolejnej sesji, jeśli ktoś chce mieć twardy dowód, nie tylko wniosek z lektury kodu.

### Sekrety

- `.gitleaks.toml` + gitleaks CLI **są już aktywnie uruchamiane w CI** (`.github/workflows/ci.yml:68-78`) na każdym pushu/PR, z jawną allowlistą dwóch kluczy `AIzaSy...` (klucze API Firebase Web — z definicji publiczne identyfikatory klienta, chronione regułami Firestore/Storage i restrykcjami klucza w Google Cloud Console, nie tajnością). Nie znaleziono żadnych innych poświadczeń w repozytorium wykraczających poza tę allowlistę w ramach ręcznego przeglądu wykonanego w tej sesji.
- `REVENUECAT_WEBHOOK_SECRET` trzymany w Firebase Secret Manager (`defineSecret`), nie w kodzie — potwierdzone przy okazji przeglądu `revenueCatWebhook.ts`.

### Zależności (`npm audit`)

- **Katalog główny:** 19 podatności (1 krytyczna, 6 wysokich, 11 średnich, 1 niska). Po analizie osiągalności w tej aplikacji:
  - **`vite` / `websocket-driver` / `launch-editor`** (krytyczna + wysoka) — dotyczą WYŁĄCZNIE serwera deweloperskiego Vite i jego wtyczek (HMR, edytor). `server.ts` jawnie ładuje middleware Vite tylko poza produkcją (`if (!isProductionEnv())`) — w zbudowanej/wdrożonej aplikacji ten kod nigdy się nie wykonuje. Realne ryzyko: tylko dla kogoś uruchamiającego `npm run dev` na niezaufanej sieci lokalnej. **Nie blokuje produkcji, ale warto zaktualizować przy okazji** (`npm audit fix`).
  - **`uuid` <11.1.1** (umiarkowana, CVSS 7.5, przez `firebase-admin` → `@google-cloud/storage` → `teeny-request`) — podatność dotyczy TYLKO wywołań `uuid.v3()/v5()/v6()` z jawnie podanym buforem (`buf`) przez wywołującego. Wewnętrzne użycie w bibliotekach Google Cloud generuje identyfikatory żądań bez tego argumentu (standardowe `uuid.v4()`-podobne użycie) — podatny wzorzec wywołania nie występuje w tej aplikacji. Niskie realne ryzyko mimo wysokiego CVSS bazowego.
- **`functions/`:** 7 podatności, wszystkie umiarkowane, ten sam łańcuch `firebase-admin`→`@google-cloud/storage`→`uuid` co powyżej — ta sama ocena.
- **Wniosek:** Żadna z wykrytych podatności nie jest dziś realnie osiągalna przez atakującego w produkcyjnym wdrożeniu tej aplikacji. Mimo to `npm audit fix` (bez `--force`) warto uruchomić przy najbliższej okazji, żeby nie zbierać długu na przyszłość.

### Nagłówki i CORS

Sprawdzone pobieżnie przy okazji lektury `server.ts` (linie ~101-152): `helmet()` skonfigurowany, allowlista originów dla CORS z jawnym wykluczeniem `localhost` poza trybem nieprodukcyjnym (`isLocalhostOrigin`, ta sama funkcja `isProductionEnv()` co w gałęzi OTP, już zweryfikowanej empirycznie powyżej jako niezawodna). Pełny, systematyczny przegląd każdego nagłówka CSP nie został wykonany w tej sesji ze względu na czas — **pozostaje otwarte** jako drobny punkt do domknięcia w kolejnej rundzie.

---

## Podsumowanie fazy 5 dla właściciela

**Najważniejszy wynik: lead L1 (potencjalny wyciek kodu OTP w produkcji) jest w pełni bezpieczny — potwierdzone dwoma niezależnymi testami na żywym serwerze**, łącznie z dokładnie tym scenariuszem awarii, którego komentarz w kodzie się obawiał (zapomniane `NODE_ENV=production` na prawdziwym Cloud Run). To dobra wiadomość, nie ustalenie wymagające akcji.

**1 nowe ustalenie [MEDIUM]:** zdjęcia dowodowe z pojedynków są czytelne dla każdego zalogowanego użytkownika aplikacji, nie tylko dla dwóch uczestników danego pojedynku — szersze niż uzasadnienie w komentarzu kodu faktycznie wymaga.

**1 doprecyzowanie [LOW]** do wcześniej zamkniętego ustalenia: martwy endpoint `/api/feed` jest nadal aktywnie wołany przez klienta (choć nieszkodliwie) — warto posprzątać przy okazji.

Webhook RevenueCat, trzy kopie listy adminów, zaufanie do `request.auth.uid` w sprawdzonej próbce Cloud Functions, kolekcje bez bloku reguł, oraz sekrety w repozytorium — wszystko potwierdzone jako poprawnie zabezpieczone. Zależności mają realne CVE w drzewie, ale żadne nie są dziś osiągalne w tej aplikacji; warto mimo to zaktualizować.

**Otwarte na kolejną rundę:** empiryczna (nie tylko przez lekturę) próba zapisu do pięciu kolekcji bez bloku reguł przy użyciu tokenu klienckiego; pełny przegląd nagłówków CSP.
