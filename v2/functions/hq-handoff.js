/* ===================================================================
   SIGNING IN AT CHURCH HQ'S OWN FRONT DOOR
   ===================================================================
   churchhq.co.uk signs a person in, then sends them to their church's
   address - egbc.churchhq.co.uk and the rest. A sign-in does not travel
   between them: browser storage belongs to one address, so the person
   would arrive signed out and have to do it twice.

   So the front door hands over. Once signed in there:

     hqHandoffStart  makes a one-time code for one of those churches and
                     returns the address to send them to, the code in the
                     part after the # so it never reaches a server or a log
     hqHandoffRedeem the church's own address exchanges that code for a
                     sign-in token, once

   The choice, when a person is in more than one church, is the list
   hqMyChurches already gives (functions/hq-directory.js).

   THE CODE IS THE SECRET, so it is treated like the ChurchShow pairing
   code it is modelled on (functions/churchshow.js): 32 random bytes, only
   its sha256 stored, good for two minutes, and spent by a transaction so a
   second attempt finds it used. It carries no rights of its own - it names
   a person the server has already signed in, and the token it buys is that
   person's own, with the claims their account already had.

   Nobody in a church they are not in: the church asked for must be one the
   sign-in's own `churches` claim names (functions/church-scope.js).
   =================================================================== */

import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { createHash, randomBytes } from 'node:crypto';
import { claimedChurches } from './church-scope.js';
import { validChurchId } from './hq-directory.js';
import { addressFor, slugProblem, EGBC_HUB } from './hub-address.js';

const REGION = 'europe-west2';
/* Long enough for a redirect and a slow phone, short enough that a code
   left in a back button's history is no use to anybody. */
const CODE_LIFE_MS = 2 * 60 * 1000;

export const hashCode = (code) => createHash('sha256').update('hq-handoff:' + code).digest('hex');

/* A church's address and the name to show it by. */
async function churchCard(db, id) {
  const s = await db.collection('hqChurches').doc(id).get();
  const d = s.exists ? s.data() || {} : {};
  const slug = d.slug && !slugProblem(d.slug) ? d.slug : id;
  return { id, name: String(d.name || slug), slug, url: addressFor(slug) };
}

/* A one-time code and the address to spend it at. */
export const hqHandoffStart = onCall({ region: REGION }, async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Please sign in.');
  const claimed = (claimedChurches(req.auth) || []).filter(validChurchId);
  const asked = String((req.data && req.data.churchId) || '');

  /* NO CLAIM AT ALL IS EGBC, whatever the page asked for. Every EGBC
     account is like this, and egbc-auth.js puts a churchId on the call by
     itself, so a church named by a page with no claim behind it is not a
     refusal - it is simply not a church this person is in, and EGBC is
     where they belong. A claim, and the church asked for must be in it. */
  let churchId = '';
  if (claimed.length) {
    if (asked) {
      if (!claimed.includes(asked)) throw new HttpsError('permission-denied', 'You are not in that church.');
      churchId = asked;
    } else if (claimed.length === 1) {
      churchId = claimed[0];
    } else {
      throw new HttpsError('failed-precondition', 'Say which church.');
    }
  }

  const db = getFirestore();
  const url = churchId ? (await churchCard(db, churchId)).url : EGBC_HUB;

  const code = randomBytes(32).toString('hex');
  await db.collection('handoffCodes').doc(hashCode(code)).set({
    uid: req.auth.uid,
    churchId,
    at: new Date(),
    expiresAt: new Date(Date.now() + CODE_LIFE_MS),
    usedAt: null
  });

  /* After the # so the code stays in the browser: it is never sent with
     the request, never reaches the Worker, and never lands in a log. */
  return { url: url + 'login.html#hq=' + code, churchId };
});

/* Spent at the church's own address, by somebody not signed in there yet.
   Every refusal answers the same way, so a code that is wrong, late or
   already spent cannot be told apart. */
export const hqHandoffRedeem = onCall({ region: REGION }, async (req) => {
  const code = String((req.data && req.data.code) || '');
  if (!/^[0-9a-f]{64}$/.test(code)) return { no: true };

  const db = getFirestore();
  const ref = db.collection('handoffCodes').doc(hashCode(code));
  const uid = await db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists) return '';
    const d = s.data() || {};
    if (d.usedAt) return '';
    const expires = d.expiresAt && d.expiresAt.toMillis ? d.expiresAt.toMillis() : 0;
    if (!expires || expires < Date.now()) return '';
    tx.update(ref, { usedAt: new Date() });
    return String(d.uid || '');
  });
  if (!uid) return { no: true };

  /* The person's own sign-in. Their custom claims - the churches they are
     in among them - belong to the account, so they come back with it.
     createCustomToken needs the Service Account Token Creator role, which
     this project already grants for ChurchShow's pairing. */
  const token = await getAuth().createCustomToken(uid);
  return { token };
});
