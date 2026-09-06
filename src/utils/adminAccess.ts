// audit finding #31: this exact allowlist used to be duplicated ad-hoc at
// three separate call sites (App.tsx x2, AdminPanel.tsx x1) -- one copy of
// which (AdminPanel.tsx) had drifted and was actually missing
// "piotreksowul@gmail.com" and the ADMIN_UID fallback entirely, so that
// admin could see the "Admin" tab (gated by App.tsx's copy) but then hit
// "Brak uprawnień administratora" inside the panel itself. One shared
// helper here removes the drift risk for the client bundle; it still can't
// be literally shared with functions/src/admin.ts or firestore.rules
// (different deploy targets, no shared package boundary), so those two stay
// their own manually-kept-in-sync copies -- update all three together if
// this list ever changes. None of these three copies are the actual
// security boundary either way: this only gates which UI a client renders,
// the real enforcement is functions/src/admin.ts's isAdminUser() and
// firestore.rules' isAdmin(), independent of anything here.
const ADMIN_EMAILS = ["krzychuproplay@gmail.com", "k.kruszniewski23@gmail.com", "piotreksowul@gmail.com"];
const ADMIN_UID = "GuPt0JwGrvVRntj5gVAVDcKQZgP2";

export function isAdminUser(email: string | null | undefined, uid: string | null | undefined): boolean {
  return (!!email && ADMIN_EMAILS.includes(email)) || uid === ADMIN_UID;
}
