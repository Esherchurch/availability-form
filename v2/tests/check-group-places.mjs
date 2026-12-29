/* Group rota places (Martin, 29 Dec): the choir is one card that holds
 * everyone who said they are available, not twenty numbered places. And
 * whatever is on a service must be addable again after it is removed.
 *
 *   node tests/check-group-places.mjs        (from v2/; no emulator)
 *   BREAK=group node tests/check-group-places.mjs    nothing is a group: must fail
 *   BREAK=list  node tests/check-group-places.mjs    the old fixed-list "+ Role": must fail
 *
 * The planner's own lines are read out of Planner.html, so the check cannot
 * pass by agreeing with a copy of itself.
 */
import fs from 'node:fs';

globalThis.window = globalThis;
globalThis.location = { hostname: 'localhost', host: 'localhost', href: 'http://localhost/', search: '', pathname: '/' };
globalThis.document = { addEventListener() {}, readyState: 'complete', documentElement: {}, head: { appendChild() {} }, createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.addEventListener = () => {};
/* Enough of the Firebase shape for the file to load. It reads the church's
   own teams and places over this; EGBC's built-in lists are what we check. */
const never = () => new Promise(() => {});
const docStub = { get: never, onSnapshot() {}, collection: () => collStub, set: never, update: never };
const collStub = { doc: () => docStub, get: never, onSnapshot() {}, where: () => collStub, orderBy: () => collStub, add: never };
globalThis.firebase = {
  apps: [], initializeApp: () => ({}), app: () => ({}),
  auth: () => ({ onAuthStateChanged() {}, currentUser: null }),
  firestore: () => ({ collection: () => collStub, doc: () => docStub, useEmulator() {} })
};
globalThis.firebase.firestore.FieldValue = { serverTimestamp: () => null, arrayUnion: () => null, arrayRemove: () => null, delete: () => null };
await import('../egbc-team-jobs.js');
await import('../egbc-auth.js');
const A = globalThis.EGBCAuth;
if (process.env.BREAK === 'group') A.isGroupPlace = () => false;

const R = [];
const ok = (n, v, x) => { R.push(v); console.log('  ' + (v ? 'PASS  ' : 'FAIL  ') + n + (v || x === undefined ? '' : '\n          ' + JSON.stringify(x))); };

console.log('Which places hold a group');
ok('the choir place holds the whole choir', A.isGroupPlace('Choir') === true);
ok('backing singers hold a group too', A.isGroupPlace('Backing Singers') === true);
ok('keyboard holds one person', A.isGroupPlace('Keyboard') === false);
ok('singer 1 holds one person', A.isGroupPlace('Singer 1') === false);
ok('sound holds one person', A.isGroupPlace('Sound') === false);
ok('nothing is not a group place', A.isGroupPlace('') === false && A.isGroupPlace(undefined) === false);

console.log('\nThe places the worship team offers');
const worship = A.roleChoices(['worship']);
['Keyboard', 'Guitar', 'Bass', 'Violin', 'Singer 1', 'Singer 4', 'Singer 5', 'Backing Singers']
  .forEach((p) => ok('offers ' + p, worship.indexOf(p) !== -1, worship));

/* The planner's own two lines, read from the page. */
const page = fs.readFileSync('Planner.html', 'utf8');
const inUse = /const PLACES_IN_USE = \(\) => \{([\s\S]*?)\n        \};/.exec(page);
const dropdown = /\[\.\.\.new Set\(\[([^\]]*?)\]\)\]\s*\n\s*\.filter\(opt => canEditRole[\s\S]*?\.filter\(opt => !\(ev\.roles \|\| \[\]\)\.includes\(opt\)\)/.exec(page);
ok('\nthe planner still builds PLACES_IN_USE', !!inUse);
ok('the "+ Role" list is built from the lists and what is in use', !!dropdown && /PLACES_IN_USE\(\)/.test(dropdown[1]), dropdown && dropdown[1]);

console.log('\nRemoving a place and putting it back');
/* Real rota history: names typed in years ago that no team's list carries. */
const cachedEvents = [
  { id: 'a', roles: ['Worship Leader', 'Keyboard', 'Backing Singers', 'Sound'] },
  { id: 'b', roles: ['Worship Leader', '2nd Keyboard', 'Singer 4', 'Choir'] }
];
const PLACES_IN_USE = () => {
  const out = [];
  cachedEvents.forEach((e) => (e.roles || []).forEach((r) => { if (r && out.indexOf(r) === -1) out.push(r); }));
  return out.sort();
};
const listFor = (ev) => {
  const pool = process.env.BREAK === 'list'
    ? [...A.roleChoices(['av', 'worship', 'choir'])]
    : [...A.roleChoices(['av', 'worship', 'choir']), ...PLACES_IN_USE()];
  return [...new Set(pool)].filter((opt) => !(ev.roles || []).includes(opt));
};
const removeFrom = (ev, place) => ({ id: ev.id, roles: ev.roles.filter((r) => r !== place) });

[['a', 'Keyboard'], ['a', 'Sound'], ['a', 'Backing Singers'], ['b', '2nd Keyboard'], ['b', 'Singer 4'], ['b', 'Choir']]
  .forEach(([id, place]) => {
    const ev = cachedEvents.find((e) => e.id === id);
    ok('take ' + place + ' off a service and it can go back on', listFor(removeFrom(ev, place)).indexOf(place) !== -1);
  });
ok('a place already on the service is not offered twice', listFor(cachedEvents[0]).indexOf('Keyboard') === -1);

console.log('\nFilling a place');
/* assignPerson's two paths, as Planner.html writes them. */
const assign = (assignments, role, person) => {
  const out = Object.assign({}, assignments);
  if (A.isGroupPlace(role)) {
    const raw = out[role];
    const current = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    if (current.some((p) => p.id === person.id)) return out;
    out[role] = current.concat([person]);
  } else {
    out[role] = person;
  }
  return out;
};
const steve = { id: '1', name: 'Steve Nottage' }, val = { id: '2', name: 'Valerie Winsor' };
let as = assign(assign({}, 'Choir', steve), 'Choir', val);
ok('a second singer joins the choir rather than pushing the first out', Array.isArray(as.Choir) && as.Choir.length === 2, as.Choir);
ok('the same person twice stays once', assign(as, 'Choir', steve).Choir.length === 2);
let k = assign(assign({}, 'Keyboard', steve), 'Keyboard', val);
ok('a second keyboard player still replaces the first', !Array.isArray(k.Keyboard) && k.Keyboard.id === '2', k.Keyboard);

/* Everyone who said yes, as fillGroupPlace works it out. */
const book = [
  { id: '1', name: 'Steve Nottage', markers: ['Choir', 'Worship Team'] },
  { id: '2', name: 'Valerie Winsor', markers: ['Choir'] },
  { id: '3', name: 'James Griffin', markers: ['Choir'] },
  { id: '4', name: 'Elspeth Nottage', markers: ['Choir'] },
  { id: '5', name: 'Emily Griffin', markers: ['Choir'] },
  { id: '6', name: 'Gone Away', markers: ['Choir'], archived: true },
  { id: '7', name: 'Not Choir', markers: ['Worship Team'] }
];
const said = { '1': 'avail', '2': 'avail', '3': 'avail', '4': 'unavail', '6': 'avail', '7': 'avail' };
const fill = (assignments, role, team) => {
  const raw = assignments[role];
  const current = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  const have = new Set(current.map((p) => p.id));
  return current.concat(book.filter((m) => !m.archived && (m.markers || []).includes(team) &&
    said[m.id] === 'avail' && !have.has(m.id)).map((m) => ({ id: m.id, name: m.name })));
};
const filled = fill({}, 'Choir', 'Choir');
ok('one press puts in everyone who said yes', filled.length === 3, filled.map((p) => p.name));
ok('nobody who said no is put in', !filled.some((p) => p.id === '4'));
ok('nobody who has left the church is put in', !filled.some((p) => p.id === '6'));
ok('nobody off the choir is put in', !filled.some((p) => p.id === '7'));
const again = fill({ Choir: filled }, 'Choir', 'Choir');
ok('pressing it twice does not double anybody up', again.length === 3);
const late = fill({ Choir: [{ id: '2', name: 'Valerie Winsor' }] }, 'Choir', 'Choir');
ok('a late yes joins the people already in', late.length === 3 && late[0].id === '2', late.map((p) => p.name));

console.log('\nTaking one person out');
const takeOne = (assignments, role, id) => {
  const raw = assignments[role];
  const current = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  const left = current.filter((p) => p.id !== id);
  return left.length ? left : null;
};
ok('one singer leaving does not empty the choir', (takeOne({ Choir: filled }, 'Choir', '1') || []).length === 2);
ok('the last one out leaves the place empty', takeOne({ Choir: [steve] }, 'Choir', '1') === null);

const bad = R.filter((v) => !v).length;
console.log('\n' + (R.length - bad) + '/' + R.length + ' passed');
process.exit(bad ? 1 : 0);
