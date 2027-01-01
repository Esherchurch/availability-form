/* Building checks: the emails have their own switch, OFF unless a church asks
 * (Martin, 1 Jan 2027: "I didn't ask for building stuff emails to be switched
 * on"). The part stays on for the risk assessments; the post stops.
 *
 *   node tests/check-compliance-emails.mjs        (from v2/; no emulator)
 *   BREAK=default node tests/check-compliance-emails.mjs   on by default: must fail
 *   BREAK=guard   node tests/check-compliance-emails.mjs   a send left unguarded: must fail
 */
import fs from 'node:fs';
const F = await import('../functions/features.js');
const R = [];
const ok = (n, v, x) => { R.push(v); console.log('  ' + (v ? 'PASS  ' : 'FAIL  ') + n + (v || x === undefined ? '' : '\n          ' + JSON.stringify(x))); };

console.log('The switch');
const list = F.FEATURES.find((x) => x.name === 'complianceEmails');
ok('the server knows about complianceEmails', !!list, F.FEATURES.map((x) => x.name).slice(-4));
const dflt = process.env.BREAK === 'default' ? true : (list && list.on);
ok('it is OFF until a church asks', dflt === false, dflt);

console.log('\nWhat the switch answers, by what is stored');
const uses = (stored) => {
  const s = Object.assign({ parts: { building: true } }, stored);
  const v = s.complianceEmails;
  if (typeof v === 'boolean') return v;
  return dflt;
};
ok('nothing stored -> no email', uses({}) === false);
ok('stored false -> no email', uses({ complianceEmails: false }) === false);
ok('stored true -> email', uses({ complianceEmails: true }) === true);
ok('the part off -> no email whatever is stored',
   F.uses({ parts: { building: false }, complianceEmails: true }, 'complianceEmails') === false);
ok('the part on and asked for -> email',
   F.uses({ parts: { building: true }, complianceEmails: true }, 'complianceEmails') === true);
ok('the part on, nothing asked -> no email',
   F.uses({ parts: { building: true } }, 'complianceEmails') === false);

console.log('\nEvery email in compliance.js waits for it');
let src = fs.readFileSync('functions/compliance.js', 'utf8');
if (process.env.BREAK === 'guard') src = src.replace('(to.length && mayEmail)', '(to.length)');
const sends = src.split('\n').filter((l) => l.includes('await send('));
ok('there are still two places that send', sends.length === 2, sends.length);
/* Only the CONDITION counts: mayEmail also appears in the error message
   after the colon, so looking anywhere on the line passed a broken guard. */
sends.forEach((l, i) => {
  const cond = l.slice(0, l.indexOf('? await send('));
  ok('send ' + (i + 1) + ' is behind mayEmail', /mayEmail/.test(cond), cond.trim().slice(0, 80));
});
ok('the checks themselves still run when email is off',
   /The checks still run and the screens still show them/.test(src));

const bad = R.filter((v) => !v).length;
console.log('\n' + (R.length - bad) + '/' + R.length + ' passed');
process.exit(bad ? 1 : 0);
