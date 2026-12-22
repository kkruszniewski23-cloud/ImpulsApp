#!/usr/bin/env bash
# Sprawdza opublikowaną stronę impulsapp.pl po wgraniu folderu website/.
# Użycie: bash scripts/check-live-site.sh   (kod wyjścia 0 = wszystko OK)
set -u
fail=0
ok()  { printf '  OK    %s\n' "$1"; }
bad() { printf '  BŁĄD  %s\n' "$1"; fail=1; }
code() { curl -s -o /dev/null -w '%{http_code}' "$1"; }

echo "== Przekierowania"
loc=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' http://impulsapp.pl/)
[ "$loc" = "301 https://impulsapp.pl/" ] && ok "http -> https (301)" || bad "http://impulsapp.pl/ zwraca: $loc (oczekiwano 301 https://impulsapp.pl/)"
loc=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' https://www.impulsapp.pl/ 2>/dev/null)
[ "$loc" = "301 https://impulsapp.pl/" ] && ok "www -> bez www (301)" || bad "https://www.impulsapp.pl/ zwraca: '$loc' (brak rekordu DNS www lub certyfikatu?)"

echo "== Strony i pliki (200)"
for p in / /regulamin.html /polityka-prywatnosci.html /cookies.html /usun-konto.html \
         /assets/css/site.css /assets/js/site.js /favicon.ico /robots.txt /sitemap.xml /site.webmanifest \
         /assets/img/og-image.png /assets/fonts/plus-jakarta-sans-latin-wght-normal.woff2; do
  c=$(code "https://impulsapp.pl$p"); [ "$c" = 200 ] && ok "$p" || bad "$p -> $c"
done

echo "== Strona 404"
c=$(code https://impulsapp.pl/nie-ma-takiej-strony)
body=$(curl -s https://impulsapp.pl/nie-ma-takiej-strony)
[ "$c" = 404 ] && grep -q 'Nie znaleziono' <<<"$body" && ok "własna strona 404" || bad "brak własnej strony 404 (kod $c)"

echo "== Treść strony głównej"
home=$(curl -s https://impulsapp.pl/)
[ "${home:0:15}" = '<!DOCTYPE html>' ] && ok "zaczyna się od <!DOCTYPE html>" || bad "strona główna nie zaczyna się od <!DOCTYPE html> (stara wersja?)"
for bad_txt in 'impulsaspp' '```' 'cdn.tailwindcss.com' 'fonts.googleapis.com' 'href="#"' '15,000+' 'starbucks'; do
  grep -qF -- "$bad_txt" <<<"$home" && bad "strona główna zawiera: $bad_txt" || ok "brak: $bad_txt"
done

echo "== Nagłówki bezpieczeństwa"
h=$(curl -s -o /dev/null -D - https://impulsapp.pl/ | tr -d '\r' | tr 'A-Z' 'a-z')
for n in strict-transport-security content-security-policy x-content-type-options x-frame-options referrer-policy; do
  grep -q "^$n:" <<<"$h" && ok "$n" || bad "brak nagłówka $n"
done

echo
[ $fail = 0 ] && echo "WSZYSTKO OK" || echo "SĄ BŁĘDY (powyżej)"
exit $fail
