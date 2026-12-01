/* ===================================================================
   WHERE A BUILDING'S SAFEGUARDING MAIL LANDS (Martin, 1 Dec 2026)
   ===================================================================
   A church often reads safeguarding mail at a role address such as
   safeguarding@thechurch.org rather than in the lead's own inbox, and a
   deputy's own address may be a personal one. So each building's
   bookingSettings/<site> may hold, beside the people it names:

     safeguardingLead       a member id   (who the lead IS)
     safeguardingDeputy     a member id   (who the deputy IS)
     safeguardingLeadEmail  optional, typed on Safeguarding settings
     safeguardingDeputyEmail optional, typed on Safeguarding settings

   WHO IS NAMED NEVER CHANGES HERE. Being the lead or the deputy is what
   opens the safeguarding pages; a typed address only says where that
   person's mail goes. So a typed address counts only for a role somebody
   is named in: with no lead named, a lead address left in the box sends
   nothing. Nothing falls back to the church office, as with careRouting's
   typed address: an unnamed role is an unanswered one, and the forms say so
   (careStatusSync), rather than mail landing with someone else.

   Each address is trimmed and lower-cased; the list has no repeats (a
   shared mailbox typed for both, or a deputy whose own address is the
   lead's, is mailed once). mail-route.js knows both fields
   (KNOWN_SOURCES), or a send to a typed address would be refused.
   =================================================================== */

/** Trimmed and lower-cased; '' for anything that is not an address. */
const clean = (v) => {
  const s = String(v || '').trim().toLowerCase();
  return /^[^@ ]+@[^@ ]+[.][^@ ]+$/.test(s) && s.length <= 200 ? s : '';
};

/**
 * One role's address: the typed one where it is filled in, else the named
 * person's address-book email; '' with nobody named.
 * @param {FirebaseFirestore.Firestore} db one church's database (churchOf / eachChurch), or EGBC's
 * @param {string} memberId the person named in the role ('' for nobody)
 * @param {string} typed the typed address for the role ('' for none)
 * @returns {Promise<string>}
 */
async function roleAddress(db, memberId, typed) {
  if (!memberId) return '';
  const t = clean(typed);
  if (t) return t;
  const a = await db.collection('addressBook').doc(String(memberId)).get().catch(() => null);
  return clean(a && a.exists ? (a.data() || {}).email : '');
}

/** The building's safeguarding settings, or {} when there are none. */
async function siteSettings(db, siteId) {
  if (!siteId) return {};
  const s = await db.collection('bookingSettings').doc(String(siteId)).get().catch(() => null);
  return (s && s.exists && s.data()) || {};
}

/**
 * Where the building's safeguarding lead's and deputy's mail goes: each
 * typed address where it is filled in, else that person's own; trimmed,
 * lower-cased and without repeats. [] when nobody is named.
 * @param {FirebaseFirestore.Firestore} db one church's database
 * @param {string} siteId the building (bookingSettings/<siteId>)
 * @returns {Promise<string[]>}
 */
export async function sgAddresses(db, siteId) {
  const b = await siteSettings(db, siteId);
  const all = [await roleAddress(db, b.safeguardingLead, b.safeguardingLeadEmail),
    await roleAddress(db, b.safeguardingDeputy, b.safeguardingDeputyEmail)];
  return [...new Set(all.filter(Boolean))];
}

/**
 * The lead's address alone (the typed one, else theirs); '' when no lead is named.
 * @param {FirebaseFirestore.Firestore} db one church's database
 * @param {string} siteId the building
 * @returns {Promise<string>}
 */
export async function sgLeadAddress(db, siteId) {
  const b = await siteSettings(db, siteId);
  return roleAddress(db, b.safeguardingLead, b.safeguardingLeadEmail);
}
