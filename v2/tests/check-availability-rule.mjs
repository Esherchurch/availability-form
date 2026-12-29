/* The rule, lifted out of Planner.html, run against made-up answers. */
const cachedEvents = [
  { id:'a', termLabel:'Spring 2027', archived:false },
  { id:'b', termLabel:'Spring 2027', archived:false },
  { id:'c', termLabel:'Spring 2027', archived:false },
  { id:'z', termLabel:'Autumn 2026', archived:true  },
];
const availability = {
  a: { engaged:'not-avail', partial:'avail',   autumnOnly:undefined },
  b: {},
  c: { engaged:undefined },
  z: { autumnOnly:'avail' },
};
function answeredInTerm(memberId, termLabel) {
  return cachedEvents.some(e => !e.archived && e.termLabel === termLabel
    && availability[e.id] && availability[e.id][memberId]);
}
function saysAvailable(ev, memberId) {
  const a = availability[ev.id] && availability[ev.id][memberId];
  if (a) return a === 'avail';
  return answeredInTerm(memberId, ev.termLabel);
}
const ev = id => cachedEvents.find(e => e.id === id);
const R = [];
const ok = (n,v) => { R.push(v); console.log('  ' + (v?'PASS  ':'FAIL  ') + n); };

console.log('Somebody who ticked the dates they cannot do');
ok('the date they marked unavailable is a no',      saysAvailable(ev('a'),'engaged') === false);
ok('a date they left alone counts as available',    saysAvailable(ev('b'),'engaged') === true);
ok('and so does another one',                       saysAvailable(ev('c'),'engaged') === true);

console.log('\nSomebody who marked one available and left the rest');
ok('the one they ticked is a yes',                  saysAvailable(ev('a'),'partial') === true);
ok('the rest count as yes too',                     saysAvailable(ev('b'),'partial') === true);

console.log('\nSomebody who never touched the form');
ok('stays blank, not available',                    saysAvailable(ev('a'),'silent') === false);
ok('on every date',                                 saysAvailable(ev('b'),'silent') === false && saysAvailable(ev('c'),'silent') === false);

console.log('\nLast term does not count as this term');
ok('answers in an archived term do not carry over', saysAvailable(ev('a'),'autumnOnly') === false);

const bad = R.filter(v=>!v).length;
console.log('\n' + (R.length-bad) + '/' + R.length + ' passed');
process.exit(bad?1:0);
