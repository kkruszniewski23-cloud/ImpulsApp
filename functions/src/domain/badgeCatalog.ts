/**
 * Server-side mirror of src/App.tsx's DEFAULT_BADGES id -> xpBonus mapping
 * only (title/description/tier/icon are display-only and don't need a
 * server copy). Used by awardBadgeUnlocks to bound the XP a client can
 * claim for a badge unlock to the badge's actual, fixed bonus -- never
 * whatever xpBonus value the client's own (still client-computed) badge
 * list happens to carry.
 *
 * Keep in sync with src/App.tsx's DEFAULT_BADGES by hand -- there is no
 * shared module between client and functions for this today (the unlock
 * *conditions* themselves, in src/domain/badges.ts, depend on `history`/
 * `feedPosts` that aren't tracked server-side yet, so full server-side
 * re-verification of *why* a badge unlocked is a larger migration; this
 * mapping only bounds *how much* XP one can be worth).
 */
export const BADGE_XP_BONUS: Record<string, number> = {
  b_szybki_start: 50,
  b_odkrywca: 50,
  b_srodek_tygodnia: 50,
  b_punktualny: 50,
  b_pierwsze_slowo: 50,
  s_przed_switem: 150,
  s_stabilny_krok: 150,
  s_wielki_powrot: 150,
  s_fotoreporter: 150,
  s_lodolamacz: 150,
  g_sila_nawykow: 300,
  g_nocny_cien: 300,
  g_lowca_wyzwan: 300,
  g_hojny_darczynca: 300,
  g_goracy_wpis: 300,
  p_pol_roku_skupienia: 600,
  p_weteran_xp: 600,
  p_maratonczyk: 600,
  p_ulubieniec_tlumow: 600,
  p_zawsze_na_czas: 600,
  d_wladca_czasu: 2000,
  d_gora_olimp: 2500,
  d_panteon_impulsu: 3000,
  d_serce_spolecznosci: 2500,
  d_wielki_wplyw: 3000,
};
