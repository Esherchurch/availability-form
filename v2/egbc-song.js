/* ===================================================================
   FINDING A SONG BY THE TITLE SOMEBODY TYPED
   ===================================================================
   A song's document id is made from its title: lower case, spaces into
   hyphens. That was the only way the planners looked one up, so any song
   whose id did not match its title was invisible - no keys, no files, no
   "Available / Missing" line - and the page said nothing at all about why
   (Martin, 23 Dec 2026: "i selected the key and it isnt there").

   Ids drift for ordinary reasons. A record filed from a file name carries
   words the title does not ("...-king-of-heaven"). A capital letter in the
   id never matches, because the title is lowercased first. A title with a
   "/" in it can NEVER have a matching id, because a slash separates the
   parts of a path. And correcting a title in the library cannot move the
   record, since a document cannot be renamed - so the id keeps whatever it
   was given on the day.

   So: try the id, then fall back to the title field, then to normalized.
   Where more than one matches, the one with the most files wins, because
   that is the one with the music in it.
   =================================================================== */

import { doc, getDoc, collection, query, where, limit, getDocs }
  from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

/** The id a title would have, if the record were filed today. */
export const songSlug = (title) => String(title == null ? '' : title).toLowerCase().replace(/\s+/g, "-");

const mostFiles = (docs) => docs.length
  ? docs.map(d => d.data()).sort((a, b) => ((b.files || []).length - (a.files || []).length))[0]
  : null;

/**
 * The song a title means, or null.
 * @param {Object} db Firestore
 * @param {string} title as typed into the planner
 * @returns {Promise<Object|null>} the song's data
 */
export async function findSong(db, title) {
  const t = String(title == null ? '' : title).trim();
  if (!t) return null;

  /* The usual way, and the fast one. A slash would split the path, so an
     id holding one is skipped rather than thrown at Firestore. */
  const id = songSlug(t);
  if (id && !id.includes('/')) {
    const snap = await getDoc(doc(db, "songs", id));
    if (snap.exists()) return snap.data();
  }

  /* Filed under some other id: find it by what it calls itself. */
  const byTitle = await getDocs(query(collection(db, "songs"), where("title", "==", t), limit(5)));
  const hit = mostFiles(byTitle.docs);
  if (hit) return hit;

  /* Last chance: the searchable form of the title, which the library and
     the uploader both keep. */
  const byNorm = await getDocs(query(collection(db, "songs"), where("normalized", "==", t.toLowerCase()), limit(5)));
  return mostFiles(byNorm.docs);
}
