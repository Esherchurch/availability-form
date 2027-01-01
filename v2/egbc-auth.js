/* ===================================================================
   EGBC Suite — shared authentication and access control
   ===================================================================

   Include on every protected page, BEFORE your page script:

     <script src="https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js"></script>
     <script src="https://www.gstatic.com/firebasejs/10.12.2/firebase-auth-compat.js"></script>
     <script src="https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-compat.js"></script>
     <script src="egbc-auth.js"></script>

   Then gate the page:

     EGBCAuth.require({ team: 'kids' }).then(user => {
       // user.teams, user.roles, user.memberId, user.name
       startPage();
     });

   Or for a page anyone signed in may see:

     EGBCAuth.require().then(startPage);

   IMPORTANT: this hides things in the browser. It is convenience, not
   security. Firestore and Storage rules are what actually protect data,
   and they must check the same conditions independently.
   =================================================================== */

(function (global) {
  'use strict';

  var FIREBASE_CONFIG = {
    apiKey: "AIzaSyCl2enA5LPKrHcxYP1K64c1ZNK744RO9R4",
    /* On Church HQ's own address (egbc.churchhq.co.uk, 26 Oct 2026) sign-in
       runs through that address: the Worker (tools/cloudflare/) passes
       /__/auth/ on to firebaseapp.com, so Google's sign-in by redirect
       keeps working in browsers that block another site's storage.
       Everywhere else - github.io, localhost - exactly as before. */
    authDomain: /\.churchhq\.co\.uk$/i.test(location.hostname) ? location.host : "egbc-worship-planner.firebaseapp.com",
    projectId: "egbc-worship-planner",
    storageBucket: "egbc-worship-planner.firebasestorage.app",
    appId: "1:199442060489:web:7eaf85a76334c753db6918"
  };

  var LOGIN_PAGE = 'login.html';
  var HUB_PAGE = 'hub.html';

  /* Our own named app, never the default one.

     Several pages build their own Firebase with the modular SDK and call
     initializeApp themselves - SundayServicePlanner.html uses 10.7.1 with a
     three-key config, this file uses 10.12.2 compat with five. Compat scripts
     in the head always run before a page's module, whatever order they sit
     in, so taking the default app name meant the page then called
     initializeApp on an app that already existed with different options.
     Firebase throws app/duplicate-app for that, the module dies on its first
     line, and the page renders with none of its data - no speaker, no rota,
     no error anyone would notice.

     Keeping to our own app leaves every page's default app exactly as it was
     before the guard existed. */
  var APP_NAME = 'egbc';

  function ownApp() {
    for (var i = 0; i < firebase.apps.length; i++) {
      if (firebase.apps[i].name === APP_NAME) return firebase.apps[i];
    }
    return firebase.initializeApp(FIREBASE_CONFIG, APP_NAME);
  }

  var app = ownApp();
  var auth = firebase.auth(app);

  /* WHICH CHURCH (FINDINGS-churchhq H-6 step 2; the setup frame). A page is
     for one church's data, churches/{cid}/..., when a church is chosen:
     ?church=<id> chooses it (and is remembered on this device), and
     ?church=egbc forgets it. With none - EGBC, and every page today - the
     data is the top level, exactly as before. The sign-in must carry the
     church (its `churches` claim, functions/hq-directory.js): checked once
     signed in, and a church that is not the person's is forgotten. Until
     the address decides it (<church>.churchhq.co.uk, H-6 (a)).

     THE ADDRESS DECIDES IT (H-6 step 4; the events window). On
     <slug>.churchhq.co.uk the page is that church's, signed in or not, and
     ?church= and the device's choice are not used. The slug is the first
     guess (a church's id is its first slug); EGBCAuth.churchFromAddress()
     asks Church HQ's directory (hqSlugs/<slug>.churchId, readable by
     anyone) and corrects it, so a church that changed its address keeps
     working. On a local test, ?address=<slug> stands in for the address. */
  var NOT_CHURCH_HOSTS = ['egbc', 'www', 'account', 'hub', 'hq', 'app'];
  var ADDRESS = (function () {
    var h = String(location.hostname || '').toLowerCase(), m = /^([a-z0-9][a-z0-9-]{0,40})\.churchhq\.co\.uk$/.exec(h), s = m ? m[1] : '';
    if (!s && (h === 'localhost' || h === '127.0.0.1')) { try { s = new URLSearchParams(location.search).get('address') || ''; } catch (e) {} }
    return /^[a-z0-9][a-z0-9-]{0,40}$/.test(s) && NOT_CHURCH_HOSTS.indexOf(s) < 0 ? s : '';
  })();
  var CHURCH = (function () {
    var ok = function (v) { return /^[a-z0-9][a-z0-9-]{1,40}$/.test(String(v || '')) && v !== 'egbc'; };
    var asked = null;
    if (ADDRESS) return ADDRESS;
    try { asked = new URLSearchParams(location.search).get('church'); } catch (e) {}
    try {
      if (asked === 'egbc' || asked === '') { localStorage.removeItem('egbc-church'); return ''; }
      if (ok(asked)) { localStorage.setItem('egbc-church', asked); return asked; }
      var kept = localStorage.getItem('egbc-church');
      return ok(kept) ? kept : '';
    } catch (e) { return ok(asked) ? asked : ''; }
  })();
  /* A db that stays inside the church: the same .collection(), .doc(),
     .batch() and .runTransaction() as Firestore's, as the server's scopedDb
     (functions/church-scope.js). Batches and transactions take references,
     which already carry the church. The church is read on every call, so
     the address's answer from the directory (above) can correct it. */
  function scopedDb(raw) {
    var o = {
      raw: raw, app: raw.app,
      collection: function (name) { return raw.collection('churches').doc(CHURCH).collection(name); },
      doc: function (p) { return raw.doc('churches/' + CHURCH + '/' + String(p).replace(/^\/+/, '')); },
      batch: function () { return raw.batch(); },
      runTransaction: function (fn) { return raw.runTransaction(fn); },
      collectionGroup: function () { throw new Error('A collection group reaches every church: use the church\'s own collection.'); },
      enablePersistence: function () { return Promise.resolve(); },
      settings: function () {}
    };
    Object.defineProperty(o, 'churchId', { get: function () { return CHURCH; } });
    return o;
  }
  var rawDb = firebase.firestore(app);
  var db = CHURCH ? scopedDb(rawDb) : rawDb;

  /* The church the address names, from Church HQ's directory: resolves to
     its id; '' on an address that names none (EGBC's, today's, any local
     test); rejects with code 'not-found' for a church address nobody has.
     Public pages wait for it before their first read. Asked once. */
  var addressAnswer = null;
  function churchFromAddress() {
    if (!ADDRESS) return Promise.resolve('');
    if (addressAnswer) return addressAnswer;
    addressAnswer = rawDb.collection('hqSlugs').doc(ADDRESS).get().then(function (s) {
      var id = s.exists ? String((s.data() || {}).churchId || '') : '';
      if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(id)) { var e = new Error('This church’s address isn’t on Church HQ.'); e.code = 'not-found'; throw e; }
      /* a church whose address changed: its switches again, from its own data */
      if (id !== CHURCH) { CHURCH = id; loadFeatures(); }
      return id;
    });
    return addressAnswer;
  }
  if (ADDRESS) churchFromAddress().catch(function () {});

  /* A church's files are under churches/<id>/, the same path below it as
     EGBC's (storage.churches.rules is generated that way, and the server
     writes there: ra-report.js, canva.js, meeting-papers.js). The pages'
     Storage: EGBC's is Firebase's own; a church's is the same with every
     path put under the church, so a page changes nothing. A path that
     already carries the church (a fullPath kept from an upload, or one the
     server stored) is left as it is; a URL is a URL. */
  var rawStorage = null, churchStorage = null;
  function storageFor() {
    if (!rawStorage) rawStorage = firebase.storage(app);
    if (!CHURCH) return rawStorage;
    if (!churchStorage) churchStorage = {
      app: rawStorage.app, raw: rawStorage,
      ref: function (p) {
        var pre = 'churches/' + CHURCH + '/';
        p = String(p == null ? '' : p).replace(/^\/+/, '');
        return rawStorage.ref(!p ? pre.slice(0, -1) : p.indexOf(pre) === 0 ? p : pre + p);
      },
      refFromURL: function (u) { return rawStorage.refFromURL(u); },
      useEmulator: function (h, p) { return rawStorage.useEmulator(h, p); }
    };
    return churchStorage;
  }

  /* The hub's functions. Called over plain fetch with the ID token rather
     than through firebase-functions-compat, because that would be a fourth
     script tag on sixty-odd pages for one call. A callable's HTTP interface
     is simple enough: POST { data: {...} }, and the answer comes back as
     { result: {...} } or { error: {...} }. */
  var FUNCTIONS_REGION = 'europe-west2';
  var FUNCTIONS_BASE = 'https://' + FUNCTIONS_REGION + '-' + FIREBASE_CONFIG.projectId + '.cloudfunctions.net';

  /* A FUNCTION THAT IS NOT THERE MUST NOT HANG THE PAGE. fetch waits for
     ever by default, and "for ever" is what the events window saw: their
     emulators have no functions emulator, so the call went to a port nobody
     was listening on and addressbook.html never finished loading (F-118).
     Eight seconds is longer than a cold start and shorter than a person's
     patience. */
  var CALL_TIMEOUT_MS = 8000;

  function callFunction(name, data, timeoutMs) {
    return auth.currentUser.getIdToken().then(function (idToken) {
      var stop = null;
      var opts = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken },
        /* A church's page says which church (the server checks it against
           the sign-in, functions/church-scope.js). */
        body: JSON.stringify({ data: CHURCH && !(data && data.churchId) ? Object.assign({ churchId: CHURCH }, data || {}) : (data || {}) })
      };
      /* AbortController is everywhere we support, but a page that cannot
         abort should still send rather than refuse to work. */
      if (typeof AbortController !== 'undefined') {
        var ac = new AbortController();
        opts.signal = ac.signal;
        stop = setTimeout(function () { ac.abort(); }, timeoutMs || CALL_TIMEOUT_MS);
      }
      return fetch(FUNCTIONS_BASE + '/' + name, opts).then(function (r) {
        if (stop) clearTimeout(stop);
        return r;
      }, function (e) {
        if (stop) clearTimeout(stop);
        throw e;
      });
    }).then(function (r) {
      return r.json();
    }).then(function (body) {
      if (body && body.error) {
        var e = new Error((body.error && body.error.message) || 'refused');
        /* THE REASON, NOT JUST THE WORDS. A callable's refusal carries a
           status - FAILED_PRECONDITION, PERMISSION_DENIED - and this threw
           it away, so every caller could only say "that did not work".
           Carried across in the shape the Firebase SDK uses, which is what
           hub-app.js's calendarProblem() already reads, so one function can
           read either. The message is untouched: nothing that catches this
           today behaves differently. */
        if (body.error.status) {
          e.code = String(body.error.status).toLowerCase().replace(/_/g, '-');
        }
        throw e;
      }
      return (body && body.result) || {};
    });
  }

  /* Local rules testing. Only ever fires when the pages are served from
     localhost, so this is inert on GitHub Pages and safe to ship.
     See EMULATOR.md. */
  if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
    try {
      /* 8181, not 8080: firebase.json moved the Firestore emulator off 8080
         because the monitor bridge sits there, and this line stayed behind -
         so every page served from localhost was pointed at the wrong port and
         silently failed to reach the emulator. The test harness already reads
         the port out of firebase.json; a page cannot, so the number is here. */
      /* A page served from localhost:5601 belongs to the events window,
         which runs its own emulators (firebase.events.json) so its test data
         never meets the main window's. Every other localhost port keeps
         8181 / 9099 / 9199 exactly as before. Same rule in egbc-db.js. */
      var EMU = location.port === '5601'
        ? { firestore: 8182, auth: 9098, storage: 9198 }
        : { firestore: 8181, auth: 9099, storage: 9199 };
      /* rawDb, not db: a church's db is a wrapper with no useEmulator, and
         the throw left a localhost church page talking to the live project. */
      rawDb.useEmulator('localhost', EMU.firestore);
      /* disableWarnings: the Firebase SDK pins a red "Running in emulator
         mode" bar to the bottom of the page. It is the SDK's own, it only
         ever appears against the emulator, and it is never on a real
         phone - but it sits on top of the app's tab bar in every
         screenshot, which §7e says nothing may. Off here so a picture
         shows the app rather than the SDK's warning. */
      auth.useEmulator('http://localhost:' + EMU.auth, { disableWarnings: true });
      /* Storage was missing from this list, so every upload made from a
         page served on localhost went to the LIVE bucket - the knowledge
         base videos, the team shelf, banners, and now event pictures.
         Firestore and Auth were pointed at the emulator and Storage was
         not, which is the worst of both: development looks local and the
         files are not.
         Guarded, because not every page loads the storage SDK; where it is
         absent there is nothing to point anywhere. */
      if (firebase.storage) firebase.storage(app).useEmulator('localhost', EMU.storage);
      FUNCTIONS_BASE = 'http://localhost:' + (location.port === '5601' ? 5102 : 5101)
                     + '/' + FIREBASE_CONFIG.projectId + '/' + FUNCTIONS_REGION;
      console.info('EGBCAuth: using local emulators');
    } catch (e) {
      console.warn('EGBCAuth: emulator not available', e.message);
    }
  }

  var currentUser = null;
  var currentProfile = null;

  /* ---- Teams -------------------------------------------------------
     Adding a team here makes it available everywhere: the hub filter,
     the admin screen, and the page registry.                          */

  /* ---- Teams -------------------------------------------------------
     These MUST match the values already stored in addressBook.markers
     and events.teams. Planner, CoreTeamApp, EmailBuilder2, the Sunday
     Service Planner and view-only-rota all match on these exact strings.
     Changing one here without changing it there breaks the rota.

     "Kids Church", "Lazers" and "ReNu" are the new values.

     A team with a `parent` is still a real marker - view-only-rota.html
     filters on markers.includes('Choir') - but it gets no tab of its own in
     the hub. Its members see the parent team's pages instead.

     Core Team is a team like any other - it has its own charter, its own
     pages and its own tab. Administrator rights are a separate thing
     entirely, set by `adminFor` and `masterAdmin` on the address book
     record, so being on Core Team does not by itself grant them.            */

  /* `under18` — WORKS WITH UNDER-18s (NEXT-BRIEF §24, Martin, 10 Oct 2026).
     Nobody goes on a ticked team's rota slot without an in-date DBS check
     and safeguarding training, or an exception recorded with a reason.

     THE RULES CANNOT READ THIS FILE, so firestore.rules carries the same
     five names in under18Teams(). Two copies of one truth is how a gate
     quietly stops covering a team, so tests/check-under18-teams-agree.mjs
     reads both and fails if they ever differ. Add a team in one place and
     that check tells you about the other.

     CRECHE IS NOT A TEAM. Martin's list names it, but the address book
     holds it as roles inside Kids Church - "Leader (Creche)" and "Assistant
     (Creche)" - so ticking Kids Church already covers every creche worker.
     Nothing was invented to match the list. */
  var TEAMS = {
    /* board: the pin board the team shares (worshipBoardState/<board>;
       Teams & groups, "Pin board"). EGBC's grouping: Worship, AV and Choir
       share one; the others have their own. */
    'Worship Team':  { label: 'Worship',      colour: '#3d6263', board: 'state' },
    'AV Team':       { label: 'AV',           colour: '#4a5f7a', board: 'state' },
    'Choir':         { label: 'Choir',        colour: '#7a4a5f', parent: 'Worship Team', board: 'state' },
    'Youth Worship': { label: 'Youth',        colour: '#5f7a4a', under18: true, board: 'youth' },
    'Kids Church':   { label: 'Kids Church',  colour: '#7a5f4a', under18: true, board: 'kids-church' },
    'Lazers':        { label: 'Lazers',       colour: '#8a4a3d', under18: true, board: 'lazers' },
    'ReNu':          { label: 'ReNu',         colour: '#3d6b5f', under18: true, board: 'renu' },
    /* CORE TEAMS COVER CHOSEN TEAMS (FINDINGS-churchhq H-15, Martin, 26 Oct
       2026: "a kids church and youth core team and a worship core team.
       They need to be independent"). Being on one counts as being on the
       teams in its coreFor, and nothing else; its leaders and admins lead
       and administer those teams. A core team covering an under-18s team
       works with under-18s itself (Martin's answer 1). Core Team keeps its
       id; it is the WORSHIP core team. */
    'Core Team':     { label: 'Worship Core Team', colour: '#6b4a7a', coreFor: ['Worship Team', 'AV Team', 'Choir'], board: 'core-team' },
    'Kids & Youth Core Team': { label: 'Kids & Youth Core Team', colour: '#7a6b4a', under18: true,
                       coreFor: ['Kids Church', 'Lazers', 'ReNu', 'Youth Worship'] },
    /* A3, for the events window: the people who fix things. The colour is
       the one the approved app mock-up uses for the Maintenance space
       (--maint), so the hub and the app agree about it. */
    'Maintenance':   { label: 'Maintenance',  colour: '#4f5a66' }
  };

  /* ---- Each team's skills and rota places: EGBC's, as the FALLBACK ----
     A church keeps two lists on each team (Teams & groups):
       skills  what a person can do, in order: the address book's ticks
               ("Guitar", "Singer", "Helper")
       places  the rota places the team fills, in order, each naming the
               skill it needs: { name: '2nd Keys', skill: 'Keyboard' }.
               skill '' = filled by hand only ("Other").
     A place belongs to the team listing it; it is filled by people with
     its skill. Nothing stored: these, so EGBC needs no data. Written as
     [place, skill] pairs here for reading; the stored shape is objects.

     Display-only keys, used only while a team keeps these built-in lists:
       strong  ticks drawn in the brand colour (the leading and AV ones)
       labels  a tick's words, when not its name
       starts  the places a week gets when the team is ticked on it
       note    the address book's words above and below the ticks
     `aliases` always apply: an old tick read under its skill's name
     ("Sing" is "Singer"), so nobody re-ticks; the next save of that person
     stores the new name. One table, here, for the whole hub.

     functions/rota-feed.js keeps the same place names for the calendar
     feeds, since the server cannot read this file. */
  var TEAM_SKILLS = {
    'Worship Team': {
      skills: ['Worship Leader', 'Sound', 'Words', 'Cameras', 'Singer', 'Guitar', 'Keyboard', 'Drums', 'Bass', 'Congas',
        'Percussion', 'Violin', 'Trumpet', 'Synth', 'Electric Guitar'],
      places: [['Worship Leader', 'Worship Leader'], ['Keyboard', 'Keyboard'], ['Guitar', 'Guitar'], ['Drums', 'Drums'],
        ['Bass', 'Bass'], ['Violin', 'Violin'], ['Congas', 'Congas'], ['2nd Guitar', 'Guitar'], ['2nd Keys', 'Keyboard'],
        ['Electric Guitar', 'Electric Guitar'], ['Oboe', ''], ['Trumpet', 'Trumpet'], ['Cahon', ''],
        ['Singer 1', 'Singer'], ['Singer 2', 'Singer'], ['Singer 3', 'Singer'], ['Singer 4', 'Singer'], ['Singer 5', 'Singer'],
        ['Backing Singers', 'Singer'], ['Other', ''], ['Other 2', ''], ['Other 3', '']],
      strong: ['Worship Leader', 'Sound', 'Words', 'Cameras'],
      aliases: { 'Sing': 'Singer' },
      /* group: places that hold the whole group rather than one person. */
      group: ['Backing Singers']
    },
    'AV Team': {
      skills: ['Sound', 'Words', 'Cameras'],
      places: [['Sound', 'Sound'], ['Words', 'Words'], ['Cameras', 'Cameras']],
      strong: ['Sound', 'Words', 'Cameras']
    },
    /* Choir is a part of Worship (parent), so its place counts as Worship's.
       The whole choir sings it, so it needs no skill. */
    'Choir': { skills: [], places: [['Choir', '']], group: ['Choir'] },
    'Kids Church': {
      skills: ['Session Leader', 'Leader (Younger)', 'Leader (Older)', 'Leader (Creche)',
        'Assistant (Younger)', 'Assistant (Older)', 'Assistant (Creche)', 'Helper'],
      places: [['Session Leader', 'Session Leader'], ['Leader (Younger)', 'Leader (Younger)'], ['Leader (Older)', 'Leader (Older)'],
        ['Leader (Creche)', 'Leader (Creche)'], ['Assistant (Younger)', 'Assistant (Younger)'], ['Assistant (Older)', 'Assistant (Older)'],
        ['Assistant (Creche)', 'Assistant (Creche)'], ['Helper 1', 'Helper'], ['Helper 2', 'Helper'], ['Helper 3', 'Helper'],
        ['Helper 4', 'Helper'], ['Helper 5', 'Helper']],
      labels: { 'Leader (Creche)': 'Leader \u2014 Cr\u00e8che', 'Assistant (Creche)': 'Assistant \u2014 Cr\u00e8che' },
      /* The standard Sunday: one Session Leader and two helpers. */
      starts: ['Session Leader', 'Helper 1', 'Helper 2'],
      note: ['Younger = Nursery, Reception, Y1, Y2 \u00b7 Older = Y3, Y4, Y5 \u00b7 Cr\u00e8che = under 3s.',
        'Helpers are not tied to a group \u2014 which group they take is decided when the week is planned.']
    }
  };
  /* start: the place is in the team's standard week (starts above). */
  var pairs = function (list, starts) {
    return list.map(function (p) { return { name: p[0], skill: p[1], start: (starts || []).indexOf(p[0]) !== -1 }; });
  };
  Object.keys(TEAM_SKILLS).forEach(function (t) {
    if (!TEAMS[t]) return;
    TEAMS[t].skills = TEAM_SKILLS[t].skills.slice();
    TEAMS[t].places = pairs(TEAM_SKILLS[t].places, TEAM_SKILLS[t].starts);
  });

  /* ---- Teams as data (APP-A1 §4, steps 1-2) -------------------------

     The office manages teams and groups in a `teams` collection, keyed by
     the team's NAME exactly as the rules spell it. The table above stays as
     the FALLBACK, for the moment before the read lands and for a page
     opened with no connection - a page that cannot draw its own team's
     colour is worse than one drawing last week's.

     A GROUP IS A TEAM WITH rota: false (NEXT-BRIEF §25): Church office,
     Bookings, Elders, Finance. It has no rota and no space of its own; what
     it carries is `runs`, the Running things tabs its members see.

     ONE READ, CACHED. Every page loads this file, and a second read per
     page would be sixty reads a visit for a list that changes twice a year.

     WHAT THIS DOES NOT DO: it never grants anything. A team appearing here
     gives nobody access - `markers` on an address book record is still the
     only switch, and firestore.rules never reads this collection. */
  var teamsLoaded = false;
  var teamsPromise = null;

  /* "EVERYONE" (Martin, 15 Oct 2026): what a church member on no team sees.
     A Home choice for everybody, and a "View the site as" choice. Not a team:
     nobody is ever ticked into it. */
  var EVERYONE = '__everyone';
  function vaEsc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  /* Teams to offer as a choice, in the church's order (teams/{id}.order,
     then the label): no sub-teams, nothing archived. */
  function teamChoices(ids) {
    return ids.filter(function (t) { return TEAMS[t] && !TEAMS[t].parent && !TEAMS[t].archived; })
      .sort(function (a, b) {
        var oa = typeof TEAMS[a].order === 'number' ? TEAMS[a].order : 999, ob = typeof TEAMS[b].order === 'number' ? TEAMS[b].order : 999;
        return oa - ob || String(TEAMS[a].label || a).localeCompare(String(TEAMS[b].label || b));
      });
  }

  function listsStored(d) { return Array.isArray(d.skills) || Array.isArray(d.places); }
  function cleanSkills(list) {
    return (Array.isArray(list) ? list : []).filter(function (s) { return typeof s === 'string' && s; });
  }
  function cleanPlaces(list) {
    return (Array.isArray(list) ? list : []).filter(function (p) { return p && typeof p.name === 'string' && p.name; })
      .map(function (p) { return { name: p.name, skill: typeof p.skill === 'string' ? p.skill : '', start: p.start === true }; });
  }

  function mergeTeam(id, d) {
    var base = TEAMS[id] || {};
    TEAMS[id] = {
      label:    d.label || d.name || base.label || id,
      colour:   d.colour || base.colour || '#3d6263',
      tint:     d.tint || base.tint,
      parent:   d.parent || base.parent || undefined,
      rota:     d.rota !== false,
      tabs:     Array.isArray(d.tabs) ? d.tabs : base.tabs,
      runs:     Array.isArray(d.runs) ? d.runs : (base.runs || []),
      under18:  d.under18 === true || base.under18 === true,
      order:    typeof d.order === 'number' ? d.order : base.order,
      archived: d.archived === true,
      /* H-15: the teams this one is the core team for (Teams & groups). */
      coreFor:  Array.isArray(d.coreFor) ? d.coreFor.slice() : (base.coreFor || []),
      /* Its pin board ('' = none; Teams & groups, 26 Oct 2026). */
      board:    typeof d.board === 'string' ? d.board : (base.board || ''),
      /* Its skills and rota places (Teams & groups), saved together; none
         stored keeps the built-in ones. */
      skills:   listsStored(d) ? cleanSkills(d.skills) : (base.skills || []),
      places:   listsStored(d) ? cleanPlaces(d.places) : (base.places || []),
      listsStored: listsStored(d),
      /* Its own logo and display title (Teams & groups), for the pages and
         apps that show the team as itself; '' = the church's logo and the
         team's label. */
      logoUrl:  typeof d.logoUrl === 'string' ? d.logoUrl : (base.logoUrl || ''),
      title:    typeof d.title === 'string' ? d.title : (base.title || '')
    };
    if (!TEAMS[id].parent) delete TEAMS[id].parent;
    if (!TEAMS[id].coreFor.length) delete TEAMS[id].coreFor;
  }

  /* The teams a set of teams covers as core teams (H-15). Only one step:
     a core team never covers another core team's teams through it. */
  function coversOf(teams) {
    var out = [];
    (teams || []).forEach(function (t) {
      ((TEAMS[t] && TEAMS[t].coreFor) || []).forEach(function (c) { if (out.indexOf(c) === -1 && (teams || []).indexOf(c) === -1) out.push(c); });
    });
    return out;
  }
  /* WHAT A PAGE'S GUARD DECIDES (data-team, data-role, data-admin,
     data-also-team, data-master, data-any-team), for an active person:
     null to let them in, or [title, message] for the "not for you" card.
     require() refuses with it, and guardVerdict() asks it without loading
     the page (the access matrix, H-16), so the two can never disagree. */
  function guardRefusal(opts, profile) {
    /* Pages open to anyone who administers something - the address
       book, for instance, where Karen manages Kids Church and the
       Core Team manage Worship and AV. */
    /* "OR anybody on this team" (opts.alsoTeam). adminAny and
       team are ANDed below, which cannot express "an admin OR
       the Church office" - what the church details page needs
       now the church's bank details live on it. Worked out
       before either refusal, because it waives both. */
    var alsoOk = !!opts.alsoTeam && String(opts.alsoTeam).split(',').some(function (t) {
      return EGBCAuth.inTeam(t.trim());
    });
    /* data-also-job: "...or anybody on a team doing this job" (team jobs,
       H-9; Comms' EmailBuilder2.html by the office job). */
    if (!alsoOk && opts.alsoJob) alsoOk = String(opts.alsoJob).split(',').some(function (j) {
      return EGBCAuth.myJobs().indexOf(j.trim()) !== -1;
    });

    /* data-master: master admins and nobody else (the reviewing
       window, 21 Oct 2026: Church settings opened for any area
       admin by its address). No team or group waives it, and View
       as counts as the person being viewed (isMaster honours it). */
    if (opts.master && !EGBCAuth.isMaster()) {
      return ['Master admins only',
        opts.masterWhy || 'This page holds the whole church’s settings, so only a master admin can open it.'];
    }

    /* data-job: the teams doing one of these jobs, and master admins. */
    if (opts.job && !alsoOk && !EGBCAuth.isMaster() && !String(opts.job).split(',').some(function (j) {
      return EGBCAuth.myJobs().indexOf(j.trim()) !== -1;
    })) {
      var JOB_WORDS = { office: 'the church office', trustees: 'the trustees', finance: 'the people who look after the money',
        buildings: 'the people who look after the buildings', leadership: 'the church\u2019s leaders' };
      var j0 = String(opts.job).split(',')[0].trim();
      return ['No access to this page', 'This page is for ' + (JOB_WORDS[j0] || 'the people who do this job in the church') +
        '. If you think you should have access, ask the church office.'];
    }

    if (opts.adminAny && !EGBCAuth.isAdmin() && !alsoOk) {
      return ['Admins only',
        'This page is for people who manage a team. If you think you should ' +
        'have access, ask a member of the Core Team.'];
    }

    /* ON ANY TEAM (opts.anyTeam): team things - videos, resources,
       pin boards - are for the people who serve, not for a member on
       no team (Martin, 15 Oct 2026). effectiveTeams and adminAreas
       honour "View the site as", so "Everyone" is turned away too. */
    if (opts.anyTeam && !alsoOk && !EGBCAuth.isMaster()
        && !EGBCAuth.effectiveTeams().length
        && !((EGBCAuth.adminAreas ? EGBCAuth.adminAreas() : profile.adminFor) || []).length
        /* A parent whose child is in a group reads that group's board
           (6c): familyGroups, put on their record by the server. */
        && !(!(EGBCAuth.viewingAs && EGBCAuth.viewingAs()) && (profile.familyGroups || []).length)) {
      return ['For the church’s teams',
        'This page is for people who serve on one of the church’s teams. ' +
        'If you have joined a team, ask its leader to add you.'];
    }

    /* data-leads: Book a room's people (EGBCAuth.mayBookRoom) - team
       leaders, core teams, the office and the bookings admins. */
    if (opts.leadsOrCore && !alsoOk && !EGBCAuth.mayBookRoom()) {
      return ['For team leaders and core teams',
        'This is for the people who lead a team, the core teams and the office. ' +
        'If you need it, ask your team leader.'];
    }

    /* A page can name more than one team, comma separated. The rota
       planner is the reason: it is one file holding every
       department's rota, so Karen has to be able to open it for Kids
       Church without being on the worship team. Being on - or
       administering - any one of the listed teams is enough. */
    var wanted = opts.team ? String(opts.team).split(',').map(function (t) {
      return t.trim();
    }).filter(Boolean) : [];

    var mayEnter = alsoOk || !wanted.length || EGBCAuth.isOwner() ||
      wanted.some(function (t) {
        return EGBCAuth.inTeam(t) || EGBCAuth.isAdminOf(t);
      });

    if (!mayEnter) {
      return ['No access to this page',
        /* The label already carries the noun where it needs one -
           "Core Team", "Kids Church" - so appending "team" produced
           "the Core Team team". */
        'This page is for ' + labelList(wanted) +
        ', and you are not on ' + (wanted.length > 1 ? 'any of those teams.' : 'that team.')];
    }

    /* The team check above lets a master admin through. This one did
       not, so a master admin was refused any page marked
       data-role="leader" - which is most of the build tools.

       roleAtLeast only honours roles.owner, and master admin is held
       in a separate field (masterAdmin), so it can never see it. The
       team's own admin passes too: Karen administering Kids Church
       should clear a leader gate on a Kids Church page. */
    var hasRank = !opts.role || !wanted.length || EGBCAuth.isOwner() ||
      wanted.some(function (t) {
        return roleAtLeast(profile.roles, t, opts.role) || EGBCAuth.isAdminOf(t)
          /* A core team clears its own teams' leader gates, as Core
             Team cleared Worship & AV's on the old portal (H-15). */
          || (opts.role === 'leader' && coversOf(EGBCAuth.effectiveTeams()).indexOf(t) !== -1);
      });

    if (!hasRank) {
      return ['Not enough permissions',
        'This page needs ' + opts.role + ' access for ' + labelList(wanted) + '.'];
    }
    return null;
  }

  /* ---- Google Identity Services, for the installed app ---------------- */
  /* The project's web client (Google Cloud > Credentials: "Web client (auto
     created by Google Service)"), the one Firebase's Google sign-in uses, so
     its ID tokens are the ones Firebase accepts. Its JavaScript origins must
     include every address the hub is installed from. */
  var GOOGLE_WEB_CLIENT = '199442060489-l8j4f9p55qos14tva2bi1u9vd70p0l5f.apps.googleusercontent.com';
  var gisLoading = null;
  function loadGis() {
    if (global.google && global.google.accounts && global.google.accounts.id) return Promise.resolve(global.google);
    if (gisLoading) return gisLoading;
    gisLoading = new Promise(function (ok, no) {
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = function () { (global.google && global.google.accounts && global.google.accounts.id) ? ok(global.google) : no(new Error('Google sign-in did not load.')); };
      s.onerror = function () { gisLoading = null; no(new Error('Google sign-in could not be reached.')); };
      document.head.appendChild(s);
    });
    return gisLoading;
  }

  /* ---- Permissions (H-14) -------------------------------------------- */
  var TEAM_ADDR = {};
  var PERMS = { ready: false, promise: null, perms: null, jobs: null, set: {}, exceptions: [], pastor: '' };
  function localDayIso() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  /* Alongside this file, with its own stamp, like egbc-core-meetings.js's video loader. */
  function sibling(name, stamp) {
    if ((name === 'egbc-team-jobs.js' && global.EGBCTeamJobs) || (name === 'egbc-permissions.js' && global.EGBCPermissions)
        || (name === 'egbc-services.js' && global.EGBCServices) || (name === 'egbc-setup.js' && global.EGBCSetup)
        || (name === 'egbc-parts.js' && global.EGBCParts)) return Promise.resolve();
    return new Promise(function (done) {
      var me = document.querySelector('script[src*="egbc-auth.js"]');
      var base = me ? me.getAttribute('src').split('egbc-auth.js')[0] : '';
      var s = document.createElement('script');
      s.src = base + name + "?v=" + stamp;
      s.onload = done; s.onerror = done;
      document.head.appendChild(s);
    });
  }
  function loadPerms() {
    if (PERMS.promise) return PERMS.promise;
    var get = function (c, d) { return db.collection(c).doc(d).get().then(function (s) { return s.exists ? s.data() : null; }, function () { return null; }); };
    var uid = currentUser && currentUser.uid;
    /* The trustee and prayer team settings only name a team, so they only
       matter to someone on one. Anybody else (a young person on the Youth
       Hub, a safeguarding lead on no team) isn't asked: the rules refuse
       them those reads, and the answer for them is "neither" anyway (the
       Stage 3 audit, 5 Nov 2026: every Youth Hub screen recorded a refused
       read). The page shell asks before the profile is known: then a
       young person's code sign-in says so itself (claim youth), and
       someone signed out isn't asked either; anyone else is asked as before. */
    var p = currentProfile;
    var onTeam = p ? Promise.resolve(p.status === 'active' && ((p.teams || []).length > 0
                 || (p.adminFor || []).length > 0 || p.masterAdmin === true))
      : !currentUser ? Promise.resolve(false)
      : currentUser.getIdTokenResult().then(function (t) { return !(t && t.claims && t.claims.youth); }, function () { return true; });
    var ifOnTeam = function (c, d) { return onTeam.then(function (yes) { return yes ? get(c, d) : null; }); };
    PERMS.promise = Promise.all([
      sibling('egbc-team-jobs.js', '202610261800').then(function () { return sibling('egbc-permissions.js', '202610272330'); }),
      get('churchSettings', 'permissions'), get('churchSettings', 'teamJobs'),
      get('paymentSettings', 'public'), ifOnTeam('safeguardingSettings', 'defaults'), ifOnTeam('prayerSettings', 'main'),
      /* The Pastor (Team emails): readable by master admins and the Pastor
         only, so for anybody else this is null - which is the answer. */
      get('teamMailSettings', 'main'),
      uid ? db.collection('permissionExceptions').where('uid', '==', uid).get().then(function (s) { return s.docs.map(function (d) { return d.data(); }); }, function () { return []; }) : Promise.resolve([])
    ]).then(function (r) {
      PERMS.perms = r[1]; PERMS.jobs = r[2];
      PERMS.set = {};
      if (r[3] && r[3].moneyTeam !== undefined) PERMS.set.moneyTeam = r[3].moneyTeam;
      if (r[4] && r[4].trusteeTeam !== undefined) PERMS.set.trusteeTeam = r[4].trusteeTeam;
      if (r[5] && r[5].prayerTeam !== undefined) PERMS.set.prayerTeam = r[5].prayerTeam;
      PERMS.pastor = (r[6] && r[6].pastor) || '';
      PERMS.exceptions = r[7] || [];
      PERMS.ready = true;
      return PERMS;
    });
    return PERMS.promise;
  }

  /* PIN BOARDS COME FROM THE TEAMS (26 Oct 2026; Martin: a pin board is
     for everyone on that team, never leaders-only, and nobody else). Each
     board is the teams that share it; a board of under-18s groups is
     moderated (a young person suggests, an adult puts it up). */
  function boards() {
    var by = {};
    Object.keys(TEAMS).forEach(function (t) {
      var b = TEAMS[t].board;
      if (!b || TEAMS[t].archived) return;
      (by[b] = by[b] || { doc: b, teams: [], title: '' }).teams.push(t);
    });
    return Object.keys(by).map(function (k) {
      var b = by[k];
      b.title = (TEAMS[b.teams[0]] || {}).label || b.teams[0];
      b.moderated = b.teams.every(function (t) { return TEAMS[t] && TEAMS[t].under18; });
      return b;
    });
  }

  /* The core teams that cover this team. */
  function coreTeamsFor(team) {
    return Object.keys(TEAMS).filter(function (t) { return (TEAMS[t].coreFor || []).indexOf(team) !== -1; });
  }

  /* WHICH SITES THIS PERSON LOOKS AFTER THE BOOKINGS FOR.

     A site's bookings admin can already decide that site's bookings - the
     rules say so - so refusing them the Bookings tab would be a tab missing
     from somebody doing the work (F-141.4, and NEXT-BRIEF §25 says to give
     it to them). bookingSettings is one small document per site and is
     readable by anyone active, so this is a cheap read; it is cached like
     the teams, and it never rejects. */
  var bookingsAdminOf = [];
  /* The buildings this person leads for health and safety or fire safety
     (raSiteRoles: hsLead, hsDeputy, fireLead; the events window's F-299). */
  var buildingLeadOf = [];
  /* Leads a Sunday group, planner group or small group (leaderIds; the
     events window's F-304: they read their activity's safeguarding risks),
     and is named a data protection lead (dataSettings/main.leads, F-307). */
  var groupLeader = false, dataLead = false;
  /* The children's register and check-in (the access matrix, proposal 3):
     a kids lead is an admin of a team a site's kids settings name (as the
     pages decide), and a group leader leads a kidsGroups group. */
  var kidsGroupLeader = false, kidsTeams = [], kidsSessionLeader = false;

  /* THE PEOPLE WHO LOOK AFTER SERMONS AND WATCH (sermonShow/access, the
     events window's; the rules' sermonAdmin()). Read once with the profile
     so the Menu can offer "Watch" to them without a read of its own.
     Unread means "not one" - the safe way round. */
  /* THE SAFEGUARDING LEAD AND DEPUTY (the rules' sgLeadOrDeputy()), so the
     Menu can offer them "Care & support: what has come in". Unread means
     "not one". */
  var careLead = false, sgLead = false;
  /* Meetings' own parts already read this page (the meetings split). */
  var MEETING_CACHE = {};
  /* Pastoral visits (F-308): named in Who gets told for pastoral concerns
     (keeps the visitors' list), and on that list (reads the visits). */
  var pastoralLead = false, pastoralVisitor = false;
  function loadCareLead(memberId) {
    if (!memberId) { careLead = false; return Promise.resolve(false); }
    /* careRouting/status, kept by the server: the lead and deputy, readable
       by anyone signed in - the safeguarding settings are a volunteer's. */
    var lead = db.collection('careRouting').doc('status').get().then(function (d) {
      sgLead = ((d.exists && d.data().leadIds) || []).indexOf(memberId) !== -1;
      return sgLead;
    });
    /* Named in "Who gets told" for requests for care or pastoral concerns. */
    var named = db.collection('careRouting').doc('main').get().then(function (d) {
      var r = d.exists ? (d.data() || {}) : {};
      pastoralLead = ((r.pastoral || {}).memberIds || []).indexOf(memberId) !== -1;
      return ['care', 'pastoral'].some(function (k) { return ((r[k] || {}).memberIds || []).indexOf(memberId) !== -1; });
    });
    db.collection('pastoralSettings').doc('main').get().then(function (d) {
      pastoralVisitor = d.exists && (d.data().visitorIds || []).indexOf(memberId) !== -1;
    }).catch(function () {});
    return Promise.all([lead.catch(function () { return false; }), named.catch(function () { return false; })])
      .then(function (x) { careLead = !!(x[0] || x[1]); return careLead; });
  }

  /* THE MONEY TEAM'S NAME (F-200): paymentSettings/public.moneyTeam, which
     anyone may read; 'Finance' until a master admin renames it. For the
     Menu's Payments. */
  /* THE TRUSTEES' TEAM (safeguardingSettings/defaults.trusteeTeam, "Elders"
     unless set; the rules' sgTrusteeTeam()), for the Menu's Safeguarding
     risks (F-268). Read only by somebody the rules let read the settings
     (volunteer(): on a team, an admin, or a master admin); anybody else is
     not a trustee, and is not sent to be refused. */
  var trusteeTeam = 'Elders';
  function loadTrusteeTeam(profile) {
    var p = profile || {};
    if (!(p.masterAdmin === true || (p.teams || []).length || (p.adminFor || []).length)) { trusteeTeam = 'Elders'; return Promise.resolve(); }
    return db.collection('safeguardingSettings').doc('defaults').get().then(function (s) {
      trusteeTeam = String((s.exists && s.data().trusteeTeam) || 'Elders');
    }, function () { trusteeTeam = 'Elders'; });
  }

  var moneyTeam = 'Finance';
  function loadMoneyTeam() {
    return db.collection('paymentSettings').doc('public').get().then(function (s) {
      moneyTeam = String((s.exists && s.data().moneyTeam) || 'Finance');
    }, function () { moneyTeam = 'Finance'; });
  }

  /* WHAT THIS CHURCH USES (HANDOVER-MAIN rule 12; NEXT-BRIEF item 14; the
     events window's F-230). churchSettings/features holds a master admin's
     switches, { name: true|false }. A feature with no switch stored takes
     its default: on for everything built before the switches existed, OFF
     for the add-ons, so a new add-on never turns up at a church that has
     not asked for it. Read with the profile, so the Menu draws once and
     right; EGBCAuth.uses(name) answers, and EGBCChurch.uses asks it. */
  var FEATURES = [
    /* On unless the church switches it off: everything built before the
       switches existed, so nothing anybody uses today disappears. */
    { name: 'care', label: 'Care & support', on: true },
    { name: 'prayer', label: 'Prayer requests', on: true },
    { name: 'notifications', label: 'Notifications (phones and computers)', on: true },
    { name: 'watch', label: 'Watch & Listen', on: true },
    { name: 'sermons', label: 'Sermons and the podcast', on: true },
    { name: 'giftAid', label: 'Gift Aid', on: true },
    { name: 'teamMail', label: 'Team email addresses', on: true },
    { name: 'rotaReports', label: 'Rota reports', on: true },
    { name: 'preachingPlan', label: 'Preaching plan', on: true },
    { name: 'pictureLibrary', label: 'Picture library', on: true },
    { name: 'publicWhatson', label: 'Public What\u2019s on', on: true },
    { name: 'sundaysInWhatsOn', label: 'Sunday services in What\u2019s on', on: true },
    { name: 'newHere', label: '\u201cI\u2019m new here\u201d', on: true },
    { name: 'usualPeople', label: 'Usual people on the rota', on: true },
    { name: 'screenPaging', label: 'Paging parents on the screen', on: true },
    /* EVERY PART HAS A SWITCH (the reviewing window, 20 Oct 2026), so a
       church can switch off what it does not use - it goes from the Menu,
       the app and Home; nothing is deleted. On at EGBC, as everything. */
    { name: 'maintenance', label: 'Maintenance', on: true },
    { name: 'events', label: 'Events: sign-ups, check-in, registers and headcounts', on: true },
    { name: 'roomBookings', label: 'Room bookings and hire', on: true },
    { name: 'kids', label: 'Kids: the children\u2019s register, Sunday check-in and labels', on: true },
    { name: 'smallGroups', label: 'Small groups', on: true },
    { name: 'forms', label: 'Forms', on: true },
    { name: 'payments', label: 'Payments and Give', on: true },
    { name: 'safeguarding', label: 'Safeguarding: DBS and training', on: true },
    { name: 'pinBoards', label: 'Pin boards', on: true },
    { name: 'meetings', label: 'Meetings', on: true },
    { name: 'notices', label: 'Notices', on: true },
    { name: 'churchShow', label: 'ChurchShow', on: true },
    { name: 'availability', label: 'Availability form', on: true },
    /* THE ADD-ONS (addOn: true). Martin, 19 Oct 2026: at EGBC every switch
       starts ON, add-ons included; a new church's add-ons can start off
       (that is what addOn marks, for when there is more than one church).
       Building compliance too, now that the events window's gate is live
       (6f3ab9b2: nothing private is saved before switch-over). */
    { name: 'sessionPlanner', label: 'Session planner', on: true, addOn: true },
    { name: 'buildingCompliance', label: 'Building checks', on: true, addOn: true },
    /* The reminders and the monthly summary go to the office, the trustees
       and master admins. OFF until a church asks for them: Martin, 1 Jan
       2027, got a summary with nothing in it because the part was on for
       the risk assessments, and nobody had asked for email. */
    { name: 'complianceEmails', label: 'Building checks: email reminders', on: false, addOn: true },
    /* The safeguarding risk register (F-268; the reviewing window, 22 Oct
       2026: on by default). */
    { name: 'safeguardingRegister', label: 'Safeguarding risk register', on: true, addOn: true },
    { name: 'enews', label: 'E-news', on: true, addOn: true },
    { name: 'cardMaker', label: 'Card maker', on: true, addOn: true },
    { name: 'canva', label: 'Canva', on: true, addOn: true },
    { name: 'quiz', label: 'Quiz', on: true, addOn: true }
  ];
  var featureSwitches = {};
  /* With the switches, the list of whole parts (egbc-parts.js): a finer
     switch is off while its part is, and a page of a part switched off
     says so instead of opening. */
  function loadFeatures() {
    return Promise.all([db.collection('churchSettings').doc('features').get().then(function (s) {
      featureSwitches = (s.exists && s.data()) || {};
    }, function () { featureSwitches = {}; }), sibling('egbc-parts.js', '202611011500')]).then(stopIfPartOff);
  }
  var P = function () { return global.EGBCParts; };
  function partOn(id) { return !P() || !id || P().on(featureSwitches.parts, id); }
  /* This page's part is switched off: it says so, for everybody (a master
     admin is told where to switch it back on). */
  function stopIfPartOff() {
    if (!P() || pageUsed(location.pathname)) return;
    var part = P().PARTS.filter(function (x) { return x.id === P().partOf(location.pathname); })[0] || {};
    var say = function () {
      EGBCAuth._blockPage('Not used here', (part.label || 'This part') + ' isn\u2019t used by this church. Nothing has been deleted: a master admin can switch it back on in Church settings, under \u201cChoose what your church uses\u201d.', currentProfile);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', say); else say();
  }
  function pageUsed(url) { return !P() || partOn(P().partOf(url)); }
  function usesFeature(name) {
    if (P() && !partOn(P().partOfFeature(name))) return false;
    var v = featureSwitches[name];
    if (typeof v === 'boolean') return v;
    for (var i = 0; i < FEATURES.length; i++) if (FEATURES[i].name === name) return FEATURES[i].on;
    return true;   /* a name nobody listed: as before the switches */
  }
  /* Straight away, on every page: some pages never take the profile step
     above (Care & support, forms, Give regularly, Small groups), and they
     drew the Menu with only the defaults - no Session planner where the
     church had switched it on (check-menu, 19 Oct 2026). */
  loadFeatures();

  var sermonsAdmin = false;
  function loadSermonsAdmin(memberId) {
    if (!memberId) { sermonsAdmin = false; return Promise.resolve(false); }
    return db.collection('sermonShow').doc('access').get().then(function (d) {
      var ids = d.exists ? ((d.data() || {}).memberIds || []) : [];
      sermonsAdmin = Array.isArray(ids) && ids.indexOf(memberId) !== -1;
      return sermonsAdmin;
    }).catch(function () { sermonsAdmin = false; return false; });
  }

  /* ON AN EVENT'S TEAM (F-212, events window): somebody who runs Film Club
     without administering anything still needs Events in the Menu. The same
     two questions EGBCEvents.eventsIRun() asks, one answer each is enough.
     Anybody who administers something sees Events already, so they are
     not asked. Never rejects. */
  var eventTeam = false;
  function loadEventTeam(profile, uid) {
    eventTeam = false;
    if (!profile || profile.masterAdmin || (profile.adminFor || []).length) return Promise.resolve(false);
    var c = db.collection('calEvents'), qs = [];
    if (profile.memberId) qs.push(c.where('teamMemberIds', 'array-contains', profile.memberId).limit(1).get());
    if (uid) qs.push(c.where('teamUids', 'array-contains', uid).limit(1).get());
    return Promise.all(qs.map(function (q) { return q.catch(function () { return { empty: true }; }); }))
      .then(function (r) { eventTeam = r.some(function (x) { return !x.empty; }); return eventTeam; });
  }

  /* THE SESSION PLANNER AND HEADCOUNTS, FOR THE MENU (F-226; the events
     window's pages). Plan groups this person leads or whose team they are
     on (a master admin reads them all, for View as), and the teams the
     children's settings name (Headcounts is for their admins). Read once
     with the profile; never rejects - nothing read means "not one". */
  var planGroups = [], kidsTeams = [];
  function loadPlanGroups(profile) {
    planGroups = [];
    if (!profile) return Promise.resolve([]);
    var c = db.collection('planGroups'), qs = [], teams = (profile.teams || []).concat(coversOf(profile.teams || [])).slice(0, 30);
    if (profile.masterAdmin) qs.push(c.get());
    else {
      if (profile.memberId) qs.push(c.where('leaderIds', 'array-contains', profile.memberId).get());
      if (teams.length) qs.push(c.where('teamName', 'in', teams).get());
    }
    return Promise.all(qs.map(function (q) { return q.catch(function () { return { docs: [] }; }); })).then(function (r) {
      var seen = {};
      r.forEach(function (s) { s.docs.forEach(function (d) { if (!seen[d.id]) { seen[d.id] = 1; var g = d.data() || {}; if (g.archived !== true) planGroups.push({ leaderIds: g.leaderIds || [], teamName: g.teamName || '' }); } }); });
      return planGroups;
    });
  }
  function loadKidsTeams(profile) {
    kidsTeams = [];
    if (!profile || (!profile.masterAdmin && !(profile.adminFor || []).length)) return Promise.resolve([]);
    return db.collection('kidsSettings').get().then(function (s) {
      s.docs.forEach(function (d) { ((d.data() || {}).teams || []).forEach(function (t) { if (kidsTeams.indexOf(t) === -1) kidsTeams.push(t); }); });
      return kidsTeams;
    }).catch(function () { return []; });
  }

  /* The church's service roles (H-11), for the slides and cards that name
     them: read with the profile, so a page draws them first time. */
  var SERVICES = { S: null, cfg: null };
  /* The church's own words (H-12; Comms' your-church.html writes them):
     memberWord ('' = "Church member"), ministerTitle, serviceDay,
     meetingWord ('' = "Church meeting"). */
  var WORDS = { memberWord: '', ministerTitle: '', serviceDay: '', meetingWord: '' };
  function loadChurchWords() {
    return db.collection('churchSettings').doc('details').get().then(function (s) {
      var d = (s.exists && s.data()) || {};
      WORDS = { memberWord: String(d.memberWord || ''), ministerTitle: String(d.ministerTitle || ''), serviceDay: String(d.serviceDay || ''),
        meetingWord: String(d.meetingWord || '') };
    }, function () {});
  }
  function loadServiceRoles() {
    return sibling('egbc-services.js', '202610300900').then(function () {
      return global.EGBCServices ? global.EGBCServices.load(db) : null;
    }).then(function (cfg) { SERVICES = { S: global.EGBCServices || null, cfg: cfg }; }, function () {});
  }

  function loadGroupLeadAndDataLead(memberId) {
    if (!memberId) return Promise.resolve();
    var one = function (c) {
      return db.collection(c).where('leaderIds', 'array-contains', memberId).limit(1).get()
        .then(function (s) { return !s.empty; }).catch(function () { return false; });
    };
    return Promise.all([one('kidsGroups'), one('planGroups'), one('smallGroups'),
      db.collection('dataSettings').doc('main').get().then(function (d) {
        return d.exists && (d.data().leads || []).indexOf(memberId) !== -1;
      }).catch(function () { return false; })
      , db.collection('kidsSettings').get().then(function (s) {
        var t = {}; s.forEach(function (d) { ((d.data() || {}).teams || []).forEach(function (x) { t[x] = 1; }); });
        return Object.keys(t);
      }).catch(function () { return []; })
      /* TODAY'S SESSION LEADER (Martin, 7 Nov 2026: the check-in desk shows in the Menu to exactly the
         people kids-checkin lets in). Copied exactly from kids-checkin.html begin() (ROTASL): the rota
         event on today's date (EGBCKids.morningDay: the UTC date) whose "Session Leader" is one person,
         this one. As there, it counts once the church has chosen its children's teams. */
      , db.collection('events').where('date', '==', new Date().toISOString().slice(0, 10)).get().then(function (s) {
        return s.docs.some(function (d) { var a = ((d.data() || {}).assignments || {})['Session Leader']; return !!a && !Array.isArray(a) && a.id === memberId; });
      }).catch(function () { return false; })
    ]).then(function (r) { groupLeader = r[0] || r[1] || r[2]; dataLead = r[3]; kidsGroupLeader = r[0]; kidsTeams = r[4]; kidsSessionLeader = !!r[5] && r[4].length > 0; });
  }

  function loadBuildingLead(memberId) {
    if (!memberId) return Promise.resolve([]);
    return db.collection('raSiteRoles').get().then(function (snap) {
      var mine = [];
      snap.forEach(function (doc) {
        var r = doc.data() || {};
        if ([r.hsLead, r.hsDeputy, r.fireLead].indexOf(memberId) !== -1) mine.push(doc.id);
      });
      buildingLeadOf = mine;
      return mine;
    }).catch(function () { return []; });
  }

  function loadBookingsAdmin(memberId) {
    if (!memberId) return Promise.resolve([]);
    return db.collection('bookingSettings').get().then(function (snap) {
      var mine = [];
      snap.forEach(function (doc) {
        var list = (doc.data() || {}).bookingsAdmins;
        if (Array.isArray(list) && list.indexOf(memberId) !== -1) mine.push(doc.id);
      });
      bookingsAdminOf = mine;
      return mine;
    }).catch(function () { return []; });
  }

  /* Resolves once, whether the read worked or not: the fallback is a
     complete answer, so nothing waits on the network to draw. */
  function loadTeams() {
    if (teamsPromise) return teamsPromise;
    teamsPromise = db.collection('teams').get().then(function (snap) {
      snap.forEach(function (doc) {
        var d = doc.data() || {};
        /* An archived team keeps working for anyone still ticked into it -
           archive-and-create, not rename (APP-A1 b, Martin approved) - but
           it is not offered as a new choice. */
        mergeTeam(doc.id, d);
      });
      teamsLoaded = true;
      return TEAMS;
    }).catch(function (e) {
      /* The table above is a complete answer. Say so once and carry on. */
      console.info('EGBCAuth: teams collection not read, using the built-in list', e && e.code);
      return TEAMS;
    });
    return teamsPromise;
  }

  /* ---- Roles -------------------------------------------------------
     member  — sees the team's pages
     leader  — plus planning and rota editing for that team
     admin   — plus user management for that team
     owner   — everything, including the page registry               */

  var ROLES = ['member', 'leader', 'admin', 'owner'];

  /* "Worship", or "Worship, Kids Church or Youth" - used in the refusal
     messages, which are the only place a person meets this list. */
  function labelList(teams) {
    var names = teams.map(function (t) { return (TEAMS[t] && TEAMS[t].label) || t; });
    if (names.length < 2) return names[0] || 'this team';
    return names.slice(0, -1).join(', ') + ' or ' + names[names.length - 1];
  }

  function roleAtLeast(userRoles, team, needed) {
    if (!userRoles) return false;
    if (userRoles.owner) return true;
    var r = userRoles[team];
    if (!r) return false;
    return ROLES.indexOf(r) >= ROLES.indexOf(needed);
  }

  /* ---- Profile -----------------------------------------------------
     users/{uid} mirrors the minimum needed for access decisions, so
     Firestore rules can read it with a single get() rather than a
     query. It is created on first sign-in by matching the auth email
     to an address book record.                                       */

  /* sessionStorage can throw in a private window and comes back empty after
     one, so neither reading nor writing it may be allowed to matter: a
     failure here just means the check runs again, which is correct and only
     slower. */
  var SESSION_KEY = 'egbc_identity_checked';

  function checkedThisSession(uid) {
    try { return sessionStorage.getItem(SESSION_KEY) === uid; } catch (e) { return false; }
  }
  function markCheckedThisSession(uid) {
    try { sessionStorage.setItem(SESSION_KEY, uid); } catch (e) {}
  }

  /* Has a second address book record appeared on this person's address? An
     administrator adding a parent's email to a child's record is the case,
     and it is not something that happens between two clicks - so this runs
     AFTER the page is usable, and what it finds applies from the next page
     load. Nothing here is awaited and nothing here can fail visibly. */
  function recheckIdentityLater(user) {
    findMembers((user.email || '').toLowerCase().trim()).then(function (matches) {
      if (matches.length <= 1) return;
      var patch = {
        status: 'ambiguous',
        memberId: null,
        teams: [],
        candidates: matches.map(function (m) {
          return {
            id: m.id,
            name: (m.data.name || m.data.fullName || '(no name)').trim(),
            admin: m.data.masterAdmin === true
                   || (Array.isArray(m.data.adminFor) && m.data.adminFor.length > 0)
          };
        })
      };
      return db.collection('users').doc(user.uid).update(patch);
    }).catch(function (e) {
      /* An unreachable function, or a refused write. Either way the person
         keeps the identity they already had, which is what they had a
         moment ago, and somebody will see this on the console. */
      console.info('EGBCAuth: identity re-check did not run: ' + ((e && e.message) || e));
    });
  }

  /**
   * The card for a page whose profile read failed (require()).
   *
   * A REFUSED READ IS "NOT FOR YOU", NEVER A RAW ERROR (Martin, 5 Nov 2026,
   * from the events window: a young person with Youth Hub access got
   * "Something went wrong" and "Missing or insufficient permissions" on
   * every page that loads a profile, safeguarding.html included). A youth
   * code's account (functions/youth-redeem.js: claim youth) has no users
   * record it may read, so every team page refuses it: it gets the plain
   * card and the way back to the Youth Hub, and no Sign out, because the
   * Youth Hub has none and signing out would leave them needing a new code.
   * Any other refused read, in any church, gets the same plain card with
   * the way back to the hub. Only a failure that is not a refusal (no
   * connection, say) still says what went wrong, because that is what the
   * person can act on - and never to a young person.
   *
   * @param {firebase.User} user the signed-in account
   * @param {Error} e what the profile read threw
   */
  /** Does this sign-in carry the youth claim (a Youth Hub code, youth-redeem.js)? Never rejects. */
  function youthClaim(user) {
    return user.getIdTokenResult().then(function (t) { return !!(t && t.claims && t.claims.youth); }, function () { return false; });
  }

  function refusedCard(user, e) {
    var refused = !!e && (e.code === 'permission-denied' || /insufficient permissions/i.test(e.message || ''));
    var notYours = 'This page is for the church’s teams, so your sign-in cannot open it.';
    youthClaim(user).then(function (youth) {
      if (youth) {
        EGBCAuth._blockPage('This page isn’t for you', notYours + ' Everything for you is in the Youth Hub.', null,
          /* "Open the Youth Hub", as the card has always said it (Martin, 6 Nov 2026),
             written out whole so the no-removals guard sees the link and where it goes. */
          { html: '<a href="youthapp2.html" style="background:#3d6263;color:#fff;padding:12px 28px;border-radius:999px;font-size:10px;font-weight:900;text-transform:uppercase;letter-spacing:.1em;text-decoration:none">Open the Youth Hub</a>', noSignOut: true });
      } else if (refused) {
        EGBCAuth._blockPage('This page isn’t for you', notYours + ' If you think it should, ask your church office.', null);
      } else {
        /* Only a real fault goes to the console: a refused read is the
           rules doing their job, and the audits count console errors. */
        console.error('EGBCAuth profile load failed', e);
        EGBCAuth._blockPage('Something went wrong', vaEsc((e && e.message) || String(e)), null);
      }
    });
  }

  function loadProfile(user) {
    return db.collection('users').doc(user.uid).get().then(function (snap) {
      /* A church's users record is the server's (hqJoinChurch); the page
         never writes one. Until it exists the person is pending. */
      if (!snap.exists && CHURCH) return { uid: user.uid, email: (user.email || '').toLowerCase(), teams: [], status: 'pending' };
      if (!snap.exists) return provisionProfile(user);

      var d = snap.data();

      /* Still waiting for an administrator to say who this is. */
      if (d.status === 'ambiguous') return d;

      /* Someone linked since their last visit: pick the membership up now,
         so they do not have to be told to sign out and back in. */
      if (!d.memberId) {
        /* A church's record is the server's: an unlinked one stays as the
           server left it until the office links it (churchLinkSignIn).
           provisionProfile would write it, which a church's rules refuse,
           and the person would be shown that refusal on every page. */
        if (CHURCH) return d;
        return provisionProfile(user, d);
      }

      /* An automatic match is a guess, and the address book changes. If a
         second record now carries this address - a parent's email added to a
         child's record, say - the guess is no longer safe and an
         administrator has to decide. Links an admin made are left alone.

         ONCE A SESSION, NOT ONCE A PAGE. This check used to be a Firestore
         query, which was cheap enough to repeat on every page load. It is a
         function call now (A-036), and leaving it here put a cold start in
         front of every page in the suite - which is what the events window
         reported as addressbook.html timing out (F-118).

         A second record appearing on somebody's address is a thing an
         administrator does, not a thing that happens between two clicks, so
         checking once per browser session is the same safety at a fraction
         of the cost. */
      /* NOT AWAITED, and that is the whole of the fix. Once a session, and
         behind the page rather than in front of it. */
      /* A church's server does both of these itself (churchBookToUsers:
         the mirror, and a second record on the address), and its rules
         refuse the page's write - so the page reads what it has. */
      if (CHURCH) return d;
      if (d.linkedBy !== 'admin' && !checkedThisSession(user.uid)) {
        markCheckedThisSession(user.uid);
        recheckIdentityLater(user);
      }

      return refreshFromBook(user, d);
    });
  }

  /* What one address book record says about access, in the shape users/{uid}
     stores it. firestore.rules checks every field of this against the record
     (mirrorsBook), so none of it can be granted by the person it describes.

     THE FOUR LEVELS, NEXT-BRIEF 21 (Martin, 9 Oct 2026):
       Pending        no record carries their verified address
       Attender       a record does - and status is 'active' for them now,
                      where before only a volunteer was active
       Church member  that record also carries the office's tick
       Team member    that record has teams in markers

     Archived and under-16 records are not Attenders. findMembers already
     skipped both when matching an address, but refreshFromBook re-read the
     record by id and never looked at either - so somebody archived kept
     whatever they had, for ever. That mattered little while 'active' meant
     "on a team"; it matters now that it means "comes to this church". */
  function membershipFrom(md) {
    var teams = Array.isArray(md.markers) ? md.markers : [];
    var adminFor = Array.isArray(md.adminFor) ? md.adminFor : [];
    var gone = md.archived === true;
    var child = md.isMinor === true;
    var attender = !gone && !child;
    return {
      teams: teams,
      adminFor: adminFor,
      masterAdmin: md.masterAdmin === true,
      attender: attender,
      churchMember: md.churchMember === true && !gone,
      /* The one-off Running things ticks (NEXT-BRIEF §25), mirrored the
         same checked way teams are - so nobody can grant themselves a tab.
         Only the four tabs that exist, so a stray value in the record
         cannot become anything. An archived person keeps none of it. */
      runs: (!gone && Array.isArray(md.runs)
              ? md.runs.filter(function (r) {
                  return ['today', 'people', 'bookings', 'send'].indexOf(r) !== -1;
                })
              : []),
      // Someone can administer an area without being a member of it - Karen
      // runs Kids Church, Marcia runs Youth - so status counts either, and
      // now being in the address book at all counts too.
      status: (attender || teams.length || adminFor.length || md.masterAdmin === true)
                ? 'active' : 'pending'
    };
  }

  /* Markers are edited in the address book, so re-read them each load rather
     than letting the mirrored copy drift. */
  function refreshFromBook(user, d) {
    return db.collection('addressBook').doc(d.memberId).get().then(function (m) {
      var patch = { lastSeen: firebase.firestore.FieldValue.serverTimestamp() };
      if (m.exists) {
        var md = m.data();
        Object.assign(patch, membershipFrom(md));
        patch.name = (md.name || md.fullName || d.name || '').trim();
      }
      return db.collection('users').doc(user.uid).update(patch)
        .catch(function () {})
        .then(function () { return Object.assign({}, d, patch); });
    }).catch(function () { return d; });
  }


  /* WHICH RECORD IS MINE. This used to be two queries on the address book,
     straight from the page: `where email ==`, then
     `where signInEmails array-contains` - because people sign in with
     whatever Google account is on their phone, which is often not the address
     the church holds, and the second lookup is what stops them getting stuck.

     IT WORKED ONLY BECAUSE THE ADDRESS BOOK WAS OPEN TO THE INTERNET. Closing
     it (PRIVACY-OPEN-COLLECTIONS.md, 9 Oct 2026) broke every FIRST sign-in,
     for everybody and not just Attenders: a brand new account has no
     users/{uid} document, so it is on no team and administers nothing, and
     both queries were refused.

     It COULD be mended in the rules - `allow list: if resource.data.email ==
     request.auth.token.email` does work, because Firestore allows a query
     whose own `where` clauses guarantee the rule and refuses one that asks
     for the whole collection. An earlier version of this comment said that
     was impossible; it was measured afterwards and it is not.

     It is a function anyway, for two reasons worth more than the clause: the
     address book is then shut to page-side queries entirely, with no clause
     for somebody to widen later, and the function applies the exclusions
     itself rather than trusting the page to. It reads the address out of the
     verified ID token rather than out of anything the page sends, so it can
     only ever answer about whoever is asking:

       - archived: somebody who has left does not get to sign in as themselves
       - isMinor: under 16s use an access code emailed to a parent, which also
         means a parent's address on a child's record is never mistaken for
         the child

     The shape it returns is the shape the old queries returned - [{id, data}] -
     so applyMember and the ambiguity check above are unchanged. */
  function findMembers(email) {
    return callFunction('whoAmI', {}).then(function (r) {
      return (r.people || []).map(function (p) {
        return { id: p.id, data: {
          name: p.name,
          markers: p.markers || [],
          adminFor: p.adminFor || [],
          masterAdmin: p.masterAdmin === true,
          churchMember: p.churchMember === true
        } };
      });
    });
  }

  function applyMember(uid, m, how) {
    return Object.assign({
      memberId: m.id,
      name: (m.data.name || m.data.fullName || '').trim(),
      // 'auto' was matched on a unique email. 'admin' was chosen by a person.
      // Only 'admin' is trusted permanently - an automatic match is re-checked
      // on every load, because a second record can appear on that address later.
      linkedBy: how || 'auto'
    }, membershipFrom(m.data));
  }

  function provisionProfile(user, existing) {
    var email = (user.email || '').toLowerCase().trim();

    /* IF whoAmI CANNOT BE REACHED, this must still answer. An unreachable
       function is indistinguishable from "nobody on file" as far as the page
       can tell, and the card for that - "we do not recognise that address" -
       is honest and tells them what to do. The alternative, which is what
       happened before this line existed, is provisionProfile rejecting and
       the page showing "Something went wrong" with a fetch error on it. */
    return findMembers(email).catch(function (e) {
      console.warn('EGBCAuth: could not ask whoAmI who this is', e && e.message);
      return [];
    }).then(function (matches) {
      var profile = {
        uid: user.uid,
        email: email,
        name: user.displayName || '',
        memberId: null,
        teams: [],
        attender: false,
        churchMember: false,
        status: 'pending',
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        lastSeen: firebase.firestore.FieldValue.serverTimestamp()
      };

      /* One address, several people - a parent's email sits on their
         children's records too. The person signing in must NOT pick which
         of them they are: on a shared family address that would let a child
         select the parent and inherit their access. An administrator links
         it instead. */
      if (matches.length > 1) {
        profile.status = 'ambiguous';
        profile.candidates = matches.map(function (m) {
          return {
            id: m.id,
            name: (m.data.name || m.data.fullName || '(no name)').trim(),
            admin: m.data.masterAdmin === true || (Array.isArray(m.data.adminFor) && m.data.adminFor.length > 0)
          };
        });
      } else if (matches.length === 1) {
        Object.assign(profile, applyMember(user.uid, matches[0], 'auto'));
      }

      /* A RECORD THAT IS ALREADY THERE KEEPS ITS createdAt (A-078). Somebody
         the church does not hold yet comes back through here on every visit,
         and so does somebody the office linked since their last one. Writing
         a fresh createdAt each time made the write an update that changes
         createdAt, which no users rule allows - so from the second visit on
         the page said "Something went wrong" instead of letting them in or
         telling them plainly. Hidden only because the live database has no
         rules yet. With createdAt kept, the first is the heartbeat and the
         second is the checked mirror update, both of which the rules allow. */
      if (existing && existing.createdAt) profile.createdAt = existing.createdAt;

      return db.collection('users').doc(user.uid).set(profile)
        .then(function () { return profile; });
    });
  }

  /* Choosing yourself from a shared address. Admin records are deliberately
     not selectable: proving you control a shared family inbox must not be
     enough to take Core Team access. Those still need an administrator. */
  function chooseIdentity(memberId) {
    var user = currentUser;
    if (!user || !currentProfile) return;

    var pick = (currentProfile.candidates || []).filter(function (c) { return c.id === memberId; })[0];
    if (!pick) return;

    /* Admin records normally need an administrator to link them. But if there
       is no administrator yet, saying "ask an administrator" is a deadlock -
       so the first one is allowed to identify themselves. */
    var allowed = pick.admin
      ? db.collection('users').where('status', '==', 'active').get().then(function (q) {
          var anyAdmin = q.docs.some(function (d) {
            var t = d.data().teams || [];
            var dd = d.data();
            return dd.masterAdmin === true || (Array.isArray(dd.adminFor) && dd.adminFor.length > 0);
          });
          if (anyAdmin) {
            alert('An administrator needs to link this one. Ask another member of the Core Team.');
            return false;
          }
          return true;
        }).catch(function () { return true; })
      : Promise.resolve(true);

    allowed.then(function (ok) {
      if (!ok) return;
      return doChoose(user, memberId);
    });
  }

  function doChoose(user, memberId) {
    /* A church's users record is the server's: it checks the choice
       (one of this person's own candidates; an admin's record only while
       the church has no admin) and writes it. */
    if (CHURCH) {
      return callFunction('churchLinkSignIn', { uid: user.uid, memberId: memberId, choose: true })
        .then(function () { location.reload(); })
        .catch(function (e) { alert('Could not continue: ' + e.message); });
    }
    return db.collection('addressBook').doc(memberId).get().then(function (d) {
      if (!d.exists) return;
      var isAdminRecord = d.data().masterAdmin === true ||
                          (Array.isArray(d.data().adminFor) && d.data().adminFor.length > 0);
      var patch = applyMember(user.uid, { id: d.id, data: d.data() }, isAdminRecord ? 'admin' : 'self');
      patch.candidates = firebase.firestore.FieldValue.delete();
      return db.collection('users').doc(user.uid).update(patch);
    }).then(function () {
      location.reload();
    }).catch(function (e) { alert('Could not continue: ' + e.message); });
  }

  /* ---- Public API -------------------------------------------------- */

  /* ---- View as ------------------------------------------------------
     A master admin cannot otherwise find out what anybody else's version of
     the site looks like - which pages are in the menu, what the hub shows,
     what is refused. Short of holding a second account and a second email
     address, this is the only way to check it.

     It overrides what the rest of the suite is told about the signed-in
     person, so every page follows without knowing this exists. It changes
     what is SHOWN, never what is permitted: the Firestore rules, once
     deployed, still see the real account, and anything edited while
     previewing is edited by the real person under their own name.

     Held in sessionStorage, so it dies with the tab. */

  var VIEW_KEY = 'egbc_view_as';
  /* ADMIN MODE (Martin, Dec 2026: "I will usually see my own teams until I
     switch to admin mode"). A master admin is shown their own teams, like
     anybody else, until they turn this on - then they see every team's tabs
     and news. It is what they SEE, not what they may do: their admin powers
     are unchanged either way, so nothing they are part-way through breaks.
     Per tab, like "view as", so it is never left on by accident tomorrow. */
  var ADMIN_KEY = 'egbc_admin_mode';

  /* ---- Who owns a rota slot -----------------------------------------
     The rota is one list of roles shared by every department, so several
     pages need to answer "whose is this?" - the planner, the read-only
     rota, and anything added later. Defined once here rather than copied
     into each, because a copy is a thing that drifts. */

  /* Every answer comes from the teams' skills and places (TEAM_SKILLS
     above, or what the church stored), so the planner, the read-only rota,
     the address book and the PDF cannot disagree. */

  /** A team's skills, in its order (the address book's ticks).
   * @param {string} team team id  @returns {string[]} */
  function skillsOf(team) { return ((TEAMS[team] && TEAMS[team].skills) || []).slice(); }

  /** A team's rota places, in its order: [{ name, skill }] ('' = no skill).
   * @param {string} team team id  @returns {{name: string, skill: string}[]} */
  function placesOf(team) {
    return ((TEAMS[team] && TEAMS[team].places) || []).map(function (p) { return { name: p.name, skill: p.skill || '', start: p.start === true }; });
  }

  /** A team's place names, in order. @param {string} team @returns {string[]} */
  function rolesOf(team) { return placesOf(team).map(function (p) { return p.name; }); }

  /* "Helper 3" -> "Helper": the numbered places of one kind are a family. */
  function roleBase(r) { return String(r || '').replace(/\s+\d+$/, ''); }

  /* A display key of the built-in table, for a team still on its built-in lists. */
  function builtIn(team, key) {
    var t = TEAMS[team];
    return t && !t.listsStored && TEAM_SKILLS[team] ? TEAM_SKILLS[team][key] : undefined;
  }

  /* A team named on an old rota row by its label ("Youth") rather than its
     name ("Youth Worship"): the team it means. */
  function teamIdOf(t) {
    if (TEAMS[t]) return t;
    var byLabel = Object.keys(TEAMS).filter(function (id) { return TEAMS[id].label === t; });
    return byLabel.length === 1 ? byLabel[0] : t;
  }

  function jobTeamIds(jobs) {
    var out = [];
    (jobs || []).forEach(function (j) {
      (EGBCAuth.teamsForJob(j) || []).forEach(function (t) { if (out.indexOf(t) === -1) out.push(t); });
    });
    return out;
  }

  /* The team listing a place (or its family: "Helper 7" goes with "Helper 1"). */
  function placeHolder(r) {
    var ids = Object.keys(TEAMS), base = roleBase(r);
    return ids.filter(function (t) { return rolesOf(t).indexOf(r) !== -1; })[0] ||
      ids.filter(function (t) { return rolesOf(t).some(function (x) { return roleBase(x) === base; }); })[0] || '';
  }

  /** The team a rota place belongs to: the team listing it. A sub-team's
   * place counts as its parent's, as Choir always counted as Worship. A place
   * no team lists is the first worship team's, as it always was.
   * @param {string} r the place  @returns {string} team id, or '' */
  function roleTeamOf(r) {
    var hit = placeHolder(r);
    if (hit) return (TEAMS[hit] && TEAMS[hit].parent) || hit;
    /* Before the team jobs have loaded: the first team with places, which
       for the built-in table is the worship team, so a page that never
       loads the jobs still sorts places as it always did. */
    return (EGBCAuth.teamsForJob('worship') || [])[0] ||
      Object.keys(TEAMS).filter(function (t) { return rolesOf(t).length && !TEAMS[t].parent; })[0] || '';
  }
  var roleTeam = roleTeamOf;

  /** A stored tick under its skill's name: the built-in aliases ("Sing" is
   * "Singer"), applied when reading so nobody has to tick again.
   * @param {string} tick @returns {string} */
  function skillName(tick) {
    var out = tick;
    Object.keys(TEAM_SKILLS).some(function (t) {
      var a = TEAM_SKILLS[t].aliases;
      return a && Object.prototype.hasOwnProperty.call(a, tick) && (out = a[tick]);
    });
    return out;
  }

  /** The skill a place needs ('' = filled by hand only). A place no team
   * lists ("Singer 4", added by auto-fill) takes its family's skill, else
   * its own name, as the rota always matched it.
   * @param {string} r the place @returns {string} */
  function placeSkill(r) {
    var t = placeHolder(r);
    if (!t) return skillName(r);
    var all = placesOf(t);
    var p = all.filter(function (x) { return x.name === r; })[0] ||
      all.filter(function (x) { return roleBase(x.name) === roleBase(r); })[0];
    return p ? p.skill : '';
  }

  /** Whether a person (an address book record) has a skill ticked, under
   * either name. @param {object} m @param {string} skill
   * @param {boolean} [usuallyOnly] the "usually" ticks only */
  function hasSkill(m, skill, usuallyOnly) {
    if (!m || !skill) return false;
    var has = function (list) { return (list || []).some(function (x) { return skillName(x) === skill; }); };
    return has(m.primaryInstruments) || has(m.kidsRolesPrimary) ||
      (!usuallyOnly && (has(m.secondaryInstruments) || has(m.kidsRolesSecondary)));
  }

  /** A rota place that holds the whole group rather than one person: the
   * choir, the backing singers. Dropping a second person on it adds them
   * instead of replacing the first, and the planner offers to fill it with
   * everyone who said they are available.
   * @param {string} r the place  @returns {boolean} */
  function isGroupPlace(r) {
    if (!r) return false;
    var team = placeHolder(r);
    var list = (team && builtIn(team, 'group')) ||
      (team && TEAMS[team] && TEAMS[team].group) || [];
    return list.indexOf(r) !== -1 || list.indexOf(roleBase(r)) !== -1;
  }

  /** The rota places to offer for the teams doing some jobs, in job order,
   * no repeats ("+ Role"). @param {string[]} jobs @returns {string[]} */
  function roleChoices(jobs) {
    var out = [];
    jobTeamIds(jobs).forEach(function (t) {
      rolesOf(t).forEach(function (r) { if (out.indexOf(r) === -1) out.push(r); });
    });
    return out;
  }

  /** The address book ticks for the teams doing some jobs: their skills,
   * [{ value, label, strong }], no repeats. @param {string[]} jobs */
  function roleTicks(jobs) {
    var out = [], seen = {}, strong = {};
    var teams = jobTeamIds(jobs);
    teams.forEach(function (t) { (builtIn(t, 'strong') || []).forEach(function (s) { strong[s] = 1; }); });
    teams.forEach(function (t) {
      var labels = builtIn(t, 'labels') || {};
      skillsOf(t).forEach(function (v) {
        if (seen[v]) return;
        seen[v] = 1;
        /* "Leader (Younger)" reads "Leader — Younger". */
        out.push({ value: v, label: labels[v] || v.replace(/\s*\(([^)]*)\)\s*$/, ' — $1'), strong: !!strong[v] });
      });
    });
    return out;
  }

  /** The places a week gets when one of these teams is ticked on it: the
   * team's standard week (the places marked to start each week, in Teams &
   * groups). A team that has marked none: every place, a numbered family
   * starting with two. @param {string[]} jobs @returns {string[]} */
  function roleStarts(jobs) {
    var out = [];
    jobTeamIds(jobs).forEach(function (t) {
      var places = placesOf(t), marked = places.filter(function (p) { return p.start; });
      (marked.length ? marked.map(function (p) { return p.name; })
        : places.map(function (p) { return p.name; }).filter(function (r) { var n = /\s(\d+)$/.exec(r); return !n || Number(n[1]) <= 2; }))
        .forEach(function (r) { if (out.indexOf(r) === -1) out.push(r); });
    });
    return out;
  }

  /** What auto-fill tries beyond a service's own places, for the teams doing
   * some jobs: { fill: [[place, skill]], grow: [[family, skill]] }. A
   * numbered family with a skill (Singer 1-3) grows to take every available
   * person with it; any other place with a skill gets one person. Places
   * with no skill are left for people to fill. @param {string[]} jobs */
  function roleFill(jobs) {
    var fill = [], grow = [], seen = {};
    jobTeamIds(jobs).forEach(function (t) {
      placesOf(t).forEach(function (p) {
        if (!p.skill || seen[p.name]) return;
        seen[p.name] = 1;
        var base = roleBase(p.name);
        if (base !== p.name) {
          if (!grow.some(function (g) { return g[0] === base; })) grow.push([base, p.skill]);
        } else fill.push([p.name, p.skill]);
      });
    });
    return { fill: fill, grow: grow };
  }

  /** The address book's words about these teams' skills: [above, below]
   * (built-in only). @param {string[]} jobs */
  function roleNote(jobs) {
    var n = null;
    jobTeamIds(jobs).some(function (t) { return (n = builtIn(t, 'note')); });
    return n || ['', ''];
  }

  /* Which teams' slots a person sees on the rota.

     Worship and AV serve the same service and share a charter, so someone
     on one sees the other's slots. Youth Worship has no roles of its own -
     the young people play drums, keys and violin on ordinary Sunday
     mornings - so scoping them to "Youth Worship" showed them a rota with
     nothing in it while they were actually on it. They see the worship
     rota, because that is the rota they serve on.

     A CORE TEAM SEES THE TEAMS IT COVERS (H-15, 26 Oct 2026): the Worship
     Core Team, Worship, AV and Choir; the Kids & Youth Core Team, Kids
     Church, Lazers, ReNu and Youth - and only those. Its covers are added
     after the worship side is worked out, so covering Youth Worship does
     not bring the worship rota with it.

     Kids Church is the one that stays separate. That is the whole point of
     scoping it - and someone on Kids Church AND Worship gets both, because
     the list is a union of everything they are on. */

  /* The teams doing the worship, AV and youth jobs (EGBC: Worship Team, AV
     Team, Youth Worship); before the team jobs load, EGBC's. */
  function worshipSide() { return jobTeamIds(['worship', 'av', 'youth']); }
  /* WORSHIP AND AV ARE ONE TEAM FOR PAGES (Martin, 12 Oct 2026: "if worship
     team want to turn on the sound desk they should be able to see how").
     Someone on any of these counts as on all of them for page checks. Rank
     gates (data-role leader/admin) are unchanged. */
  function worshipAv() { return jobTeamIds(['worship', 'av', 'choir']); }

  function teamsVisibleTo(teams) {
    var out = teams.slice();
    var onWorshipSide = worshipSide().some(function (t) { return out.indexOf(t) !== -1; });
    if (onWorshipSide) {
      jobTeamIds(['worship', 'av']).forEach(function (t) {
        if (out.indexOf(t) === -1) out.push(t);
      });
    }
    coversOf(teams).forEach(function (t) { if (out.indexOf(t) === -1) out.push(t); });
    return out;
  }

  function reallyMaster() {
    return !!(currentProfile && currentProfile.masterAdmin === true);
  }

  function viewAs() {
    if (!reallyMaster()) return null;
    try {
      var raw = sessionStorage.getItem(VIEW_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  /** Is this master admin looking at the whole site? @returns {boolean} */
  function adminMode() {
    if (!reallyMaster()) return false;
    try { return sessionStorage.getItem(ADMIN_KEY) === '1'; } catch (e) { return false; }
  }

  /** Turn admin mode on or off. The caller reloads. @param {boolean} on */
  function setAdminMode(on) {
    try {
      if (on) sessionStorage.setItem(ADMIN_KEY, '1');
      else sessionStorage.removeItem(ADMIN_KEY);
    } catch (e) {}
  }

  /* Sits at the bottom of every page rather than the top, where it would
     fight the navigation bar. Fixed, so it is on screen whatever the page
     does - including the "no access" screen, which is one of the things a
     master admin most needs to be able to see. */
  function mountViewAsBar() {
    if (!reallyMaster()) return;
    /* NOT BEFORE THERE IS A BODY (the audit, 25 Oct 2026: hubresources for
       a master admin at 360). A page that asks for the profile from its
       <head> can have it back first; this threw there, so the page never
       got its profile. */
    if (!document.body) { document.addEventListener('DOMContentLoaded', mountViewAsBar, { once: true }); return; }
    /* NOT INSIDE THE PHONE APP (APP-DESIGN-BRIEF §7e). This is a website
       strip, fixed to the bottom of the page, and in the app it lands on
       top of the tab bar - Martin saw it there and it is half of why the
       app "does not fit the screen". The app offers the same thing as one
       row on Me, master admin only, which is where it belongs.

       The page asks for it to be left out rather than this file knowing
       the app's name, so any other full-screen page can do the same. */
    if (document.documentElement.hasAttribute('data-egbc-no-strips')) return;
    /* And not in app mode either (§7d A): a page the app opened wears the
       app's header and tab bar, and a third strip fixed to the bottom
       would sit on top of the tab bar - which is exactly what Martin saw
       in the app itself. egbc-appmode.js sets the attribute before
       anything draws. */
    if (document.documentElement.hasAttribute('data-egbc-app-mode')) return;

    /* The choices come from the one list (Teams & groups). Pages that never
       asked for it would offer only the built-in table, so ask, and draw
       again once it is here. */
    if (!teamsLoaded) loadTeams().then(function () { if (teamsLoaded) mountViewAsBar(); });

    var bar = document.getElementById('egbc-viewas');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'egbc-viewas';
      document.body.appendChild(bar);
    }

    var v = viewAs();
    /* Admin mode and "view as" are never both on screen: while looking at
       the site as somebody else, that is the thing being said. */
    var am = !v && adminMode();
    /* ONE LINE ON A PHONE (Martin, 11 Oct 2026: the strip "takes two full
       lines at the bottom of a phone screen"). Same controls, same ids,
       same behaviour - shorter words, no wrapping, and it scrolls
       sideways if it still will not fit. Master admin only, as before. */
    var narrow = (global.innerWidth || 1024) < 700;
    bar.style.cssText =
      /* z-index 40: below every page's pop-up windows (Tailwind z-50, the hub's 110),
         so it never covers their buttons. Page content gets matching space below. */
      'position:fixed;left:0;right:0;bottom:0;z-index:40;display:flex;align-items:center;' +
      (narrow
        ? 'gap:6px;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;padding:6px 10px;'
        : 'gap:10px;flex-wrap:wrap;padding:10px 16px;') +
      /* Its own line-height and box-sizing, for the same reason the
         select has its own size: this sits on somebody else's page. */
      'font-family:Inter,system-ui,sans-serif;line-height:1.3;box-sizing:border-box;' +
      'font-size:13px;font-weight:500;box-shadow:0 -1px 2px rgba(16,24,40,.05);' +
      (v ? 'background:#b07d2e;color:#fff'
        : am ? 'background:#3d6263;color:#fff'
        : 'background:#fff;color:#374151;border-top:1px solid #e5e7eb');

    /* THE ONE LIST (Martin, 15 Oct 2026): every team and group the church
       has (the teams collection, Teams & groups), in its order, archived ones
       left out - and "Everyone", a church member on no team. */
    var opts = '<option value="' + EVERYONE + '"' + (v && v.team === EVERYONE ? ' selected' : '') + '>Everyone (no team)</option>'
      + teamChoices(Object.keys(TEAMS)).map(function (t) {
      /* Escaped: the office names teams now, on Teams & groups. */
      return '<option value="' + vaEsc(t) + '"' + (v && v.team === t ? ' selected' : '') + '>' +
             vaEsc(TEAMS[t].label || t) + '</option>';
    }).join('');

    bar.innerHTML =
      '<span style="font-weight:600;white-space:nowrap;margin:0;padding:0' + (narrow ? ';flex:none' : '') + '">' +
        (narrow
          ? (v ? 'Seeing as' : am ? 'Admin mode' : 'View as')
          : (v ? (v.team === EVERYONE ? 'Seeing the site as a church member on no team'
                 : 'Seeing the site as a ' + (TEAMS[v.team] ? TEAMS[v.team].label : v.team) +
                 ' ' + (v.admin ? 'admin' : 'member'))
               : am ? 'Admin mode: the whole site'
               : 'Your teams. View the site as')) +
      '</span>' +
      '<select id="egbc-va-team" style="font-family:inherit;font-size:13px;font-weight:500;' +
        /* Own colours: in view-as mode the bar's text is white, and a select inherits it - white names on a white list. */
        'background:#fff;color:#111827;' +
        /* AND ITS OWN SIZE. This is shared chrome sitting on somebody
           else's page, and a page that styles a bare `select` styles
           this one: maintenance.html has
           `.inp,select,textarea{min-height:48px;width:100%}`, which
           pushed the strip onto its own line and made it 61px instead
           of 45. Said here rather than hoped for. */
        /* margin:0 too: Library gives every select margin-bottom:20px. */
        'width:auto;min-width:0;max-width:52vw;min-height:0;margin:0;box-sizing:border-box;flex:none;' +
        'height:32px;border-radius:8px;padding:0 10px;border:1px solid ' +
        (v ? 'rgba(255,255,255,.45)' : '#d1d5db') + '">' +
        '<option value="">Myself</option>' + opts +
      '</select>' +
      /* 'As an admin' only means something once a team is chosen. Ticking it on
         'Myself' used to reload and untick, which looked broken - so it waits. */
      '<label style="display:flex;align-items:center;gap:6px;white-space:nowrap;' +
        /* margin:0 and padding:0 because a page that styles a bare
           `label` styles this one - Library has
           `label{display:block;margin-bottom:8px;padding-left:2px}`. */
        /* 32px tall: a tap target on a phone (the going-live audit: 60x17). */
        'margin:0;padding:0;min-height:32px;font-size:13px;' +
        (narrow ? 'flex:none;' : '') + 'cursor:' + (v ? 'pointer' : 'default;opacity:.55') + '"' +
        (v ? '' : ' title="Choose a team first"') + '>' +
        '<input type="checkbox" id="egbc-va-admin" style="width:18px;height:18px;min-height:0;margin:0;flex:none"' + (v && v.admin ? ' checked' : '') + (v ? '' : ' disabled') + '>' +
        (narrow ? ' admin' : ' as an admin') +
        /* The hint is the first thing to go on a phone: the checkbox is
           already greyed out and carries the same words in its title. */
        (v || narrow ? '' : ' <span style="font-weight:400">(choose a team first)</span>') +
      '</label>' +
      /* Admin mode's switch. Only when not viewing as somebody: then the way
         back to yourself is the button that matters. */
      (v ? '' : '<button id="egbc-va-mode" style="font-family:inherit;font-size:13px;font-weight:500;' +
           'height:32px;border-radius:8px;padding:0 12px;cursor:pointer;white-space:nowrap;' +
           (am ? 'border:none;background:#fff;color:#3d6263;' : 'border:1px solid #d1dfdf;background:#fff;color:#3d6263;') +
           (narrow ? 'flex:none' : 'margin-left:auto') + '">' +
           (am ? (narrow ? 'My teams' : 'Back to my teams') : (narrow ? 'Admin' : 'Admin mode')) +
           '</button>') +
      (v ? '<button id="egbc-va-off" style="font-family:inherit;font-size:13px;font-weight:500;' +
           'height:32px;border-radius:8px;padding:0 12px;border:none;cursor:pointer;background:#fff;' +
           'color:#b07d2e;white-space:nowrap;' + (narrow ? 'flex:none' : 'margin-left:auto') + '">' +
           (narrow ? 'Me' : 'Back to myself') + '</button>' : '');

    function apply() {
      var team = document.getElementById('egbc-va-team').value;
      var asAdmin = document.getElementById('egbc-va-admin').checked;
      try {
        if (team) sessionStorage.setItem(VIEW_KEY, JSON.stringify({ team: team, admin: asAdmin }));
        else sessionStorage.removeItem(VIEW_KEY);
      } catch (e) {}
      location.reload();
    }

    /* Room underneath, so the last thing on the page can be scrolled clear of the strip. */
    /* And a page's own bar stuck to the bottom (a Save bar) goes up above
       the strip rather than under it (the audit, 27 Oct 2026: "Save" was
       under #egbc-viewas on Health and safety settings and Permissions).
       Pages draw late, so it looks again a few times. */
    var lift = function () {
      var h = bar.offsetHeight;
      [].forEach.call(document.body.querySelectorAll('*'), function (el) {
        if (el === bar || bar.contains(el) || el.id === 'egbc-tabbar') return;
        var cs = getComputedStyle(el);
        if (cs.position !== 'fixed' && cs.position !== 'sticky') return;
        var was = el.getAttribute('data-egbc-lifted');
        /* Not a pop-up's full-screen backdrop (top and bottom 0): that one covers the strip. */
        if (was === null && (cs.bottom !== '0px' || cs.top === '0px')) return;
        if (was === null) el.setAttribute('data-egbc-lifted', '1');
        el.style.bottom = h + 'px';
      });
    };
    var pad = function () { document.body.style.paddingBottom = (bar.offsetHeight + 12) + 'px'; lift(); };
    pad(); window.addEventListener('resize', pad);
    [600, 2000, 5000].forEach(function (t) { setTimeout(lift, t); });

    document.getElementById('egbc-va-team').onchange = apply;
    document.getElementById('egbc-va-admin').onchange = apply;
    var mode = document.getElementById('egbc-va-mode');
    if (mode) mode.onclick = function () { setAdminMode(!adminMode()); location.reload(); };
    var off = document.getElementById('egbc-va-off');
    if (off) off.onclick = function () {
      try { sessionStorage.removeItem(VIEW_KEY); } catch (e) {}
      location.reload();
    };
    viewAsTop(v);
  }

  /* "VIEWING AS", AT THE TOP OF EVERY PAGE (Martin, 14 Oct 2026: he thought
     permissions were broken - the strip at the bottom was easy to miss).
     While a master admin is looking at the site as somebody else, a strip
     across the very top says so in plain words, with the way back. Part of
     the page, not floating, so it covers nothing. */
  function viewAsTop(v) {
    var top = document.getElementById('egbc-viewas-top');
    if (!v) { if (top) top.remove(); return; }
    var who = v.team === EVERYONE ? 'church member on no team' : String(v.team) + (v.admin ? ' admin' : ' member');
    if (!top) {
      top = document.createElement('div');
      top.id = 'egbc-viewas-top';
      top.setAttribute('role', 'status');
      document.body.insertBefore(top, document.body.firstChild);
    }
    /* THE VERY TOP: the website bar puts itself first too, so this goes back
       above it once the page has drawn. */
    [0, 400, 1500].forEach(function (t) {
      setTimeout(function () { var x = document.getElementById('egbc-viewas-top'); if (x && document.body.firstChild !== x) document.body.insertBefore(x, document.body.firstChild); }, t);
    });
    top.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:12px;flex-wrap:wrap;'
      + 'padding:8px 12px;background:#b07d2e;color:#fff;font-family:Inter,system-ui,sans-serif;'
      + 'font-size:14px;font-weight:600;line-height:1.3;text-align:center;box-sizing:border-box;width:100%;position:relative;z-index:96';
    top.innerHTML = '<span>Viewing as ' + (/^[aeiou]/i.test(who) ? 'an ' : 'a ') + who.replace(/[<>&]/g, '') + '</span>'
      + '<button type="button" id="egbc-viewas-back" style="font:600 13px Inter,system-ui,sans-serif;min-height:36px;'
      + 'padding:0 14px;border-radius:8px;border:0;background:#fff;color:#7a5418;cursor:pointer">Back to me</button>';
    document.getElementById('egbc-viewas-back').onclick = function () {
      try { sessionStorage.removeItem(VIEW_KEY); } catch (e) {}
      location.reload();
    };
    /* THE VERY TOP AND THE FULL WIDTH, whatever padding the page puts round
       itself (view-only-rota.html has some): pulled out by the same amount,
       and the space given back underneath. */
    try {
      var cs = getComputedStyle(document.body), n = function (v) { return parseFloat(v) || 0; };
      var t = n(cs.paddingTop) + n(cs.marginTop), l = n(cs.paddingLeft) + n(cs.marginLeft), r = n(cs.paddingRight) + n(cs.marginRight);
      top.style.margin = '-' + t + 'px -' + r + 'px ' + t + 'px -' + l + 'px';
      top.style.width = 'calc(100% + ' + (l + r) + 'px)';
    } catch (e) {}
  }

  var EGBCAuth = {

    auth: auth,
    db: db,
    TEAMS: TEAMS,
    ROLES: ROLES,

    /* Resolves with the profile once signed in and authorised.
       Redirects to login (or shows a no-access message) otherwise. */
    require: function (opts) {
      opts = opts || {};
      return new Promise(function (resolve) {
        auth.onAuthStateChanged(function (user) {
          if (!user) {
            sessionStorage.setItem('egbc_return_to', location.pathname.split('/').pop() + location.search);
            location.href = LOGIN_PAGE;
            return;
          }

          currentUser = user;

          /* A chosen church the sign-in does not carry is forgotten, and the
             page opens again on the person's own data. */
          if (CHURCH && !global.__egbcChurchChecked) {
            global.__egbcChurchChecked = true;
            churchFromAddress().then(function () { return user.getIdTokenResult(); }).then(function (t) {
              var c = (t && t.claims && t.claims.churches) || [];
              if (c.indexOf(CHURCH) !== -1) return;
              /* Not yet: the church may hold their verified address
                 (hqJoinChurch, functions/church-join.js). Joined, the page
                 opens again with the church on the sign-in; otherwise the
                 church is forgotten. */
              callFunction('hqJoinChurch', { churchId: CHURCH }).then(function (r) {
                r = (r && r.data !== undefined) ? r.data : r;
                if (r && r.joined) return user.getIdToken(true).then(function () { location.reload(); });
                throw new Error('not joined');
              }).catch(function () {
                /* On the church's own address there is nothing to forget:
                   the page stays the church's, and its rules show only
                   what is public. */
                if (ADDRESS) return;
                try { localStorage.removeItem('egbc-church'); } catch (e) {}
                var u = new URL(location.href); u.searchParams.delete('church');
                location.replace(u.toString());
              });
            }).catch(function () {});
          }

          /* The teams read goes alongside the profile read, not after it:
             both are needed before a page draws, and one after the other
             would put two round trips in front of every page. It never
             rejects - the built-in table is a complete answer - so it
             cannot stop anybody getting in. */
          /* A YOUNG PERSON (a Youth Hub code: the youth claim) is stopped
             here, before the profile: they have no record of their own, and
             loading one would write a 'pending' users record for a code
             and show "We do not recognise that address" with Sign out (the
             youth refused-card check, 6 Nov 2026). refusedCard shows them
             the Youth Hub's way back. The Youth Hub itself uses optional(). */
          youthClaim(user).then(function (youth) {
            if (youth) { var stop = new Error('A Youth Hub sign-in on a team page.'); stop.code = 'permission-denied'; throw stop; }
            return Promise.all([loadProfile(user), loadTeams()]);
          }).then(function (both) {
            var profile = both[0];
            /* After the profile, because it needs the member id - and the
               Running things tabs are decided before the page draws. */
            return Promise.all([loadBookingsAdmin(profile && profile.memberId), loadBuildingLead(profile && profile.memberId), loadGroupLeadAndDataLead(profile && profile.memberId), loadSermonsAdmin(profile && profile.memberId),
                                loadCareLead(profile && profile.memberId), loadMoneyTeam(), loadTrusteeTeam(profile), loadFeatures(),
                                loadEventTeam(profile, user && user.uid), loadPlanGroups(profile), loadKidsTeams(profile), loadServiceRoles(), loadChurchWords()])
              .then(function () { return both; });
          }).then(function (both) {
            var profile = both[0];
            currentProfile = profile;

            /* A PARENT WHO IS NOT IN THE ADDRESS BOOK (Martin, N-6b; FINDINGS-
               notify N-5.5). They may be called to collect their child, and
               Parents' Sunday is for them, so the app - and only a page that
               asks with data-allow-pending="parent" - lets them in, NARROWLY:
               a VERIFIED address (an unverified one could be anybody who
               typed it), no address book record at all (not 'ambiguous', and
               not "in the book but on no team"), and the page is told, so it
               draws Parents' Sunday and Notifications and nothing else. The
               rules are unchanged: they are 'pending' there as everywhere. */
            if (opts.allowPending === 'parent' && profile.status === 'pending'
                && !profile.memberId && user.emailVerified) {
              profile.parentOnly = true;
              resolve(profile);
              return;
            }

            if (profile.status !== 'active') {
              if (profile.status === 'ambiguous' && profile.candidates && profile.candidates.length) {
                EGBCAuth._choosePage(profile);
                return;
              }

              var title, message;
              if (profile.status === 'ambiguous') {
                title = 'Which of you is this?';
                message = 'That address is shared by more than one person on a team, so we ' +
                          'cannot tell who has signed in. A member of the Core Team needs to ' +
                          'link it to the right person - ask them, then reload this page.' +
                          '<br><br>If you are in the youth group, you want an access code ' +
                          'instead: <a href="youth-access.html" style="color:#5f7a4a;font-weight:800">enter a code</a>.';
              } else if (profile.memberId) {
                title = 'No teams yet';
                message = 'You are in the address book but no teams are ticked against you yet. ' +
                          'Ask a member of the Core Team to tick them, then reload this page.';
              } else {
                title = 'We do not recognise that address';
                message = 'You have signed in with an address the church does not have on file. ' +
                          'Ask a member of the Core Team to link it to your record - they can ' +
                          'see it listed already. Once they do, reload this page.';
              }
              EGBCAuth._blockPage(title, message, profile);
              return;
            }

            var no = guardRefusal(opts, profile);
            /* Book a room counts the office job (team jobs, H-9), and the
               worship side's teams share by job (inTeam), both of which
               loadPerms() reads: asked for only when the answer turns on it. */
            if (no && (opts.leadsOrCore || opts.alsoJob || opts.job || opts.team) && !PERMS.ready) {
              loadPerms().catch(function () {}).then(function () {
                var again = guardRefusal(opts, profile);
                if (again) { EGBCAuth._blockPage(again[0], again[1], profile); return; }
                mountViewAsBar();
                resolve(profile);
              });
              return;
            }
            if (no) { EGBCAuth._blockPage(no[0], no[1], profile); return; }

            mountViewAsBar();
            resolve(profile);
          }).catch(function (e) {
            /* A young person (the youth claim, no sign-in record of their own)
               or anyone else whose profile read is refused gets a plain card,
               never the raw error: refusedCard (Martin, 5 Nov 2026; the
               events window's full Stage 3 run, 6 Nov 2026, found the same). */
            refusedCard(user, e);
          });
        });
      });
    },

    /* Resolves with the profile, or null if signed out. Never redirects. */
    optional: function () {
      return new Promise(function (resolve) {
        auth.onAuthStateChanged(function (user) {
          if (!user) { resolve(null); return; }
          currentUser = user;
          /* A Youth Hub code (the youth claim) has no profile, and loading
             one would write a 'pending' users record for it (the youth
             refused-card check, 6 Nov 2026: the shell's bar and the Youth
             Hub both ask here). No profile is the answer. */
          youthClaim(user).then(function (youth) {
            if (youth) { resolve(null); return; }
            return loadProfile(user).then(function (p) {
              currentProfile = p; mountViewAsBar(); resolve(p);
            });
          }).catch(function () { resolve(null); });
        });
      });
    },

    profile: function () { return currentProfile; },
    user: function () { return currentUser; },

    /* The teams that decide what a person can see. A child team (Choir)
       resolves to its parent (Worship Team). The raw markers are left
       untouched on the profile, because the rota still needs them. */
    effectiveTeams: function () {
      var v = viewAs();
      if (v) return v.team === EVERYONE ? [] : [v.team];
      if (!currentProfile) return [];
      var out = [];
      (currentProfile.teams || []).forEach(function (t) {
        var cfg = TEAMS[t];
        var resolved = (cfg && cfg.parent) ? cfg.parent : t;
        if (out.indexOf(resolved) === -1) out.push(resolved);
      });
      return out;
    },

    /* Content tabs. Children fold into their parent; Core Team is not a
       content team, so it is handled separately as the Admin tab. */
    EVERYONE: EVERYONE,
    /* The Home choices (the hub's "Home shows"): every team and group this
       person is in - every one there is for a master admin - in the
       church's order. "Everyone" is added by the page, first. */
    /* "View as" choices, the website's and the app's: every team and group
       in the church's order, nothing archived. Everyone is added first by
       whoever draws the list. */
    viewAsChoices: function () { return teamChoices(Object.keys(TEAMS)); },
    homeChoices: function () {
      /* The whole church's teams only in admin mode; otherwise this person's
         own, master admin or not. */
      return reallyMaster() && adminMode() && !viewAs()
        ? teamChoices(Object.keys(TEAMS))
        : teamChoices(EGBCAuth.tabTeams());
    },

    tabTeams: function () {
      var out = EGBCAuth.effectiveTeams().filter(function (t) {
        return TEAMS[t] && !TEAMS[t].parent;
      });
      /* Karen administers Kids Church without being on the rota for it, so
         the areas someone manages are reachable too. */
      EGBCAuth.adminAreas().forEach(function (t) {
        if (TEAMS[t] && !TEAMS[t].parent && out.indexOf(t) === -1) out.push(t);
      });
      return out;
    },

    /* A CORE TEAM COVERS ITS TEAMS (Martin, 11 Oct 2026: "core team cant see
       worship and AV"; H-15, 26 Oct: each core team only its own). On the
       old portal the Core Team link showed every Worship & AV item plus its
       own, so a member of a core team counts as on each team it covers. */
    inTeam: function (team) {
      var mine = EGBCAuth.effectiveTeams();
      if (mine.indexOf(team) !== -1) return true;
      var side = worshipAv();
      if (side.indexOf(team) !== -1 &&
          mine.some(function (t) { return side.indexOf(t) !== -1; })) return true;
      return coversOf(mine).indexOf(team) !== -1;
    },
    /* The teams this person covers through their core teams (H-15). */
    covers: function () { return coversOf(EGBCAuth.effectiveTeams()); },
    /* WHO MAY DO WHAT (H-14): the Permissions screen's answer for this
       person. loadPerms() reads the ticks, the team jobs and the person's
       own exceptions once (and fetches egbc-team-jobs.js and
       egbc-permissions.js if the page did not load them); may(action) is
       false until it has. A master admin may always. */
    /* WOULD A PAGE'S GUARD LET THIS PERSON IN? (the access matrix, H-16).
       opts as the page's egbc-guard.js tag gives them; '' for yes, or the
       refusal's title. The same decision require() makes. */
    /**
     * The teams a guard means when it names them by job (egbc-guard.js):
     * data-job with data-role (the job's teams), data-core-of (the core
     * teams over a job's teams) and data-youth-groups (youthGroups). null
     * for a guard that names none this way. After loadPerms().
     * @param {Object} opts the guard's options @returns {string[]|null}
     */
    guardTeams: function (opts) {
      var split = function (v) { return String(v).split(',').map(function (j) { return j.trim(); }); };
      if (opts.team) return null;
      if (opts.coreOf) {
        var of = jobTeamIds(split(opts.coreOf));
        return Object.keys(TEAMS).filter(function (t) {
          return !TEAMS[t].archived && (TEAMS[t].coreFor || []).some(function (c) { return of.indexOf(c) !== -1; });
        });
      }
      if (opts.youthGroups) return EGBCAuth.youthGroups();
      if (opts.job && opts.role) return jobTeamIds(split(opts.job));
      return null;
    },
    /**
     * The church's youth groups: the youth job's teams, and the under-18
     * teams the core team over them covers - not the children's teams nor
     * core teams themselves. functions/family.js youthGroupsOf is its twin.
     * @returns {string[]} team ids
     */
    youthGroups: function () {
      var youth = jobTeamIds(['youth']), kids = jobTeamIds(['children']), out = youth.slice();
      Object.keys(TEAMS).forEach(function (c) {
        var covers = TEAMS[c].coreFor || [];
        if (!covers.some(function (t) { return youth.indexOf(t) !== -1; })) return;
        covers.forEach(function (t) {
          var T = TEAMS[t];
          if (T && T.under18 && !(T.coreFor || []).length && kids.indexOf(t) === -1 && out.indexOf(t) === -1) out.push(t);
        });
      });
      return out;
    },
    guardVerdict: function (opts) {
      var p = currentProfile;
      if (!p) return 'Signed out';
      if (p.status !== 'active') return 'Not active (' + (p.status || 'pending') + ')';
      opts = opts || {};
      /* A guard that names teams by job (guardTeams): those teams, checked
         as data-team is; "member" is being on one of them. None yet is
         master admins only. After loadPerms(), as egbc-guard waits. */
      var teams = EGBCAuth.guardTeams(opts);
      if (teams) {
        if (!teams.length) return EGBCAuth.isMaster() ? '' : 'No access to this page';
        var o2 = {};
        Object.keys(opts).forEach(function (k) { if (['job', 'coreOf', 'youthGroups'].indexOf(k) === -1) o2[k] = opts[k]; });
        o2.team = teams.join(',');
        if (o2.role === 'member') delete o2.role;
        opts = o2;
      }
      var no = guardRefusal(opts, p);
      return no ? no[0] : '';
    },
    /* GOOGLE SIGN-IN INSIDE THE INSTALLED APP (26 Oct 2026; Martin's
       Android phone). A redirect leaves the app: Google opens in a browser
       tab, comes back there, and the sign-in's state - kept in the app -
       is missing ("missing initial state"). Here Google Identity Services
       asks instead: One Tap and Google's own button, through the browser's
       FedCM sheet on Chrome for Android, which draws over the app and
       navigates nowhere. Google hands the page an ID token; Firebase signs
       in with it. Nothing changes for the browser, which keeps its redirect
       and popup. */
    isInstalledApp: function () {
      try { return (global.matchMedia && global.matchMedia('(display-mode: standalone)').matches) || global.navigator.standalone === true; }
      catch (e) { return false; }
    },
    /* opts: { button: element for Google's button, onDone(), onFail(err) }.
       Resolves once Google's sign-in is on screen; rejects if it cannot load. */
    googleInApp: function (opts) {
      opts = opts || {};
      return loadGis().then(function (google) {
        var id = google.accounts.id;
        id.initialize({
          client_id: GOOGLE_WEB_CLIENT,
          callback: function (r) {
            if (!r || !r.credential) { if (opts.onFail) opts.onFail(new Error('Google did not sign you in.')); return; }
            auth.signInWithCredential(firebase.auth.GoogleAuthProvider.credential(r.credential))
              .then(function (u) { if (opts.onDone) opts.onDone(u); }, function (e) { if (opts.onFail) opts.onFail(e); });
          },
          use_fedcm_for_prompt: true, use_fedcm_for_button: true, ux_mode: 'popup',
          auto_select: false, itp_support: true, context: 'signin', cancel_on_tap_outside: false
        });
        if (opts.button) {
          id.renderButton(opts.button, { type: 'standard', theme: 'outline', size: 'large', text: 'continue_with', shape: 'pill',
            logo_alignment: 'left', width: Math.max(200, Math.min(400, opts.button.clientWidth || 320)) });
        }
        id.prompt();
        return true;
      });
    },
    loadPerms: function () { return loadPerms(); },
    /* Whether loadPerms() has read the ticks and the team jobs yet. */
    permsReady: function () { return !!PERMS.ready; },
    /* THE PREACHING PLAN (Martin, 26 Oct 2026): assembled and edited by the
       pastors and elders - a master admin, the Pastor (named in Team
       emails) and the church's overall leaders (the "leadership" job; EGBC:
       the Elders). Seen read-only by whoever may use the Rota planner, and
       nobody else. After loadPerms(); false until then. */
    preachingEditor: function () {
      if (EGBCAuth.isMaster()) return true;
      var p = currentProfile || {}, v = viewAs(), TJ = global.EGBCTeamJobs;
      if (!PERMS.ready) return false;
      if (!v && p.memberId && PERMS.pastor === p.memberId) return true;
      return !!TJ && TJ.onJob(PERMS.jobs, EGBCAuth.effectiveTeams(), 'leadership', PERMS.set);
    },
    /* Who may use the Rota planner: a leader (isLeaderOf: admin, leader by
       role, or a core team covering it) of a team the rota is for - the
       worship, children's and youth jobs' teams. After loadPerms(). */
    /* ON A TEAM WITH A ROTA: a team of theirs whose Teams & groups entry
       has a rota (a group - rota: false - has none; a team the list does
       not know counts as none). For the Availability form (the reviewer,
       27 Oct 2026: everyone on a rota team fills it in). View as answers
       for the team being viewed. */
    /* The jobs this person's teams do (churchSettings/teamJobs; H-9), for
       the Menu's `job` entries. After loadPerms(); none until then. View as
       answers for the team being viewed. */
    myJobs: function () {
      var TJ = global.EGBCTeamJobs;
      if (!PERMS.ready || !TJ) return [];
      /* With the teams their core team covers, as the rules' myTeams() has
         them (the events window's F-297: covered teams count everywhere). */
      var own = EGBCAuth.effectiveTeams(), mine = own.concat(coversOf(own));
      return TJ.JOBS.map(function (j) { return j.id; })
        .filter(function (j) { return TJ.onJob(PERMS.jobs, mine, j, PERMS.set); });
    },
    onRotaTeam: function () {
      if (EGBCAuth.isMaster()) return true;
      return EGBCAuth.effectiveTeams().some(function (t) { return !!TEAMS[t] && TEAMS[t].rota !== false; });
    },
    /* The church's word for a member (H-12): "Church member" unless the
       church has its own ("On the electoral roll"). */
    memberWord: function () { return WORDS.memberWord || 'Church member'; },
    ministerTitle: function () { return WORDS.ministerTitle || 'minister'; },
    serviceDay: function () { return WORDS.serviceDay || 'Sunday'; },
    /* What the church calls the meeting where its members vote (Your
       church; "Church meeting" unless it has its own, a parish's "Annual
       parish meeting"). many: "…meetings". inSentence: the first letter
       small, unless it starts with capitals ("APCM"). */
    meetingWord: function (many, inSentence) {
      var w = WORDS.meetingWord || 'Church meeting';
      if (inSentence && !/^[A-Z][A-Z]/.test(w)) w = w.charAt(0).toLowerCase() + w.slice(1);
      return w + (many ? 's' : '');
    },
    /* [[role name, who]] for a service's slides and cards (H-11): EGBC's
       Service Leader and Speaker unless the church has its own roles. */
    /* Is this kind a service (H-11)? With nothing stored, the page's own
       EGBC list (egbcList) answers, as it always did. */
    isServiceType: function (type, egbcList) {
      if (SERVICES.S && SERVICES.cfg) return SERVICES.S.isService(SERVICES.cfg, type);
      return (egbcList || (SERVICES.S ? SERVICES.S.serviceNames(null) : [])).indexOf(type) !== -1;
    },
    slideRoles: function (ev) {
      if (SERVICES.S) return SERVICES.S.slideRoles(SERVICES.cfg, ev);
      return [['Service Leader', (ev && ev.serviceLeader) || ''], ['Speaker', (ev && ev.speaker) || '']];
    },
    /* The church's teams for a team job (H-9), once loadPerms() has run;
       before then, EGBC's defaults. */
    teamsForJob: function (job) {
      var TJ = global.EGBCTeamJobs;
      return TJ ? TJ.teamsFor(PERMS.ready ? PERMS.jobs : null, job, PERMS.ready ? PERMS.set : {}) : [];
    },
    /* The church's services and service roles (H-11, egbc-services.js):
       resolves { S: EGBCServices, cfg }, with the team jobs loaded too. */
    services: function () {
      return Promise.all([sibling('egbc-services.js', '202610300900'), loadPerms().catch(function () {})])
        .then(function () { return global.EGBCServices.load(db); })
        .then(function (cfg) { return { S: global.EGBCServices, cfg: cfg }; });
    },
    rotaPlannerUser: function () {
      if (EGBCAuth.isMaster()) return true;
      var TJ = global.EGBCTeamJobs;
      if (!PERMS.ready || !TJ) return false;
      return ['worship', 'children', 'youth'].some(function (j) {
        return TJ.teamsFor(PERMS.jobs, j, PERMS.set).some(function (t) { return EGBCAuth.isLeaderOf(t); });
      });
    },
    may: function (id) {
      if (EGBCAuth.isMaster()) return true;
      var P = global.EGBCPermissions, p = currentProfile || {};
      if (!P || !PERMS.ready) return false;
      var cores = {};
      Object.keys(TEAMS).forEach(function (t) { if ((TEAMS[t].coreFor || []).length) cores[t] = TEAMS[t].coreFor; });
      var v = viewAs();
      return P.may({ master: false, teams: EGBCAuth.effectiveTeams(), adminFor: v ? (v.admin ? [v.team] : []) : (p.adminFor || []),
          roles: v ? {} : (p.roles || {}), memberId: v ? '' : (p.memberId || '') },
        id, { perms: PERMS.perms, jobs: PERMS.jobs, set: PERMS.set, exceptions: v ? [] : PERMS.exceptions, cores: cores,
              today: localDayIso(), TJ: global.EGBCTeamJobs });
    },
    /* Pin boards (26 Oct 2026): every board, and this person's - on one of
       its teams, administering one, or on a core team covering one. A
       master admin may open every board. None is none: no fallback. */
    boards: function () { return boards(); },
    myBoards: function () {
      return boards().filter(function (b) {
        return EGBCAuth.isMaster() || b.teams.some(function (t) { return EGBCAuth.inTeam(t) || EGBCAuth.isAdminOf(t); });
      });
    },
    /* The same for any teams (the hub's Home choice asks about one). */
    coversOfTeams: function (teams) { return coversOf(teams || []); },
    isCoreTeam: function (team) { return !!(TEAMS[team] && (TEAMS[team].coreFor || []).length); },
    /* LEADS A TEAM, OR IS ON A CORE TEAM (Martin, 26 Oct 2026: "Book a room:
       core teams and team leaders only"). A master admin; anybody who
       administers a team; a leader by role on one; anybody on a core team.
       The Menu, the app and a page's data-leads guard all ask this. View
       as answers for the person being viewed (roles are not previewed, so
       they count only when not previewing). */
    leadsOrCore: function () {
      if (EGBCAuth.isMaster()) return true;
      if (((EGBCAuth.adminAreas ? EGBCAuth.adminAreas() : (currentProfile || {}).adminFor) || []).length) return true;
      var roles = (currentProfile || {}).roles || {};
      if (!(EGBCAuth.viewingAs && EGBCAuth.viewingAs())
          && Object.keys(roles).some(function (t) { return roleAtLeast(roles, t, 'leader'); })) return true;
      return EGBCAuth.effectiveTeams().some(function (t) { return EGBCAuth.isCoreTeam(t); });
    },
    /* BOOK A ROOM (Martin, 27 Oct 2026: "also for the office and the
       bookings admins"): leadsOrCore(), or on a team doing the office job
       (after loadPerms()), or a site's bookings admin. The Menu, the app's
       What's on and rooms.html's data-leads guard all ask this. The
       bookings admins are never previewed into. */
    /* Leads a building for health and safety or fire safety (the Menu's
       Building risk assessments). Never previewed into. */
    /* Never previewed into, as isBuildingLead. */
    isGroupLeader: function () { return !(EGBCAuth.viewingAs && EGBCAuth.viewingAs()) && groupLeader; },
    /* An admin of a kids team (View as answers for the person viewed as),
       or a kids group's leader (never previewed into). */
    isKidsLead: function () {
      /* With no kids settings yet, the teams doing the children job. */
      var TJ = global.EGBCTeamJobs;
      var teams = kidsTeams.length ? kidsTeams : (PERMS.ready && TJ ? TJ.teamsFor(PERMS.jobs, 'children', PERMS.set) : []);
      return teams.some(function (t) { return EGBCAuth.isAdminOf(t); })
        || (!(EGBCAuth.viewingAs && EGBCAuth.viewingAs()) && kidsGroupLeader);
    },
    /* Today's Session Leader on the rota (never previewed into, as a group leader): with the kids
       leads, the safeguarding leads and master admins, the people the check-in desk is for. */
    isKidsSessionLeader: function () { return !(EGBCAuth.viewingAs && EGBCAuth.viewingAs()) && kidsSessionLeader; },
    isDataLead: function () { return !(EGBCAuth.viewingAs && EGBCAuth.viewingAs()) && dataLead; },
    isBuildingLead: function () { return !(EGBCAuth.viewingAs && EGBCAuth.viewingAs()) && buildingLeadOf.length > 0; },
    mayBookRoom: function () {
      if (EGBCAuth.leadsOrCore()) return true;
      if (EGBCAuth.myJobs().indexOf('office') !== -1) return true;
      return !(EGBCAuth.viewingAs && EGBCAuth.viewingAs()) && bookingsAdminOf.length > 0;
    },
    /* Whether any of these teams (or what they cover) has a plan group. */
    planGroupFor: function (teams) {
      var all = (teams || []).concat(coversOf(teams || []));
      return planGroups.some(function (g) { return g.teamName && all.indexOf(g.teamName) !== -1; });
    },

    /* Can act on this area: either they administer it, or they are on it. */
    /* A LEADER OF THIS TEAM, as a page's data-role="leader" guard decides it
       (require() below): a master admin, the team's leader or admin, or a
       core team covering it (H-15). The Menu asks this, so it never offers
       a page that then says "Not enough permissions" (audit, 15 Oct 2026). */
    isLeaderOf: function (team) {
      if (EGBCAuth.isMaster()) return true;
      var p = currentProfile || {};
      if (!(EGBCAuth.viewingAs && EGBCAuth.viewingAs()) && roleAtLeast(p.roles, team, 'leader')) return true;
      if (EGBCAuth.isAdminOf(team)) return true;
      return coversOf(EGBCAuth.effectiveTeams()).indexOf(team) !== -1;
    },
    hasRole: function (team) {
      return EGBCAuth.isAdminOf(team) || EGBCAuth.inTeam(team);
    },

    /* Three levels.
         masterAdmin  - everything, everywhere, including making admins
         adminFor[]   - manages those areas only
         member       - their own team's pages, plus anything open to everyone  */

    /* The four levels, for a page deciding what to draw. Section 21 says
       members-only things are HIDDEN rather than shown locked, so a page asks
       these before it draws, not after somebody has pressed something. */
    /* Call one of the hub's functions, signed in. The page does not repeat
       the region or the emulator port, and does not need a fourth Firebase
       script tag to do it - see callFunction above. */
    /* opts.timeoutMs: how long to wait before giving up, for the few calls
       that take longer than the usual 8 seconds (the reviewing window, 23
       Oct 2026: the safeguarding AI draft takes about 45 seconds). Capped
       at 9 minutes, a function's own longest; without it, 8 seconds as
       before. */
    call: function (name, data, opts) {
      var t = opts && Number(opts.timeoutMs);
      return callFunction(name, data, t > 0 ? Math.min(t, 540000) : undefined);
    },
    /* The address of one of the hub's functions - the emulator's on the
       emulator, the live one otherwise - for a page that has to reach it
       some other way, e.g. a beacon as the page closes (reviewing window,
       22 Oct 2026: egbc-present.js worked this out a second time). The
       same address call() posts to. */
    functionUrl: function (name) {
      return FUNCTIONS_BASE + '/' + encodeURIComponent(String(name || ''));
    },

    /* THE CHURCHES THIS PERSON BELONGS TO (multi-church step 1): the
       server keeps them in the sign-in's claims (functions/hq-directory.js).
       fresh: true asks for a new token first, for straight after a change.
       Resolves to a list of church ids; [] when signed out or in none. */
    /* The church this page is for (H-6), or '' for EGBC's top-level data. */
    churchId: function () { return CHURCH; },
    /* The church the web address names (H-6 step 4): a Promise of its id,
       '' when the address names none. See churchFromAddress above. */
    churchFromAddress: churchFromAddress,
    /* the slug of a church's own address (<slug>.churchhq.co.uk), or '' */
    addressSlug: function () { return ADDRESS; },
    /* A link to another page of this church's: on today's shared address
       the church goes with it; on the church's own address it is not needed. */
    churchLink: function (url) {
      if (!CHURCH || ADDRESS) return url;
      var u = new URL(url, location.href); u.searchParams.set('church', CHURCH);
      return u.pathname.split('/').pop() + u.search + u.hash;
    },
    churches: function (fresh) {
      if (!auth || !auth.currentUser) return Promise.resolve([]);
      return auth.currentUser.getIdTokenResult(!!fresh).then(function (t) {
        var c = t && t.claims && t.claims.churches;
        return Array.isArray(c) ? c.slice() : [];
      }, function () { return []; });
    },

    /* EVERY EMAIL A PAGE SENDS (Martin, 21 Oct 2026: "v2 doesn't use Calla
       at all"): through the hub's hubSend, which asks who may send to whom
       and sends through Church HQ's Resend. msg: { source, ref?, to,
       subject, html, replyTo?, attachments? }. NEVER REJECTS - it answers
       { ok, error, sent, failed } the way the old send service did, so a
       page's own "it did not send" path still works. Up to five minutes:
       a term's rotas with their PDFs take a while. */
    sendEmail: function (msg) {
      if (!auth || !auth.currentUser) return Promise.resolve({ ok: false, error: 'Please sign in to send email.' });
      return callFunction('hubSend', msg || {}, 300000).then(function (r) {
        return { ok: !!(r && r.ok), error: (r && r.error) || '', sent: (r && r.sent) || 0, failed: (r && r.failed) || [], stubbed: !!(r && r.stubbed) };
      }, function (e) {
        return { ok: false, error: (e && e.message) || String(e), code: (e && e.code) || '' };
      });
    },

    /** True when only under-18s hold this address in the address book the
     * page has (ticked Under 16 or Under 18): hubSend refuses a message with
     * one in it, so a team list leaves it out and says who. A child on a
     * parent's address is not left out (functions/under18.js).
     * @param {string} email @param {object[]} book address-book records */
    under18Only: function (email, book) {
      var e = String(email || '').trim().toLowerCase();
      var holders = (book || []).filter(function (m) { return m && String(m.email || '').trim().toLowerCase() === e; });
      return holders.length > 0 && holders.every(function (m) { return m.isMinor === true || m.under18 === true; });
    },

    isAttender: function () {
      return !!(currentProfile && currentProfile.attender === true);
    },

    isChurchMember: function () {
      return !!(currentProfile && currentProfile.churchMember === true);
    },

    /* What "signed in and allowed in" used to mean: on a team, or
       administering something. A page that is for volunteers asks this, not
       whether somebody is signed in. */
    isVolunteer: function () {
      if (!currentProfile) return false;
      return (currentProfile.teams || []).length > 0
             || (currentProfile.adminFor || []).length > 0
             || currentProfile.masterAdmin === true;
    },

    /* A members' room: the church's own list says so (churchSettings/video,
       members: true, set on each room; a meeting's own room booked from one
       keeps it). The pages that ask load the rooms first (EGBCVideo.load). */
    membersRoom: function (room) {
      var Vd = global.EGBCVideo;
      return !!room && !!(Vd && Vd.members && Vd.members(room));
    },
    mayJoinRoom: function (room) {
      if (!EGBCAuth.membersRoom(room)) return true;
      return EGBCAuth.isChurchMember();
    },

    /* MEETINGS (27 Oct 2026; Martin: "The only meetings a non-admin should
       see is the ones they are invited to. They can be given permission
       (e.g. a small group leader) but not by default."). One rule for every
       list and every join: Meetings (meeting.html), the hub's card, Core
       Team > Meetings and the app's (egbc-core-meetings.js).
       Invited: named on it (a role on the rota, an invitee, whoever set it
       up), or it is for one of my teams or a team my core team covers. More
       is the Permissions screen's "meetingsAll", never on by default; a
       master admin sees all. A members' meeting keeps its own rule. */
    seesAllMeetings: function () { return EGBCAuth.isMaster() || EGBCAuth.may('meetingsAll'); },
    /* THE MEETINGS SPLIT (Martin, 28 Oct 2026; functions/meeting-split.js):
       a meeting's event holds what the rota needs; its title and notes,
       organiser and invitees are in meetings/{id}, which only the invited
       may read. */
    isMeetingKind: function (type, room) {
      return !!room && !EGBCAuth.isServiceType(type, ['Sunday Morning Worship', 'Evening Carol Service', 'Midnight Service', 'Special Service', 'LOUD Worship']);
    },
    /* events (with ids) -> the same, each meeting's own part merged in where
       this person may read it; ev.private = true where they may not. */
    meetingDetails: function (events) {
      return Promise.all((events || []).map(function (ev) {
        if (!ev || ev.meeting !== true) return ev;
        return MEETING_CACHE[ev.id] ? Object.assign({}, ev, MEETING_CACHE[ev.id])
          : db.collection('meetings').doc(ev.id).get().then(function (s) {
              var m = s.exists ? s.data() : {};
              MEETING_CACHE[ev.id] = { description: m.description || '', organiserUid: m.organiserUid || '', invitees: m.invitees || [] };
              return Object.assign({}, ev, MEETING_CACHE[ev.id]);
            }, function () { return Object.assign({}, ev, { private: true }); });
      }));
    },
    /* A new meeting, both parts at once: fields as an event's, description
       and organiserUid included. Resolves its id.
       EVERY MEETING ITS OWN ROOM (Martin's test, 28 Oct 2026): a meeting
       with a video call is saved with videoRoom "m-<its id>", and the hub
       makes its Daily room (functions/meeting-rooms.js) - never a standing
       room, so never another meeting's link. A standing room it was booked
       into is kept as roomFrom (its hosts, members-only). */
    saveMeeting: function (fields) {
      var ref = db.collection('events').doc(), ev = Object.assign({}, fields, { meeting: true }), mine = {};
      if (ev.videoRoom) {
        if (ev.videoRoom !== 'own' && !/^m-/.test(ev.videoRoom)) ev.roomFrom = ev.videoRoom;
        ev.videoRoom = 'm-' + ref.id;
      }
      ['description', 'organiserUid', 'invitees'].forEach(function (k) { if (ev[k] !== undefined) { mine[k] = ev[k]; delete ev[k]; } });
      ['teams', 'date', 'startTime', 'endTime', 'videoRoom', 'type'].forEach(function (k) { if (ev[k] !== undefined) mine[k] = ev[k]; });
      mine.updatedAt = new Date().toISOString(); mine.updatedBy = (currentUser && currentUser.uid) || '';
      var b = db.batch();
      b.set(db.collection('meetings').doc(ref.id), mine);
      b.set(ref, ev);
      return b.commit().then(function () {
        MEETING_CACHE[ref.id] = mine;
        if (!ev.videoRoom) return ref.id;
        /* Its room now, so its link is there to share at once. */
        return EGBCAuth.meetingRoom(ref.id).then(function () { return ref.id; }, function () { return ref.id; });
      });
    },
    /* A meeting's own room: made if it is not yet, and added to this page's
       list of rooms. Resolves { key, url, label }. */
    meetingRoom: function (id) {
      return EGBCAuth.call('meetingRoom', { event: id }, { timeoutMs: 30000 }).then(function (r) {
        if (r && r.url && global.EGBCVideo && global.EGBCVideo.add) global.EGBCVideo.add({ key: r.key, label: r.label, url: r.url, meeting: id });
        return r;
      });
    },
    /* May I invite people to it, or cancel it: its organiser, a master
       admin, or an admin of one of its teams (the server decides,
       functions/meeting-manage.js). ev: with its own part merged in. */
    mayManageMeeting: function (ev) {
      if (!ev || ev.private) return false;
      if (EGBCAuth.isMaster()) return true;
      if (currentUser && ev.organiserUid && ev.organiserUid === currentUser.uid) return true;
      var admin = (currentProfile && currentProfile.adminFor) || [];
      return (ev.teams || []).some(function (t) { return admin.indexOf(t) !== -1; });
    },
    /* Cancel a meeting: "Are you sure?", then the hub tells whoever was
       emailed, closes its room and deletes it. Resolves true when done. */
    cancelMeeting: function (ev) {
      var what = (ev.type || 'This meeting') + (ev.description ? ' · ' + ev.description : '');
      if (!global.confirm('Cancel and delete "' + what + '"?\n\nAnyone who was emailed an invitation is told it is cancelled, and its video room is closed. This cannot be undone.')) return Promise.resolve(false);
      return EGBCAuth.call('meetingCancel', { event: ev.id }, { timeoutMs: 60000 }).then(function (r) {
        delete MEETING_CACHE[ev.id];
        global.alert('Cancelled.' + (r && r.emailed ? ' ' + r.told + ' of ' + r.emailed + ' people invited by email were told.' : ''));
        return true;
      }, function (e) { global.alert('Could not cancel it: ' + ((e && e.message) || e)); return false; });
    },
    /* A meeting's title or notes changed. */
    setMeetingField: function (id, field, value) {
      /* The rota's notes box saves on blur, and is blank for a moment before
         the meeting's own part has been read: until it has, a blank never
         replaces its words. Once read, clearing the box clears them
         (functions/meeting-split.js keeps the same rule). */
      if ((field === 'description' || field === 'title') && !String(value == null ? '' : value).trim() && !MEETING_CACHE[id]) return Promise.resolve();
      var p = {}; p[field] = value; p.updatedAt = new Date().toISOString(); p.updatedBy = (currentUser && currentUser.uid) || '';
      return db.collection('meetings').doc(id).set(p, { merge: true }).then(function () {
        MEETING_CACHE[id] = Object.assign(MEETING_CACHE[id] || {}, p);
      });
    },
    invitedTo: function (ev) {
      if (!ev || ev.archived) return false;
      var room = global.EGBCVideo ? global.EGBCVideo.roomFor(ev) : (ev.videoRoom || '');
      if (room && !EGBCAuth.mayJoinRoom(room)) return false;
      /* With no team a meeting is private: its organiser, the people named
         and master admins only. */
      if (EGBCAuth.isMaster() || (EGBCAuth.seesAllMeetings() && (ev.teams || []).length)) return true;
      if (room && EGBCAuth.membersRoom(room)) return true;
      var mine = EGBCAuth.effectiveTeams();
      mine = mine.concat(coversOf(mine));
      if ((ev.teams || []).some(function (t) { return mine.indexOf(teamIdOf(t)) !== -1; })) return true;
      if (viewAs()) return false;
      var mid = (currentProfile && currentProfile.memberId) || '';
      if (currentUser && ev.organiserUid && ev.organiserUid === currentUser.uid) return true;
      if (mid && (ev.invitees || []).indexOf(mid) !== -1) return true;
      return !!mid && Object.keys(ev.assignments || {}).some(function (k) {
        var raw = ev.assignments[k];
        return (Array.isArray(raw) ? raw : [raw]).some(function (x) { return x && x.id === mid; });
      });
    },
    /* The rooms listed for me, and the ones I may open with no meeting:
       my teams' rooms (or covered, or administered), and the members' room
       for a member. */
    roomForMe: function (room) {
      if (!room || !EGBCAuth.mayJoinRoom(room)) return false;
      if (EGBCAuth.seesAllMeetings()) return true;
      var Vd = global.EGBCVideo;
      if (EGBCAuth.membersRoom(room)) return true;
      var mine = EGBCAuth.effectiveTeams();
      mine = mine.concat(coversOf(mine));
      var admin = EGBCAuth.adminAreas ? EGBCAuth.adminAreas() : [];
      var teams = Vd ? Vd.teams(room).concat(Vd.hostTeams(room)) : [];
      return teams.some(function (t) { return mine.indexOf(t) !== -1 || admin.indexOf(t) !== -1; });
    },

    isMaster: function () {
      if (viewAs()) return false;
      return reallyMaster();
    },

    /* For the preview bar itself, which must survive being someone else. */
    isReallyMaster: reallyMaster,
    roleTeam: roleTeam,
    rolesOf: rolesOf,
    roleTeamOf: roleTeamOf,
    roleChoices: roleChoices,
    isGroupPlace: isGroupPlace,
    roleTicks: roleTicks,
    roleStarts: roleStarts,
    /* A team's own logo and title for its pages and apps, each falling back
       to the church's logo and the team's label (the caller has the church's
       logo). @param {string} team @returns {{ logo: string, title: string }} */
    teamLook: function (team) {
      var T = TEAMS[team] || {};
      return { logo: T.logoUrl || '', title: T.title || T.label || team || '' };
    },
    roleFill: roleFill,
    skillsOf: skillsOf,
    placesOf: placesOf,
    placeSkill: placeSkill,
    /* Kept for pages written against it: a place's skill. */
    abilityOf: placeSkill,
    skillName: skillName,
    hasSkill: hasSkill,
    roleNote: roleNote,
    /* The children's and AV teams' places, read when asked: they follow the
       church's teams and team jobs once those have loaded. */
    get KIDS_ROLES() { return roleChoices(['children']); },
    get AV_ROLES() { return roleChoices(['av']); },

    /* Every rota slot this person should see. null means all of them. */
    visibleRoleTeams: function () {
      if (EGBCAuth.isMaster()) return null;
      var mine = EGBCAuth.effectiveTeams() || [];
      var admin = EGBCAuth.adminAreas() || [];
      admin.forEach(function (t) { if (mine.indexOf(t) === -1) mine.push(t); });
      return mine.length ? teamsVisibleTo(mine) : null;
    },
    viewingAs: viewAs,
    adminMode: adminMode,
    setAdminMode: setAdminMode,

    /* ---- Running things: which tabs, and why (NEXT-BRIEF §25) --------

       Martin: "the church Admin might not be core team" and "we do need to
       be able to set groups though so we dont have to individual tick 130
       profiles."

       spacesFor() used to give the whole Running things space to anyone who
       administered anything, or was on Core Team. That is wrong BOTH ways:
       the church administrator may well not be on Core Team, and a Worship
       admin should not get People and Send because they look after Worship.

       SO ACCESS IS SET ON A GROUP, AND PEOPLE ARE PUT IN THE GROUP. A group
       is a team with rota:false carrying `runs`, the tabs its members see.
       Church office has all four; Bookings has Bookings.

       What a person sees adds up from three places, and nothing else:
         - the `runs` of every team or group they are in
         - their own one-off ticks, for the odd exception
         - Bookings, if they are a bookings admin of any site
       A master admin sees all four. CORE TEAM AND "ADMIN FOR" GIVE NOTHING
       by themselves - that is the whole point.

       ONE ANSWER FOR BOTH SCREENS. The app's Running things space and the
       computer's Menu ask this same function, so a person cannot be offered
       a thing on one and refused it on the other.

       VIEW-AS HONOURS IT: a master admin looking as somebody else sees what
       that person sees, or the feature is useless for checking this. */
    /* Looks after sermons and Watch: named in sermonShow/access, or a
       master admin. */
    isSermonsAdmin: function () { return EGBCAuth.isMaster() || sermonsAdmin; },
    /* On the team of at least one event (F-212). Not while previewing. */
    isOnEventTeam: function () { return !viewAs() && eventTeam; },

    /* Whether this church uses a part (above). features() lists them all,
       with each one's default and what is stored, for Church settings. */
    uses: function (name) { return usesFeature(name); },
    features: function () {
      return FEATURES.map(function (f) {
        var v = featureSwitches[f.name];
        return { name: f.name, label: f.label, byDefault: f.on, addOn: !!f.addOn, on: usesFeature(f.name),
          own: typeof v === 'boolean' ? v : f.on, part: P() ? P().partOfFeature(f.name) : '' };
      });
    },
    /* Whole parts (egbc-parts.js): whether the church uses one, whether a
       page's part is on (Menu, app, Home, search), and the stored switches. */
    usesPart: function (id) { return partOn(id); },
    pageUsed: function (url) { return pageUsed(url); },
    partSwitches: function () { return Object.assign({}, featureSwitches.parts || {}); },
    featureSwitches: function () { return Object.assign({}, featureSwitches); },
    reloadFeatures: function () { return loadFeatures(); },

    /* Leads a plan group or is on its team (session-planner.html), or a
       master admin. Viewing as a team: whether that team plans with it. */
    isOnPlanGroup: function () {
      if (EGBCAuth.isMaster()) return true;
      var teams = EGBCAuth.effectiveTeams() || [];
      teams = teams.concat(coversOf(teams));   /* a core team's groups too (H-15) */
      var mid = viewAs() ? '' : ((currentProfile || {}).memberId || '');
      return planGroups.some(function (g) { return (mid && g.leaderIds.indexOf(mid) !== -1) || (g.teamName && teams.indexOf(g.teamName) !== -1); });
    },

    /* Headcounts (headcounts.html): a master admin, or an admin of a team
       the children's settings name - EGBCEvents.mayHeadcount()'s answer,
       without a read of its own, so the Menu can draw at once. */
    mayHeadcount: function () {
      if (EGBCAuth.isMaster()) return true;
      return (EGBCAuth.adminAreas() || []).some(function (t) { return kidsTeams.indexOf(t) !== -1; });
    },

    /* The money team's name (Payments in the Menu). */
    moneyTeam: function () { return moneyTeam; },
    /* Where replies to a job's emails go: the team's own address from Team
       mail, else the church's enquiry email ('' if neither). Asked of the
       server once per job, as only master admins may read Team mail. */
    teamAddress: function (job) {
      TEAM_ADDR[job] = TEAM_ADDR[job] || EGBCAuth.call('teamReplyTo', { job: job })
        .then(function (r) { r = (r && r.data !== undefined) ? r.data : r; return (r && r.address) || ''; },
              function () { delete TEAM_ADDR[job]; return ''; });
      return TEAM_ADDR[job];
    },

    /* The safeguarding lead or deputy (careRouting/status, kept by the
       server). For the Menu's Safeguarding; never previewed into. */
    isSafeguardingLead: function () { return !(EGBCAuth.viewingAs && EGBCAuth.viewingAs()) && sgLead; },
    /* On the trustees' team (the rules' onTeam(sgTrusteeTeam())), as seen -
       View as answers for the person being viewed as. */
    /* By the trustees job once the team jobs are read (F-297: a church that
       gives it to its PCC in team jobs), the setting's team until then. */
    isSgTrustee: function () {
      if (PERMS.ready && global.EGBCTeamJobs) return EGBCAuth.myJobs().indexOf('trustees') !== -1;
      return EGBCAuth.inTeam(trusteeTeam);
    },

    /* Reads Care & support's inbox: the Pastoral team, or the safeguarding
       lead or deputy. NOT a master admin as such - the rules do not let
       one read it, so the Menu does not offer it. View-as honoured through
       effectiveTeams; the lead is never previewed into. */
    /* Never previewed into: being named belongs to the person. */
    isPastoralVisitor: function () { return !(EGBCAuth.viewingAs && EGBCAuth.viewingAs()) && pastoralVisitor; },
    isPastoralLead: function () { return !(EGBCAuth.viewingAs && EGBCAuth.viewingAs()) && pastoralLead; },
    isCareReader: function () {
      /* The pastoral job's teams, as firestore.rules' onPastoral() has them. */
      var pastoral = EGBCAuth.teamsForJob('pastoral');
      var onIt = (EGBCAuth.effectiveTeams() || []).some(function (t) { return pastoral.indexOf(t) !== -1; });
      if (EGBCAuth.viewingAs && EGBCAuth.viewingAs()) return onIt;
      return careLead || onIt;
    },

    runsTabs: function () {
      var ORDER = ['today', 'people', 'bookings', 'send'];
      var v = viewAs();

      /* A master admin sees everything. isMaster() ALREADY returns false
         while viewing as somebody else, so the `!v` here is belt and
         braces rather than the mechanism - removing it changed no test,
         which is how that was established rather than assumed. What makes
         view-as work is the `teams` line below, and breaking THAT is
         caught at once. */
      if (EGBCAuth.isMaster() && !v) return ORDER.slice();

      var p = currentProfile || {};
      var out = {};

      /* Looking as somebody else: their team is all we are told, so the
         answer is that team's runs and nothing personal. */
      var teams = v ? [v.team] : (p.teams || []);
      teams.forEach(function (t) {
        var cfg = TEAMS[t];
        if (!cfg || !cfg.runs) return;
        cfg.runs.forEach(function (r) { out[r] = true; });
      });

      if (!v) {
        /* One-off ticks on the person's own record, for the exception the
           groups do not cover. */
        (Array.isArray(p.runs) ? p.runs : []).forEach(function (r) { out[r] = true; });
        /* A site's bookings admin decides that site's bookings, so refusing
           them the Bookings tab would be a tab missing from somebody who
           can already do the work (F-141.4). */
        if (bookingsAdminOf.length) out.bookings = true;
      }

      return ORDER.filter(function (r) { return out[r]; });
    },

    /* Does this person run anything at all? The space is offered only if
       this is at least one tab, so nobody gets an empty Running things. */
    runsThings: function () { return EGBCAuth.runsTabs().length > 0; },

    /* Manages this particular area. */
    isAdminOf: function (team) {
      var v = viewAs();
      /* An admin of a core team administers the teams it covers (H-15). */
      if (v) return !!v.admin && (v.team === team || coversOf([v.team]).indexOf(team) !== -1);
      if (!currentProfile) return false;
      if (currentProfile.masterAdmin === true) return true;
      var mine = currentProfile.adminFor || [];
      return mine.indexOf(team) !== -1 || coversOf(mine).indexOf(team) !== -1;
    },

    /* Manages anything at all - used to decide whether to show admin at all. */
    isAdmin: function () {
      var v = viewAs();
      if (v) return !!v.admin;
      if (!currentProfile) return false;
      return currentProfile.masterAdmin === true || (currentProfile.adminFor || []).length > 0;
    },

    /* Every area this person administers. */
    adminAreas: function () {
      var v = viewAs();
      /* With the teams their core teams cover (H-15). */
      if (v) return v.admin ? [v.team].concat(coversOf([v.team])) : [];
      if (!currentProfile) return [];
      if (currentProfile.masterAdmin === true) return Object.keys(TEAMS);
      var mine = (currentProfile.adminFor || []).slice();
      return mine.concat(coversOf(mine));
    },

    isOwner: function () { return EGBCAuth.isMaster(); },
    isAnyAdmin: function () { return EGBCAuth.isAdmin(); },

    /* Everything that shares our sign-in must use EGBCAuth.db (declared
       above) and these, rather than firebase.firestore() / firebase.storage(),
       which reach for the default app - the one that now belongs to the page,
       not to us. */
    app: app,
    storage: function () { return storageFor(); },

    chooseIdentity: chooseIdentity,

    signOut: function () {
      return auth.signOut().then(function () { location.href = LOGIN_PAGE; });
    },

    hubUrl: HUB_PAGE,
    loginUrl: LOGIN_PAGE,

    /* Small sign-out header, so every page gets the same one. */
    mountUserChip: function (containerId) {
      var el = document.getElementById(containerId);
      if (!el || !currentProfile) return;
      var initials = (currentProfile.name || currentProfile.email || '?')
        .split(/\s+/).map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase();
      var onHub = location.pathname.split('/').pop() === HUB_PAGE;
      /* DESIGN.md: 13px controls in sentence case, 8px corners, the initials
         in a tinted square rather than a dark circle. Inline styles, because
         the pages that mount this do not all load the same stylesheet. */
      var L = 'font:500 13px Inter,system-ui,sans-serif;color:#6b7280;text-decoration:none;'
            + 'padding:6px 8px;border-radius:8px;cursor:pointer;background:none;border:none';
      el.innerHTML =
        '<div style="display:flex;align-items:center;gap:8px">' +
          (onHub ? '' : '<a href="' + HUB_PAGE + '" style="' + L + '">Hub</a>') +
          '<div style="display:flex;align-items:center;gap:8px;background:#fff;border:1px solid #e5e7eb;' +
            'border-radius:8px;padding:4px 10px 4px 4px">' +
            '<div style="width:28px;height:28px;border-radius:8px;background:#eef5f4;color:#3d6263;' +
              'display:flex;align-items:center;justify-content:center;font:600 12px Inter,system-ui,sans-serif">' + initials + '</div>' +
            '<span style="font:500 14px Inter,system-ui,sans-serif;color:#111827">' + (currentProfile.name || currentProfile.email) + '</span>' +
          '</div>' +
          '<button onclick="EGBCAuth.signOut()" style="' + L + '">Sign out</button>' +
        '</div>';
    },

    _choosePage: function (profile) {
      var pickable = profile.candidates.filter(function (c) { return !c.admin; });
      var locked   = profile.candidates.filter(function (c) { return c.admin; });

      var body = pickable.map(function (c) {
        return '<button onclick="EGBCAuth.chooseIdentity(\'' + c.id + '\')" ' +
          'style="display:block;width:100%;background:#fff;border:1px solid #dde7e6;border-radius:16px;' +
          'padding:16px 20px;margin-bottom:10px;font-family:inherit;font-size:15px;font-weight:700;' +
          'color:#14201f;cursor:pointer;text-align:left">' + c.name + '</button>';
      }).join('');

      if (locked.length) {
        body += locked.map(function (c) {
          return '<button onclick="EGBCAuth.chooseIdentity(\'' + c.id + '\')" ' +
            'style="display:block;width:100%;background:#f6efe1;border:1px solid #e8d9b8;border-radius:16px;' +
            'padding:16px 20px;margin-bottom:10px;font-family:inherit;font-size:15px;font-weight:700;' +
            'color:#8a5f1e;cursor:pointer;text-align:left">' + c.name +
            '<div style="font-size:11px;font-weight:600;margin-top:3px;opacity:.8">Core Team</div></button>';
        }).join('');
        body += '<div style="background:#fff;border:1px solid #e8d9b8;border-radius:16px;padding:14px 18px;margin-top:2px">' +
          '<div style="font-size:12px;font-weight:800;color:#8a5f1e;margin-bottom:4px">Core Team</div>' +
          '<div style="font-size:11.5px;color:#8a5f1e;line-height:1.55">' +
            (locked.length === 1 ? 'This one is' : 'These are') + ' on the Core Team. Tap to continue - ' +
            'if another administrator already exists, they will need to do the linking instead.' +
          '</div></div>';
      }

      document.body.innerHTML =
        '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;' +
        'font-family:Montserrat,system-ui,sans-serif;background:#eef4f3;color:#14201f">' +
          '<div style="background:#fff;border:1px solid #dde7e6;border-radius:24px;padding:44px;max-width:440px;' +
          'box-shadow:0 18px 48px rgba(20,32,31,.12)">' +
            '<h1 style="font-size:20px;font-weight:900;margin:0 0 12px;text-align:center">Which of you is this?</h1>' +
            '<p style="font-size:14px;line-height:1.6;color:#3a4d4c;margin:0 0 24px;text-align:center">' +
              'More than one person uses ' + profile.email + '. Pick yourself to carry on.</p>' +
            body +
            '<div style="text-align:center;margin-top:18px">' +
              '<button onclick="EGBCAuth.signOut()" style="background:none;border:none;font-size:10px;font-weight:900;' +
              'text-transform:uppercase;letter-spacing:.1em;color:#6b8281;cursor:pointer;font-family:inherit">Sign out</button>' +
            '</div>' +
          '</div>' +
        '</div>';
    },

    /* back (optional): { href, label, noSignOut } for a card whose way on is
       not the hub - the Youth Hub's, for a young person (refusedCard). */
    _blockPage: function (title, message, profile, back) {
      var BACK_STYLE = 'background:#3d6263;color:#fff;padding:12px 28px;border-radius:999px;font-size:10px;font-weight:900;text-transform:uppercase;letter-spacing:.1em;text-decoration:none';
      /* egbc-guard.js hides the body until the check passes, and puts a
         splash on top of it. Both are still in place when we get here, so
         writing the explanation into the body renders it invisible - which
         is a blank teal screen and no way to tell what went wrong. Clear
         them first. */
      var hide = document.getElementById('egbc-guard-style');
      if (hide && hide.parentNode) hide.parentNode.removeChild(hide);
      var splash = document.getElementById('egbc-guard-splash');
      if (splash && splash.parentNode) splash.parentNode.removeChild(splash);

      /* A door is not a page, and anything looking at this body has to be
         able to tell. The style check used to measure this screen as though
         it were the page behind it: it put 57 DESIGN.md faults on CoreTeamApp
         that belong to this card - and, far worse, it would have reported a
         clean 0 on a page it had never opened. One attribute settles it. */
      document.body.setAttribute('data-egbc-blocked', title || 'blocked');

      /* THE PAGE IS PUT AWAY, NOT DELETED (the reviewing window's audit,
         15 Oct 2026: Planner, Sunday Service Planner, Forms and others threw
         "Cannot set properties of null" underneath this card, because their
         own scripts carried on and found their elements gone). Its content
         goes into a hidden, inert box - still in the document for those
         scripts, never seen or reachable - and the card goes on top. The
         website's own bars stay, so there is still a way on. */
      var keep = { 'egbc-bar': 1, 'egbc-viewas': 1, 'egbc-viewas-top': 1, 'egbc-tabbar': 1 };
      var away = document.getElementById('egbc-blocked-page');
      if (!away) {
        away = document.createElement('div');
        away.id = 'egbc-blocked-page';
        away.hidden = true;
        away.setAttribute('inert', '');
        away.setAttribute('aria-hidden', 'true');
        Array.prototype.slice.call(document.body.childNodes).forEach(function (n) {
          if (n.nodeType === 1 && (keep[n.id] || n.tagName === 'SCRIPT' || n.tagName === 'STYLE')) return;
          away.appendChild(n);
        });
        document.body.appendChild(away);
      }
      var old = document.getElementById('egbc-blocked-card');
      if (old && old.parentNode) old.parentNode.removeChild(old);
      var card = document.createElement('div');
      card.id = 'egbc-blocked-card';
      document.body.appendChild(card);
      card.innerHTML =
        '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;' +
        'font-family:Montserrat,system-ui,sans-serif;background:#eef4f3;color:#14201f">' +
          '<div style="background:#fff;border:1px solid #dde7e6;border-radius:24px;padding:48px;max-width:460px;text-align:center;' +
          'box-shadow:0 18px 48px rgba(20,32,31,.12)">' +
            '<div style="font-size:40px;margin-bottom:16px;opacity:.3">&#128274;</div>' +
            '<h1 style="font-size:20px;font-weight:900;margin:0 0 12px">' + title + '</h1>' +
            '<p style="font-size:14px;line-height:1.6;color:#3a4d4c;margin:0 0 28px">' + message + '</p>' +
            (profile ? '<p style="font-size:11px;color:#93a8a6;margin:0 0 20px">Signed in as ' + profile.email + '</p>' : '') +
            '<div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">' +
              /* The usual way back written out as it always was, so the no-removals
                 guard (tests/check-no-removals.mjs) sees it; a card with its own
                 way on (back) gives its own words. */
              (back
                ? (back.html || '<a href="' + back.href + '" style="' + BACK_STYLE + '">' + back.label + '</a>')
                : '<a href="' + HUB_PAGE + '" style="background:#3d6263;color:#fff;padding:12px 28px;border-radius:999px;' +
                  'font-size:10px;font-weight:900;text-transform:uppercase;letter-spacing:.1em;text-decoration:none">Back to hub</a>') +
              (back && back.noSignOut ? '' :
              '<button onclick="EGBCAuth.signOut()" style="background:#fff;border:1px solid #dde7e6;padding:12px 24px;' +
              'border-radius:999px;font-size:10px;font-weight:900;text-transform:uppercase;letter-spacing:.1em;cursor:pointer;' +
              'font-family:inherit;color:#3d6263">Sign out</button>') +
            '</div>' +
          '</div>' +
        '</div>';

      /* The bar lives in the body this just replaced. Put it back - being
         refused is one of the things most worth previewing. */
      mountViewAsBar();
    }
  };

  global.EGBCAuth = EGBCAuth;

  /* A NEW CHURCH'S SETUP (the setup frame): a page opened from setup.html
     has setup=1 in its address and shows the setup bar (egbc-setup.js) once
     the page is ready. Nothing for any other page. */
  try {
    if (new URLSearchParams(location.search).get('setup') === '1') {
      document.addEventListener('egbc-ready', function () {
        sibling('egbc-setup.js', '202611011500').then(function () { if (global.EGBCSetup) global.EGBCSetup.bar(); });
      }, { once: true });
    }
  } catch (e) {}

})(window);
