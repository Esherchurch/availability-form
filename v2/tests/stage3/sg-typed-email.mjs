/* SAFEGUARDING SETTINGS: A TYPED EMAIL FOR THE LEAD AND THE DEPUTY (Martin, 1 Dec 2026).
 *
 *   firebase emulators:exec --config firebase.spare.json --only firestore,auth,functions \
 *     --project egbc-worship-planner "node tests/stage3/sg-typed-email.mjs"
 *
 * On "Who looks after safeguarding", as a master admin:
 *   1. the two boxes are there under each building, empty, saying "their own address";
 *   2. a typed address is saved to bookingSettings/<site>, trimmed and lower-cased, beside who is named;
 *   3. changing only an address saves it (the changed-site test counts it);
 *   4. one that is not an address is refused, and nothing is written;
 *   5. emptying a box saves it empty (that person's own address again); who is named never changes.
 * Made-up people only.
 */
import { serve, browser, person, signIn, put, get, wipe, inChurch, sleep } from '../stage2/harness.mjs';

const R = [];
const ok = (n, v, x) => { R.push(!!v); console.log('  ' + (v ? 'PASS  ' : 'FAIL  ') + n + (v || x === undefined ? '' : '\n          ' + String(x).slice(0, 400))); };
const J = (x) => JSON.stringify(x);

await wipe();
inChurch(null);
const mo = await person({ key: 'st_mo', name: 'Mo Master (synthetic)', teams: ['Core Team'], master: true, book: { masterAdmin: true } });
const lead = await person({ key: 'st_lead', name: 'Lee Lead (synthetic)', teams: ['Core Team'] });
const dep = await person({ key: 'st_dep', name: 'Dee Deputy (synthetic)', teams: ['Core Team'] });
await put('sites/st_site', { name: 'Synthetic hall', active: true, order: 1 });
await put('bookingSettings/st_site', { safeguardingLead: lead.member, safeguardingDeputy: dep.member });
await put('safeguardingSettings/defaults', { leadSiteId: 'st_site' });

const server = await serve(8973);
const base = 'http://localhost:8973';
const b = await browser();
const page = await b.newPage();
await page.setViewport({ width: 1280, height: 900 });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e.message).slice(0, 200)));
const toasts = [];
page.on('console', () => {});

const open = async () => {
  await signIn(page, base, mo, 'safeguarding-settings.html');
  await page.waitForFunction(() => document.getElementById('leadEmail_st_site'), { timeout: 30000 }).catch(() => {});
  await sleep(1000);
};
const type = (id, v) => page.evaluate((i, x) => { const el = document.getElementById(i); el.value = x; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, id, v);
const save = async () => { await page.evaluate(() => { window.__t = ''; const t = document.getElementById('toast'); if (t) t.textContent = ''; document.getElementById('save').click(); }); await sleep(2500);
  return page.evaluate(() => (document.getElementById('toast') || {}).textContent || ''); };

try {
  await open();
  const boxes = await page.evaluate(() => ['leadEmail_st_site', 'depEmail_st_site'].map((id) => { const e = document.getElementById(id); return e ? { value: e.value, ph: e.placeholder } : null; }));
  ok('1. Two empty boxes under the building, "their own address"', boxes.every((x) => x && x.value === '' && x.ph === 'their own address'), J(boxes));

  await type('leadEmail_st_site', '  Safeguarding@TheChurch.example.invalid ');
  let said = await save();
  let bs = await get('bookingSettings/st_site');
  ok('2. A typed address is saved, trimmed and lower-cased, beside who is named', bs.safeguardingLeadEmail === 'safeguarding@thechurch.example.invalid' && bs.safeguardingLead === lead.member && bs.safeguardingDeputy === dep.member, J([bs, said]));

  await open();
  await type('depEmail_st_site', 'dee.home@example.invalid');
  said = await save();
  bs = await get('bookingSettings/st_site');
  ok('3. Changing only an address saves it', bs.safeguardingDeputyEmail === 'dee.home@example.invalid', J([bs, said]));

  await open();
  await type('depEmail_st_site', 'not an address');
  said = await save();
  bs = await get('bookingSettings/st_site');
  ok('4. One that is not an address is refused, and nothing is written', /does not look right/.test(said) && bs.safeguardingDeputyEmail === 'dee.home@example.invalid', J([bs, said]));

  await open();
  await type('leadEmail_st_site', '');
  said = await save();
  bs = await get('bookingSettings/st_site');
  ok('5. Emptying a box saves it empty; who is named never changes', bs.safeguardingLeadEmail === '' && bs.safeguardingLead === lead.member && bs.safeguardingDeputy === dep.member, J([bs, said]));
  ok('   no errors on the page', !errs.length, J(errs));
} catch (e) {
  ok('the run finished', false, e.stack);
}
await b.close().catch(() => {});
server.close();
const pass = R.filter(Boolean).length;
console.log('\n' + pass + '/' + R.length + ' passed');
process.exit(pass === R.length ? 0 : 1);
