/* Supabase adapter: gives the page the same small "db" interface it used inside claude.ai
 *   db.collection(path).orderBy(f,dir).limit(n).onSnapshot(next,err)
 *   db.doc(path).onSnapshot / set / update / delete
 * Paths are mapped onto Postgres tables:
 *   songs/<id>                  -> songs(id, data)
 *   players/<userId>            -> players(id, data)
 *   data/users/<userId>/<song>  -> scores(user_id, song_id, data)
 *   board/<song>                -> scores of every user for one song (read only, for the per-song ranking)
 * Access control is NOT done here. It is done by the row level security policies in supabase/schema.sql.
 */
(function () {
  "use strict";
  var cfg = window.CBK_CONFIG || {};
  var configured = !!(cfg.url && cfg.anonKey) && !/YOUR[_-]/i.test(String(cfg.url) + String(cfg.anonKey));
  var sb = null;
  var watchers = {}; // table -> Set of refresh functions

  function mapErr(e) {
    var c = e && e.code;
    if (c === "42501" || c === "23514" || (e && e.status === 403)) return { code: "invalid_argument", message: (e && e.message) || "" };
    if (c === "53100" || c === "54000") return { code: "quota_exceeded", message: (e && e.message) || "" };
    return { code: "unavailable", message: (e && e.message) || "" };
  }

  function route(path) {
    var p = String(path).split("/");
    if (p[0] === "songs" && p.length <= 2) return { t: "songs", idcol: "id", fixed: {}, id: p[1], conflict: "id" };
    if (p[0] === "players" && p.length <= 2) return { t: "players", idcol: "id", fixed: {}, id: p[1], conflict: "id" };
    if (p[0] === "data" && p[1] === "users" && p.length >= 3 && p.length <= 4)
      return { t: "scores", idcol: "song_id", fixed: { user_id: p[2] }, id: p[3], conflict: "user_id,song_id" };
    if (p[0] === "board" && p.length >= 2 && p.length <= 3)
      return { t: "scores", idcol: "user_id", fixed: { song_id: p[1] }, id: p[2], conflict: "user_id,song_id" };
    throw new Error("unsupported path: " + path);
  }

  function snapOf(row, idcol) {
    var d = row ? row.data : undefined;
    return { id: row ? String(row[idcol]) : "", exists: !!row, data: function () { return d; }, metadata: { fromCache: false, hasPendingWrites: false } };
  }
  function querySnap(rows, idcol) {
    var docs = rows.map(function (r) { return snapOf(r, idcol); });
    return { docs: docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false, hasPendingWrites: false }, docChanges: function () { return []; } };
  }

  async function fetchAll(r) {
    var out = [], from = 0, step = 1000;
    for (;;) {
      var q = sb.from(r.t).select("*");
      Object.keys(r.fixed).forEach(function (k) { q = q.eq(k, r.fixed[k]); });
      q = q.order(r.idcol, { ascending: true }).range(from, from + step - 1);
      var res = await q;
      if (res.error) throw res.error;
      out = out.concat(res.data || []);
      if (!res.data || res.data.length < step) break;
      from += step;
    }
    return out;
  }
  async function fetchOne(r) {
    var q = sb.from(r.t).select("*").eq(r.idcol, r.id);
    Object.keys(r.fixed).forEach(function (k) { q = q.eq(k, r.fixed[k]); });
    var res = await q.maybeSingle();
    if (res.error) throw res.error;
    return res.data;
  }
  function kick(t) { (watchers[t] || []).forEach(function (f) { f(); }); }

  function watch(table, fetcher, next, err) {
    var dead = false, busy = false, again = false;
    async function run() {
      if (dead) return;
      if (busy) { again = true; return; }
      busy = true;
      try { var snap = await fetcher(); if (!dead) next(snap); }
      catch (e) { if (!dead && err) err(mapErr(e)); }
      busy = false;
      if (again) { again = false; run(); }
    }
    if (!watchers[table]) watchers[table] = new Set();
    watchers[table].add(run);
    var ch = null;
    try {
      ch = sb.channel("w-" + table + "-" + Math.random().toString(36).slice(2))
        .on("postgres_changes", { event: "*", schema: "public", table: table }, function () { run(); })
        .subscribe();
    } catch (e) { ch = null; }
    var poll = setInterval(run, 30000);
    run();
    return function () {
      dead = true; clearInterval(poll); watchers[table].delete(run);
      if (ch) { try { sb.removeChannel(ch); } catch (e) {} }
    };
  }

  function docRef(path) {
    var r = route(path);
    return {
      id: r.id,
      path: path,
      get: async function () { return snapOf(await fetchOne(r), r.idcol); },
      set: async function (data) {
        var row = Object.assign({}, r.fixed); row[r.idcol] = r.id; row.data = data;
        var res = await sb.from(r.t).upsert(row, { onConflict: r.conflict });
        if (res.error) throw mapErr(res.error);
        kick(r.t);
      },
      update: async function (data) {
        var cur;
        try { cur = await fetchOne(r); } catch (e) { throw mapErr(e); }
        if (!cur) throw { code: "invalid_argument", message: "document does not exist" };
        var row = Object.assign({}, r.fixed); row[r.idcol] = r.id; row.data = Object.assign({}, cur.data, data);
        var res = await sb.from(r.t).upsert(row, { onConflict: r.conflict });
        if (res.error) throw mapErr(res.error);
        kick(r.t);
      },
      delete: async function () {
        var q = sb.from(r.t).delete().eq(r.idcol, r.id);
        Object.keys(r.fixed).forEach(function (k) { q = q.eq(k, r.fixed[k]); });
        var res = await q;
        if (res.error) throw mapErr(res.error);
        kick(r.t);
      },
      onSnapshot: function (next, err) {
        return watch(r.t, async function () { return snapOf(await fetchOne(r), r.idcol); }, next, err);
      }
    };
  }

  function collectionRef(path, order, lim) {
    var r = route(path);
    var self = {
      path: path,
      orderBy: function (f, dir) { return collectionRef(path, { f: f, dir: dir || "asc" }, lim); },
      limit: function (n) { return collectionRef(path, order, n); },
      doc: function (id) { return docRef(path + "/" + id); },
      get: async function () { return build(); },
      onSnapshot: function (next, err) { return watch(r.t, build, next, err); }
    };
    async function build() {
      var rows = await fetchAll(r);
      if (order) {
        var f = order.f, sign = order.dir === "desc" ? -1 : 1;
        rows.sort(function (a, b) {
          var x = a.data && a.data[f], y = b.data && b.data[f];
          if (x == null && y == null) return 0;
          if (x == null) return 1;
          if (y == null) return -1;
          return x < y ? -sign : x > y ? sign : 0;
        });
      }
      if (lim) rows = rows.slice(0, lim);
      return querySnap(rows, r.idcol);
    }
    return self;
  }

  var dl = {
    save: async function (req) {
      var blob = new Blob([req.data], { type: "text/csv;charset=utf-8" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = req.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500);
      return { status: "saved" };
    }
  };

  function authMessage(e) {
    var m = String((e && e.message) || "");
    if (/Invalid login credentials/i.test(m)) return "メールアドレスまたはパスワードが違います。";
    if (/Email not confirmed/i.test(m)) return "メールの確認が済んでいません。届いたメールのリンクを開いてください。";
    if (/already registered|already been registered/i.test(m)) return "このメールアドレスは登録済みです。ログインしてください。";
    if (/Password should be at least/i.test(m)) return "パスワードが短すぎます。";
    if (/rate limit|too many/i.test(m)) return "しばらく待ってからもう一度お試しください。";
    return "うまくいきませんでした。もう一度お試しください。";
  }

  window.CBK = {
    configured: configured,
    connect: async function () {
      if (!configured || !window.supabase) return { cfgMissing: true, db: null, dl: dl, uid: null, isAdmin: false };
      if (!sb) sb = window.supabase.createClient(cfg.url, cfg.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
      var s = await sb.auth.getSession();
      var session = s && s.data && s.data.session;
      if (!session) return { db: null, dl: dl, uid: null, isAdmin: false };
      var uid = session.user.id, isAdmin = false;
      try {
        var a = await sb.from("admins").select("user_id").eq("user_id", uid).maybeSingle();
        isAdmin = !!(a && a.data);
      } catch (e) {}
      return {
        db: { collection: function (p) { return collectionRef(p); }, doc: function (p) { return docRef(p); } },
        dl: dl, uid: uid, isAdmin: isAdmin, email: session.user.email
      };
    },
    signIn: async function (email, password) {
      var r = await sb.auth.signInWithPassword({ email: email, password: password });
      return r.error ? { error: authMessage(r.error) } : {};
    },
    signUp: async function (email, password) {
      var r = await sb.auth.signUp({ email: email, password: password });
      if (r.error) return { error: authMessage(r.error) };
      if (!r.data.session) return { pending: true };
      return {};
    },
    signOut: async function () { try { await sb.auth.signOut(); } catch (e) {} }
  };

  /* Client creation for sign in/out before connect() has run is not needed: connect() always runs first. */
  if (configured && window.supabase && !sb) {
    sb = window.supabase.createClient(cfg.url, cfg.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
  }
})();
