/* A TYPED EMAIL ADDRESS FOR THE SAFEGUARDING LEAD AND DEPUTY (Martin, 1 Dec 2026).
 *
 *   node --test functions/sg-mail.test.mjs     (Firestore emulator on FIRESTORE_EMULATOR_HOST, default 127.0.0.1:8181)
 *
 * sgAddresses / sgLeadAddress: the typed address where it is filled in, else the named person's own;
 * trimmed, lower-cased, no repeats; nothing for a role nobody is named in; never the office.
 * Then each place that mails them: a safeguarding concern (onWorry) now emails the lead's and deputy's
 * addresses, so a safeguarding@ mailbox sees it, with nobody mailed twice; care with nobody named falls
 * back the same way; the DBS and training expiry mail goes to the lead's address; the two-adults mail
 * goes to both; and the mail route knows a typed address, so the send is not refused.
 * Made-up records only. Nothing is sent: every mail is caught.
 */
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8181';
import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { scopedDb } from './church-scope.js';
import { sgAddresses, sgLeadAddress } from './sg-mail.js';
import { onWorry, onPrayer, runChecksReminders } from './notify.js';
import { runTwoAdultsMail, londonDay } from './sg-warnings.js';
import { checkRecipients } from './mail-route.js';

initializeApp({ projectId: 'demo-sg-mail' });
const db = scopedDb(getFirestore(), 'sgmail');
const auth = { getUser: async () => { throw new Error('no such account'); } };

async function wipe() {
  for (const c of ['bookingSettings', 'addressBook', 'users', 'safeguardingSettings', 'careRouting', 'notifyOnce', 'notifyLog', 'sites', 'kidsGroups', 'sgMailed', 'churchSettings', 'events']) {
    const s = await db.collection(c).get(); await Promise.all(s.docs.map((d) => d.ref.delete()));
  }
}
async function church(site) {
  await wipe();
  await db.doc('safeguardingSettings/defaults').set({ leadSiteId: 'site1' });
  await db.doc('bookingSettings/site1').set(Object.assign({ safeguardingLead: 'm_lead', safeguardingDeputy: 'm_deputy' }, site || {}));
  for (const [uid, m] of [['u_lead', 'm_lead'], ['u_deputy', 'm_deputy'], ['u_office', 'm_office']]) {
    await db.doc('users/' + uid).set({ memberId: m, status: 'active', teams: uid === 'u_office' ? ['Church office'] : [] });
    await db.doc('addressBook/' + m).set({ name: uid, email: ' ' + uid.toUpperCase() + '@Example.invalid ' });
  }
  await db.doc('churchSettings/details').set({ enquiryEmail: 'office@example.invalid' });
}
/** deps that catch every mail instead of sending it */
function catching() {
  const mails = [];
  return { mails, deps: { db, auth, dryRun: false, hub: 'https://hub.example.invalid/', push: async () => ({ responses: [] }),
    email: async (m, meta) => { mails.push({ to: m.to.slice(), kind: (meta || {}).kind }); return { ok: true }; } } };
}
let n = 0;
const wid = () => 'w' + (++n) + '_' + Date.now();

test('sgAddresses: the typed address where filled in, else the person\'s own; trimmed, lower-cased, no repeats', async () => {
  await church({ safeguardingLeadEmail: '  Safeguarding@TheChurch.example.invalid ' });
  assert.deepEqual(await sgAddresses(db, 'site1'), ['safeguarding@thechurch.example.invalid', 'u_deputy@example.invalid']);
  assert.equal(await sgLeadAddress(db, 'site1'), 'safeguarding@thechurch.example.invalid');
  await db.doc('bookingSettings/site1').set({ safeguardingDeputyEmail: 'SAFEGUARDING@thechurch.example.invalid' }, { merge: true });
  assert.deepEqual(await sgAddresses(db, 'site1'), ['safeguarding@thechurch.example.invalid'], 'one shared mailbox for both is mailed once');
});

test('sgAddresses: nothing typed means each person\'s own address', async () => {
  await church();
  assert.deepEqual(await sgAddresses(db, 'site1'), ['u_lead@example.invalid', 'u_deputy@example.invalid']);
  assert.equal(await sgLeadAddress(db, 'site1'), 'u_lead@example.invalid');
});

test('who is named does not change: a typed address with nobody named sends nothing, and never the office', async () => {
  await church({ safeguardingLead: '', safeguardingDeputy: '', safeguardingLeadEmail: 'safeguarding@thechurch.example.invalid' });
  assert.deepEqual(await sgAddresses(db, 'site1'), []);
  assert.equal(await sgLeadAddress(db, 'site1'), '');
  assert.deepEqual(await sgAddresses(db, 'no-such-site'), []);
});

test('a safeguarding concern now reaches a safeguarding@ mailbox by email, and nobody is mailed twice', async () => {
  await church({ safeguardingLeadEmail: 'safeguarding@thechurch.example.invalid' });
  const { mails, deps } = catching();
  await onWorry(deps, wid(), { kind: 'safeguarding', by: 'u_someone', aboutName: 'Someone' });
  const to = mails.flatMap((m) => m.to).map((x) => String(x).trim().toLowerCase());
  assert.ok(to.includes('safeguarding@thechurch.example.invalid'), 'the role mailbox: ' + JSON.stringify(mails));
  assert.equal(new Set(to).size, to.length, 'no address twice: ' + JSON.stringify(mails));
  assert.ok(!to.includes('office@example.invalid') && !to.includes('u_office@example.invalid'), 'never the office');
});

