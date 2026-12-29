/* ===================================================================
   WHERE A REPLY MAY GO - ONE OR SEVERAL
   ===================================================================
   A team's emails used to be answerable at one address. Martin, 29 Dec
   2026: rota replies for Worship and AV should also reach Natasha and
   av@esherchurch.org. So a team's address field now takes a list.

   The list travels as a plain string, comma separated, because that is
   what every page and every sender already passes along ("replyTo"):
   nothing in between has to learn a new shape. It becomes an array only
   where it meets the mail service, which takes either.

   Anything that is not an address is dropped rather than refused, so one
   stray character cannot stop a rota going out; the page checks what is
   typed and says so there, where somebody can fix it.

     replyList(v)  -> ['a@b.org', 'c@d.org']   (array or string in)
     replyText(v)  -> 'a@b.org, c@d.org'       (the same, as stored and passed)

   At most MAX_REPLY_TO, because a reply-to header with a crowd in it is
   how a well-meant answer ends up somewhere nobody expected.
   =================================================================== */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The most addresses one reply-to may carry. */
export const MAX_REPLY_TO = 5;

/**
 * The addresses in what somebody typed or stored, in order, without
 * repeats and without anything that is not an address.
 * @param {string|string[]} v
 * @param {number} [max] how many to keep; Infinity to count them all
 * @returns {string[]}
 */
export function replyList(v, max) {
  const cap = typeof max === 'number' ? max : MAX_REPLY_TO;
  const raw = Array.isArray(v) ? v : String(v === null || v === undefined ? '' : v).split(/[;,]/);
  const out = [];
  for (const part of raw) {
    const a = String(part || '').trim().toLowerCase();
    if (!a || a.length > 200) continue;
    if (!EMAIL.test(a)) continue;
    if (out.indexOf(a) === -1) out.push(a);
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * The same list as it is stored and passed between pages: 'a@b, c@d'.
 * Empty when nothing in it was an address.
 * @param {string|string[]} v
 * @returns {string}
 */
export function replyText(v) {
  return replyList(v).join(', ');
}

/**
 * What was typed but is not an address, so a page can say which part is
 * wrong instead of silently dropping it.
 * @param {string|string[]} v
 * @returns {string[]}
 */
export function replyRejects(v) {
  const raw = Array.isArray(v) ? v : String(v === null || v === undefined ? '' : v).split(/[;,]/);
  return raw.map((p) => String(p || '').trim()).filter((p) => p && !EMAIL.test(p.toLowerCase()));
}
