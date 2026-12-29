/* SEVERAL PLACES TO REPLY TO (Martin, 29 Dec 2026: rota replies for Worship
 * and AV should also reach Natasha and av@esherchurch.org).
 *
 *   node tests/check-reply-list.mjs      (from v2/, no emulators needed)
 *
 * A team's address field takes one address or several, comma separated. This
 * checks the parsing, and that the four places that handle a reply-to all go
 * through it - so nobody quietly puts back a check that only passes one
 * address and sends a term's rota replies to the wrong place.
 */
import fs from 'node:fs';
import path from 'node:path';
import { replyList, replyText, replyRejects, MAX_REPLY_TO } from '../functions/reply-list.js';

const V2 = path.resolve('.');
const R = [];
const ok = (n, v, x) => {
  R.push(v);
  console.log('  ' + (v ? 'PASS  ' : 'FAIL  ') + n + (v ? '' : (x !== undefined ? '\n          ' + String(x) : '')));
};
const read = (f) => fs.readFileSync(path.join(V2, f), 'utf8').replace(/\r\n/g, '\n');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log('What the field takes');
ok('one address on its own is unchanged',
  replyText('worship@esherchurch.org') === 'worship@esherchurch.org', replyText('worship@esherchurch.org'));
ok('three addresses come back as three',
  same(replyList('worship@esherchurch.org, natashaprosser1809@gmail.com, av@esherchurch.org'),
    ['worship@esherchurch.org', 'natashaprosser1809@gmail.com', 'av@esherchurch.org']));
ok('semicolons count as commas, and spacing does not matter',
  same(replyList(' a@b.org ;b@c.org '), ['a@b.org', 'b@c.org']));
ok('the same address twice, in different case, is kept once',
  same(replyList('A@B.org, a@b.org'), ['a@b.org']));
ok('something that is not an address is dropped, the rest still go',
  same(replyList('a@b.org, not-an-email, c@d.org'), ['a@b.org', 'c@d.org']));
ok('and it is named, so the page can say which part is wrong',
  same(replyRejects('a@b.org, not-an-email'), ['not-an-email']));
ok('nothing in, nothing out', replyText('') === '' && replyText(null) === '' && replyText(undefined) === '');
ok('an array is taken as readily as a string',
  same(replyList(['a@b.org', 'c@d.org']), ['a@b.org', 'c@d.org']));
ok('at most ' + MAX_REPLY_TO + ', so a reply never goes to a crowd',
  replyList('a@b.org,c@d.org,e@f.org,g@h.org,i@j.org,k@l.org').length === MAX_REPLY_TO);
ok('but they can all be counted when the page needs to refuse',
  replyList('a@b.org,c@d.org,e@f.org,g@h.org,i@j.org,k@l.org', Infinity).length === 6);

console.log('\nEverywhere a reply-to is handled goes through it');
for (const f of ['functions/team-reply.js', 'functions/hub-send.js', 'functions/mail-route.js',
  'functions/hq-mail.js', 'functions/team-mail.js']) {
  ok('  ' + f + ' uses reply-list', /from '\.\/reply-list\.js'/.test(read(f)));
}
ok('hub-send no longer tests one address with EMAIL.test',
  !/EMAIL\.test\(low\(d\.replyTo\)\)/.test(read('functions/hub-send.js')));
ok('the Team emails box is not an <input type=email> any more',
  !/class="tAddr"[^>]*type="email"/.test(read('team-mail.html'))
  && /type="text" class="tAddr"/.test(read('team-mail.html')));

console.log('\n' + R.filter(Boolean).length + '/' + R.length + ' passed');
process.exit(R.some((v) => !v) ? 1 : 0);