test('with nothing typed, a concern mails the lead and deputy once each, as before (no second copy)', async () => {
  await church();
  const { mails, deps } = catching();
  await onWorry(deps, wid(), { kind: 'safeguarding', by: 'u_someone', aboutName: 'Someone' });
  const to = mails.flatMap((m) => m.to).map((x) => String(x).trim().toLowerCase()).sort();
  assert.deepEqual(to, ['u_deputy@example.invalid', 'u_lead@example.invalid'], JSON.stringify(mails));
});

test('care with nobody named for it falls back to the lead and deputy the same way', async () => {
  await church({ safeguardingDeputyEmail: 'Deputy.Home@Example.invalid' });
  const { mails, deps } = catching();
  await onWorry(deps, wid(), { kind: 'care', by: 'u_someone', aboutName: 'Someone' });
  const to = mails.flatMap((m) => m.to).map((x) => String(x).trim().toLowerCase());
  assert.ok(to.includes('deputy.home@example.invalid'), JSON.stringify(mails));
  assert.equal(new Set(to).size, to.length, 'no address twice: ' + JSON.stringify(mails));
});

test('the mail route knows a typed address (the send is not refused)', async () => {
  await church({ safeguardingLeadEmail: 'safeguarding@thechurch.example.invalid', safeguardingDeputyEmail: 'deputy.home@example.invalid' });
  const r = await checkRecipients(db, ['Safeguarding@TheChurch.example.invalid', 'deputy.home@example.invalid']);
  assert.deepEqual(r, { ok: true });
  const no = await checkRecipients(db, ['stranger@example.invalid']);
  assert.ok(no.refused, 'an address in no source is still refused');
});

test('the two-adults mail goes to the lead\'s and deputy\'s addresses, the typed one where set', async () => {
  await church({ safeguardingLeadEmail: 'safeguarding@thechurch.example.invalid' });
  await db.doc('sites/site1').set({ name: 'Synthetic hall', active: true });
  await db.doc('churchSettings/features').set({});
  const at = new Date(), day = new Date(Date.parse(londonDay(at) + 'T12:00:00Z') + 2 * 864e5);
  await db.doc('kidsGroups/g1').set({ siteId: 'site1', name: 'Synthetic Juniors', day: day.getUTCDay() || 7, leaderIds: ['m_one'], active: true });
  const sent = [];
  const keys = await runTwoAdultsMail({ db, at, hub: 'https://hub.example.invalid/', send: async (m) => { sent.push(m.to.slice()); } });
  assert.equal(keys.length, 1, 'one session short of two adults');
  assert.deepEqual(sent, [['safeguarding@thechurch.example.invalid', 'u_deputy@example.invalid']]);
});

test('the DBS and training expiry mail goes to the lead\'s address: the typed one where set', async () => {
  await church({ safeguardingLeadEmail: 'Safeguarding@TheChurch.example.invalid' });
  for (const c of ['leaderChecks', 'checksReminded']) { const s = await db.collection(c).get(); await Promise.all(s.docs.map((d) => d.ref.delete())); }
  /* a leader whose training runs out within the six weeks */
  const t = new Date(); t.setFullYear(t.getFullYear() - 3); t.setDate(t.getDate() + 10);
  await db.doc('leaderChecks/m_volunteer').set({ name: 'Val Volunteer (synthetic)', siteId: 'site1', trainingDate: t.toISOString().slice(0, 10) });
  const { mails, deps } = catching();
  const r = await runChecksReminders(deps);
  const lead = mails.filter((m) => m.kind === 'notify-checks-lead');
  assert.equal(r.leads, 1, JSON.stringify(r));
  assert.deepEqual(lead.map((m) => m.to), [['safeguarding@thechurch.example.invalid']]);
});

/* CHURCH SETTINGS, "WHO GETS TOLD": up to five dedicated addresses (Martin, 1 Dec 2026: prayer requests
   to the office and to Ryan). Each is emailed, each is known to the mail route, and an empty list still
   falls back to the safeguarding lead and deputy. */
test('a prayer request reaches every dedicated address in the list, and the mail route knows each', async () => {
  await church();
  await db.doc('careRouting/main').set({ prayer: { memberIds: [], email: 'office@example.invalid, ryan.example@example.invalid' } });
  const { mails, deps } = catching();
  await onPrayer(deps, wid(), { by: 'u_someone', share: '' });
  const to = mails.flatMap((m) => m.to).map((x) => String(x).trim().toLowerCase()).sort();
  assert.deepEqual(to, ['office@example.invalid', 'ryan.example@example.invalid'], JSON.stringify(mails));
  assert.deepEqual(await checkRecipients(db, ['office@example.invalid', 'Ryan.Example@example.invalid']), { ok: true });
});

test('with nobody named and no address, prayer still goes to the safeguarding lead and deputy', async () => {
  await church();
  await db.doc('careRouting/main').set({ prayer: { memberIds: [], email: '' } });
  const { mails, deps } = catching();
  await onPrayer(deps, wid(), { by: 'u_someone', share: '' });
  const to = mails.flatMap((m) => m.to).map((x) => String(x).trim().toLowerCase()).sort();
  assert.deepEqual(to, ['u_deputy@example.invalid', 'u_lead@example.invalid'], JSON.stringify(mails));
});
