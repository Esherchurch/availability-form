/* CHURCH SETTINGS, "WHO GETS TOLD": UP TO FIVE DEDICATED ADDRESSES (Martin, 1 Dec 2026: prayer requests
 * to the office and to Ryan).
 *
 *   firebase emulators:exec --config firebase.spare.json --only firestore,auth,functions \
 *     --project egbc-worship-planner "node tests/stage3/care-addresses.mjs"
 *
 * As a master admin: two addresses typed for prayer are saved as "a, b", lower case, no repeats;
 * one that is not an address among them is refused and nothing is written; a single address still
 * saves as before. Made-up people only.
 */
import { serve, browser, person, signIn, get, wipe, inChurch, sleep } from '../stage2/harness.mjs';

const R = [];
const ok = (n, v, x) => { R.push(!!v); console.log('  ' + (v ? 'PASS  ' : 'FAIL  ') + n + (v || x === undefined ? '' : '\n          ' + String(x).slice(0, 400))); };
const J = (x) => JSON.stringify(x);

await wipe();
inChurch(null);
const mo = await person({ key: 'ca_mo', name: 'Mo Master (synthetic)', teams: ['Core Team'], master: true, book: { masterAdmin: true } });
const server = await serve(8972);
const base = 'http://localhost:8972';
const b = await browser();
const page = await b.newPage();
await page.setViewport({ width: 1280, height: 900 });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e.message).slice(0, 200)));

const open = async () => {
  await signIn(page, base, mo, 'church-settings.html');
  await page.waitForFunction(() => document.getElementById('em-prayer') && document.getElementById('care-save'), { timeout: 30000 }).catch(() => {});
  await sleep(1000);
};
const typeSave = async (v) => {
  await page.evaluate((x) => { const el = document.getElementById('em-prayer'); el.value = x; el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
  await page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.textContent = ''; document.getElementById('care-save').click(); });
  await sleep(2500);
  return page.evaluate(() => (document.getElementById('toast') || {}).textContent || '');
};

try {
  await open();
  const label = await page.evaluate(() => (document.querySelector('label[for="em-prayer"]') || {}).textContent || '');
  ok('The box says it takes up to five, with a comma between them', /up to five, with a comma/.test(label), label);
  let said = await typeSave('  Office@Example.invalid, ryan.example@example.invalid, office@example.invalid ');
  let cr = await get('careRouting/main');
  ok('Two addresses typed for prayer are saved as "a, b", lower case, no repeats', cr && cr.prayer && cr.prayer.email === 'office@example.invalid, ryan.example@example.invalid', J([cr && cr.prayer, said]));
  await open();
  said = await typeSave('office@example.invalid, not an address');
  cr = await get('careRouting/main');
  ok('One that is not an address among them is refused, and nothing is written', /does not look right/.test(said) && cr.prayer.email === 'office@example.invalid, ryan.example@example.invalid', J([cr.prayer, said]));
  await open();
  said = await typeSave('pastoral@example.invalid');
  cr = await get('careRouting/main');
  ok('A single address still saves as before', cr.prayer.email === 'pastoral@example.invalid', J([cr.prayer, said]));
  ok('No errors on the page', !errs.length, J(errs));
} catch (e) {
  ok('the run finished', false, e.stack);
}
await b.close().catch(() => {});
server.close();
const pass = R.filter(Boolean).length;
console.log('\n' + pass + '/' + R.length + ' passed');
process.exit(pass === R.length ? 0 : 1);
