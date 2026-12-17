/* Ventureland × PRESENT — shared new business board.
   Data: board.json in a private GitHub repo, read + committed via the GitHub Contents API.
   Concurrent edits: on save, if the file changed since you loaded it, changes are merged
   item-by-item (yours win only on items you touched). */
(() => {
  "use strict";
  const CFG = window.BOARD_CONFIG || {};
  const LS = { token: "vlp.token", name: "vlp.name", local: "vlp.localBoard", tab: "vlp.tab" };
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const stable = (o) => JSON.stringify(o, (k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).sort().reduce((a, x) => ((a[x] = v[x]), a), {}) : v));
  const same = (a, b) => stable(a) === stable(b);
  const isLocalHost = ["localhost", "127.0.0.1", ""].includes(location.hostname);

  const S = {
    mode: "loading", // github | local | locked
    data: null, base: null, sha: null,
    tab: localStorage.getItem(LS.tab), q: "", filters: {}, sort: null,
    editing: null, lastCommit: null,
  };

  /* ---------------- GitHub API ---------------- */
  const token = () => localStorage.getItem(LS.token) || "";
  const userName = () => localStorage.getItem(LS.name) || "";
  const apiUrl = () => `https://api.github.com/repos/${CFG.owner}/${CFG.repo}/contents/${CFG.path}`;
  const b64decode = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\n/g, "")), (c) => c.charCodeAt(0)));
  const b64encode = (s) => { const b = new TextEncoder().encode(s); let bin = ""; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(bin); };

  async function gh(url, opts = {}) {
    const res = await fetch(url, { ...opts, cache: "no-store", headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token()}`, ...(opts.headers || {}) } });
    if (!res.ok) { const e = new Error(`GitHub ${res.status}`); e.status = res.status; try { e.body = await res.json(); } catch {} throw e; }
    return res.json();
  }
  async function fetchRemote() {
    const j = await gh(`${apiUrl()}?ref=${encodeURIComponent(CFG.branch)}`);
    if (j.content) return { sha: j.sha, data: JSON.parse(b64decode(j.content)) };
    // files over 1 MB come back without inline content — fetch raw
    const raw = await fetch(`${apiUrl()}?ref=${encodeURIComponent(CFG.branch)}`, { cache: "no-store", headers: { Accept: "application/vnd.github.raw+json", Authorization: `Bearer ${token()}` } });
    return { sha: j.sha, data: await raw.json() };
  }
  async function fetchLastCommit() {
    try {
      const c = await gh(`https://api.github.com/repos/${CFG.owner}/${CFG.repo}/commits?path=${encodeURIComponent(CFG.path)}&sha=${encodeURIComponent(CFG.branch)}&per_page=1`);
      if (c[0]) S.lastCommit = { msg: c[0].commit.message, date: c[0].commit.author.date };
    } catch {}
  }

  /* ---------------- 3-way merge ---------------- */
  function mergeList(base = [], local = [], remote = [], deep) {
    const m = (arr) => new Map(arr.map((x) => [x.id, x]));
    const B = m(base), L = m(local), R = m(remote);
    const out = [];
    const ids = [...remote.map((x) => x.id), ...local.map((x) => x.id).filter((id) => !R.has(id))];
    for (const id of ids) {
      const b = B.get(id), l = L.get(id), r = R.get(id);
      let v;
      if (b && !l) v = r && !same(b, r) ? r : undefined;   // deleted locally (keep if someone else edited it since)
      else if (!b && l) v = l;                              // added locally (or both added — keep local)
      else if (!l) v = r;                                   // untouched locally
      else if (same(l, b)) v = r;                           // unchanged locally → take remote (incl. remote delete)
      else v = deep && r ? deep(b, l, r) : l;               // changed locally → local wins
      if (v) out.push(v);
    }
    return out;
  }
  function mergeSection(b, l, r) {
    const shell = (s) => { const { items, ...rest } = s; return rest; };
    const base = shell(b), mine = shell(l);
    const top = same(base, mine) ? shell(r) : mine;
    return { ...top, items: mergeList(b.items, l.items, r.items) };
  }
  function mergeBoard(base, local, remote) {
    const out = clone(remote);
    for (const k of ["title", "blurb", "people"]) if (!same(base[k], local[k])) out[k] = local[k];
    const bl = base.logos || {}, ll = local.logos || {}, rl = remote.logos || {}; out.logos = { ...rl };
    for (const k of new Set([...Object.keys(bl), ...Object.keys(ll)])) if (bl[k] !== ll[k]) { if (ll[k]) out.logos[k] = ll[k]; else delete out.logos[k]; }
    out.sections = mergeList(base.sections, local.sections, remote.sections, (b, l, r) => mergeSection(b, l, r));
    return out;
  }
  window.__mergeBoard = mergeBoard; // exposed for testing

  /* ---------------- load / save ---------------- */
  async function load() {
    if (isLocalHost && CFG.localDataUrl && !token()) {
      S.mode = "local";
      const saved = localStorage.getItem(LS.local);
      const d = saved ? JSON.parse(saved) : await (await fetch(CFG.localDataUrl, { cache: "no-store" })).json();
      S.data = d; S.base = clone(d);
      return render();
    }
    if (!token()) { S.mode = "locked"; return render(); }
    try {
      setSync("Loading…");
      const { sha, data } = await fetchRemote();
      S.mode = "github"; S.sha = sha; S.data = data; S.base = clone(data);
      await fetchLastCommit();
      render();
    } catch (e) {
      S.mode = "locked"; render();
      toast(e.status === 401 ? "Token rejected — check Settings" : e.status === 404 ? "Can't see the data repo — check access / token scope" : "Couldn't load board: " + e.message);
    }
  }

  function dirty() { return S.data && S.base && !same(S.data, S.base); }

  async function save() {
    if (!dirty()) return;
    if (S.mode === "local") {
      localStorage.setItem(LS.local, JSON.stringify(S.data));
      S.base = clone(S.data); render(); return toast("Saved locally (preview mode)");
    }
    if (!userName()) { openSettings("Add your name so saves are attributed."); return; }
    setSync("Saving…");
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const remote = await fetchRemote();
        let next = S.data, merged = false;
        if (remote.sha !== S.sha) { next = mergeBoard(S.base, S.data, remote.data); merged = true; }
        next.updatedAt = new Date().toISOString(); next.updatedBy = userName();
        const body = { message: `Board update by ${userName()}${summary()}`, content: b64encode(JSON.stringify(next, null, 2) + "\n"), sha: remote.sha, branch: CFG.branch };
        const res = await gh(apiUrl(), { method: "PUT", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
        S.sha = res.content.sha; S.data = next; S.base = clone(next);
        S.lastCommit = { msg: body.message, date: next.updatedAt };
        render(); toast(merged ? "Saved — merged with a teammate's changes" : "Saved");
        return;
      } catch (e) {
        if (e.status === 409 || e.status === 422) continue; // someone saved in between → refetch & merge again
        setSync("Save failed"); toast(e.status === 403 || e.status === 404 ? "No write access — check your token has Contents: read & write" : "Save failed: " + e.message);
        return;
      }
    }
    toast("Save kept colliding — try again");
    render();
  }

  function summary() {
    const n = []; const b = new Map((S.base.sections || []).map((s) => [s.id, s]));
    for (const s of S.data.sections) {
      const bs = b.get(s.id); if (!bs) { n.push(`+section ${s.title}`); continue; }
      const bi = new Map(bs.items.map((i) => [i.id, i])); const li = new Set(s.items.map((i) => i.id));
      const add = s.items.filter((i) => !bi.has(i.id)).length, del = bs.items.filter((i) => !li.has(i.id)).length,
        ed = s.items.filter((i) => bi.has(i.id) && !same(bi.get(i.id), i)).length;
      if (add + del + ed) n.push(`${s.title}: ${[add && `+${add}`, ed && `~${ed}`, del && `-${del}`].filter(Boolean).join(" ")}`);
    }
    return n.length ? ` — ${n.join("; ")}` : "";
  }

  /* ---------------- helpers ---------------- */
  const section = () => S.data.sections.find((s) => s.id === S.tab) || S.data.sections[0];
  const peopleOpts = () => S.data.people || [];
  const optsFor = (f) => (f.type === "person" ? ["", ...peopleOpts(), "Both"] : f.options || []);
  function chip(f, v) {
    if (!v) return "";
    const i = (f.options || []).indexOf(v);
    return `<span class="chip c${i < 0 ? 8 : i % 8}">${esc(v)}</span>`;
  }
  const fmtDate = (d) => { if (!d) return ""; const x = new Date(d + "T00:00:00"); return isNaN(x) ? esc(d) : x.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }); };
  const IMG_OK = /^(data:image\/|https?:\/\/)/i;
  function logoSrc(v) {
    if (!v) return "";
    v = String(v).trim();
    if (/^data:image\//i.test(v) || (/^https?:\/\//i.test(v) && /\.(png|jpe?g|svg|webp|gif|ico)(\?|$)/i.test(v))) return v;
    const host = v.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
    return host ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128` : "";
  }
  const initials = (n) => String(n || "").replace(/\(.*?\)/g, "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  function avatarHtml(photo, name, big) {
    const cls = `av${big ? " av-lg" : ""}`;
    if (photo && IMG_OK.test(photo)) return `<img class="${cls}" src="${esc(photo)}" alt="" loading="lazy">`;
    const tbd = /\bTBD\b/i.test(name || "") || !initials(name);
    return `<span class="${cls} ini${tbd ? " tbd" : ""}">${tbd ? "?" : esc(initials(name))}</span>`;
  }
  function logoHtml(brand) {
    const src = logoSrc((S.data.logos || {})[brand]);
    return src ? `<img class="logo" src="${esc(src)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'logo ini',textContent:${esc(JSON.stringify(initials(brand) || "?"))}}))">` : `<span class="logo ini">${esc(initials(brand) || "?")}</span>`;
  }
  function cell(f, item) {
    const v = item[f.key];
    if (f.avatar) return v ? `<span class="who">${avatarHtml(item[f.avatar], v)}<span>${esc(v)}</span></span>` : "";
    if (f.logo) return v ? `<span class="who">${logoHtml(v)}<span>${esc(v)}</span></span>` : "";
    switch (f.type) {
      case "photo": return v ? avatarHtml(v, "") : "";
      case "select": return chip(f, v);
      case "person": return v ? `<span class="chip c2">${esc(v)}</span>` : "";
      case "date": return fmtDate(v);
      case "url": return v ? `<a href="${esc(v)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(v.replace(/^https?:\/\/(www\.)?/, "").slice(0, 28))}</a>` : "";
      case "longtext": return `<div class="clip">${esc(v)}</div>`;
      default: return esc(v);
    }
  }
  function setSync(t) { const el = $("#syncStatus"); el.textContent = t; el.classList.toggle("dirty", dirty()); }
  let toastT; function toast(t) { const el = $("#toast"); el.textContent = t; el.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove("on"), 3200); }

  /* ---------------- render ---------------- */
  function render() {
    renderChrome();
    const main = $("#main");
    if (S.mode === "locked") { $("#tabs").innerHTML = ""; main.innerHTML = lockedView(); $("#lockedSetup").onclick = () => openSettings(); return; }
    if (!S.data) return;
    if (!S.tab || !S.data.sections.some((s) => s.id === S.tab)) S.tab = S.data.sections[0]?.id;
    renderTabs();
    const s = section();
    if (!s) { main.innerHTML = `<div class="empty">No sections yet.</div>`; return; }
    const filterable = s.fields.filter((f) => f.filter);
    main.innerHTML = `
      <div class="sec-head">
        <div><h2>${esc(s.title)}</h2>${s.blurb ? `<p>${esc(s.blurb)}</p>` : ""}</div>
        <div class="toolbar">
          <input type="search" id="q" placeholder="Search ${esc(s.title.toLowerCase())}…" value="${esc(S.q)}">
          ${filterable.map((f) => `<select data-filter="${f.key}"><option value="">${esc(f.label)}: all</option>${optsFor(f).filter(Boolean).map((o) => `<option ${S.filters[s.id + f.key] === o ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`).join("")}
          <button class="btn btn-ghost" id="secSettings" title="Rename, columns, layout">Section ⚙︎</button>
          <button class="btn btn-primary" id="addItem">+ Add</button>
        </div>
      </div>
      <div id="view"></div>`;
    $("#q").oninput = (e) => { S.q = e.target.value; renderView(); };
    main.querySelectorAll("[data-filter]").forEach((el) => (el.onchange = () => { S.filters[s.id + el.dataset.filter] = el.value; renderView(); }));
    $("#addItem").onclick = () => openItem(null);
    $("#secSettings").onclick = () => openSectionSettings(s);
    renderView();
  }

  function renderChrome() {
    if (S.data) {
      $("#boardTitle").textContent = S.data.title || "New Business Board";
      $("#boardBlurb").textContent = S.data.blurb || "";
    }
    const d = dirty();
    $("#saveBtn").hidden = !d;
    const where = S.mode === "local" ? "Preview mode · saves to this browser" : S.mode === "github" ? `${CFG.owner}/${CFG.repo}` : "";
    setSync(d ? "Unsaved changes" : S.mode === "github" ? "Synced" : S.mode === "local" ? "Preview" : "");
    const lc = S.lastCommit || (S.data?.updatedAt ? { msg: `Last saved by ${S.data.updatedBy || "?"}`, date: S.data.updatedAt } : null);
    $("#footMeta").textContent = [where, lc ? `${lc.msg.split(" — ")[0]} · ${new Date(lc.date).toLocaleString()}` : ""].filter(Boolean).join("  ·  ");
  }

  function renderTabs() {
    $("#tabs").innerHTML = S.data.sections.map((s) => `<button class="tab ${s.id === S.tab ? "active" : ""}" data-tab="${s.id}">${esc(s.title)}<span class="n">${s.items.length}</span></button>`).join("") +
      `<button class="tab add" id="addSection">+ Section</button>`;
    $("#tabs").querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; S.q = ""; S.sort = null; localStorage.setItem(LS.tab, S.tab); render(); }));
    $("#addSection").onclick = addSection;
  }

  function visibleItems(s) {
    const q = S.q.trim().toLowerCase();
    let items = s.items.filter((it) => {
      for (const f of s.fields) { const fv = S.filters[s.id + f.key]; if (f.filter && fv && it[f.key] !== fv) return false; }
      return !q || s.fields.some((f) => String(it[f.key] ?? "").toLowerCase().includes(q));
    });
    const sortKey = S.sort?.key || s.sortBy;
    if (sortKey) {
      const f = s.fields.find((x) => x.key === sortKey); const dir = S.sort?.dir || 1;
      const rank = (v) => (f && f.options && f.options.includes(v) ? f.options.indexOf(v) : v);
      items = [...items].sort((a, b) => {
        const x = rank(a[sortKey]), y = rank(b[sortKey]);
        if (x === y) return 0; if (x === undefined || x === "") return 1; if (y === undefined || y === "") return -1;
        return (x > y ? 1 : -1) * dir;
      });
    }
    return items;
  }

  function groups(s, items) {
    if (!s.groupBy) return [["", items]];
    const g = new Map();
    for (const it of items) {
      let k = it[s.groupBy] || "—";
      if (s.groupBy && s.fields.find((f) => f.key === s.groupBy)?.type === "date" && it[s.groupBy]) {
        const d = new Date(it[s.groupBy] + "T00:00:00"); k = isNaN(d) ? "Undated" : d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
      }
      if (!g.has(k)) g.set(k, []); g.get(k).push(it);
    }
    const f = s.fields.find((x) => x.key === s.groupBy);
    let entries = [...g.entries()];
    if (f?.options) entries.sort((a, b) => (f.options.indexOf(a[0]) + 1 || 99) - (f.options.indexOf(b[0]) + 1 || 99));
    return entries;
  }

  function renderView() {
    const s = section(); const items = visibleItems(s); const el = $("#view");
    if (!items.length) { el.innerHTML = `<div class="empty">${s.items.length ? "Nothing matches." : "Nothing here yet — hit “+ Add”."}</div>`; return; }
    const cols = s.fields.filter((f) => !f.hideInTable);
    const html = groups(s, items).map(([g, list]) => {
      const gf = s.fields.find((x) => x.key === s.groupBy);
      const head = g ? `<div class="group">${gf?.logo && g !== "—" ? logoHtml(g) : ""}<h3>${esc(g)}</h3><span class="n">${list.length}</span></div>` : "";
      if (s.view === "cards") {
        return head + `<div class="cards">${list.map((it) => {
          const pf = s.fields.find((f) => f.primary) || s.fields[0];
          return `<div class="card" data-id="${it.id}"><h4>${esc(it[pf.key] || "Untitled")}</h4><dl class="kv">${s.fields.filter((f) => f !== pf && it[f.key]).map((f) => `<dt>${esc(f.label)}</dt><dd>${f.type === "longtext" ? esc(it[f.key]) : cell(f, it)}</dd>`).join("")}</dl></div>`;
        }).join("")}</div>`;
      }
      return head + `<div class="tbl-wrap"><table><thead><tr>${cols.map((f) => `<th data-sort="${f.key}" class="${S.sort?.key === f.key ? "sorted" : ""}">${esc(f.label)}${S.sort?.key === f.key ? (S.sort.dir > 0 ? " ↑" : " ↓") : ""}</th>`).join("")}</tr></thead><tbody>${
        list.map((it) => `<tr data-id="${it.id}">${cols.map((f) => `<td class="${f.primary ? "primary" : ""} ${f.type === "date" ? "date" : ""}">${cell(f, it)}${f.type === "date" && f.key === s.dateKey && it.dateConfidence === "Approx." ? '<span class="approx">≈</span>' : ""}</td>`).join("")}</tr>`).join("")
      }</tbody></table></div>`;
    }).join("");
    el.innerHTML = html;
    el.querySelectorAll("[data-id]").forEach((r) => (r.onclick = () => openItem(r.dataset.id)));
    el.querySelectorAll("th[data-sort]").forEach((th) => (th.onclick = () => {
      const k = th.dataset.sort; S.sort = S.sort?.key === k ? { key: k, dir: -S.sort.dir } : { key: k, dir: 1 }; renderView();
    }));
  }

  function lockedView() {
    return `<div class="locked"><p class="eyebrow">Private board</p><h2>Connect to open the board</h2>
      <p>This board's data lives in a private GitHub repo (<code>${esc(CFG.owner)}/${esc(CFG.repo)}</code>). To view and edit, you need collaborator access to that repo and a GitHub token saved in this browser.</p>
      <button class="btn btn-primary" id="lockedSetup">Open settings</button></div>`;
  }

  /* ---------------- item drawer ---------------- */
  function input(f, v) {
    const id = `f_${f.key}`;
    let ctl;
    if (f.type === "photo") return `<div class="f photo-f" data-photo="${f.key}"><span>${esc(f.label)}</span>
      <div class="photo-row"><span class="photo-prev"></span><input type="hidden" name="${f.key}" value="${esc(v)}">
      <div class="photo-actions"><button type="button" class="btn btn-ghost" data-upload>Upload</button><button type="button" class="btn btn-ghost" data-rmphoto>Remove</button>
      <input type="file" accept="image/*" hidden><small>or copy an image (e.g. LinkedIn photo → Copy Image) and press ⌘V here</small></div></div></div>`;
    if (f.type === "longtext") ctl = `<textarea id="${id}" name="${f.key}">${esc(v)}</textarea>`;
    else if (f.type === "select" || f.type === "person") {
      const o = optsFor(f); const list = o.includes(v) || !v ? o : [...o, v];
      ctl = `<select id="${id}" name="${f.key}">${(list[0] === "" ? list : ["", ...list]).map((x) => `<option value="${esc(x)}" ${x === (v ?? "") ? "selected" : ""}>${esc(x || "—")}</option>`).join("")}</select>`;
    } else ctl = `<input id="${id}" name="${f.key}" type="${f.type === "date" ? "date" : f.type === "url" ? "url" : f.type === "number" ? "number" : "text"}" value="${esc(v)}">`;
    return `<label class="f" for="${id}"><span>${esc(f.label)}</span>${ctl}</label>`;
  }
  function openItem(id) {
    const s = section(); const it = id ? s.items.find((x) => x.id === id) : {};
    S.editing = { sectionId: s.id, id };
    $("#drawerSection").textContent = `${s.title} · ${id ? "Edit" : "New"}`;
    const fs = [...s.fields]; if (s.dateKey && !fs.some((f) => f.key === "dateConfidence")) fs.splice(fs.findIndex((f) => f.key === s.dateKey) + 1, 0, { key: "dateConfidence", label: "Date confidence", type: "select", options: ["Confirmed", "Approx.", "TBC"] });
    // pair short fields two-up
    let html = "", buf = [];
    const flush = () => { if (buf.length) html += buf.length === 2 ? `<div class="row2">${buf.join("")}</div>` : buf[0]; buf = []; };
    for (const f of fs) {
      const h = input(f, it[f.key]);
      if (f.type === "longtext" || f.primary) { flush(); html += h; } else { buf.push(h); if (buf.length === 2) flush(); }
    }
    flush();
    const lf = s.fields.find((f) => f.logo);
    if (lf) html += `<label class="f"><span>Brand website (sets the logo for every ${esc(lf.label.toLowerCase())} row)</span><input name="__logo" placeholder="e.g. lego.com — or an image URL" value="${esc((S.data.logos || {})[it[lf.key]] || "")}"></label>`;
    $("#drawerForm").innerHTML = html;
    wirePhotos(s, it);
    $("#deleteItemBtn").hidden = !id;
    $("#drawerMeta").textContent = it.updatedBy ? `Last edited by ${it.updatedBy} · ${new Date(it.updatedAt).toLocaleString()}` : "";
    $("#drawer").classList.add("open"); $("#scrim").classList.add("on");
    setTimeout(() => $("#drawerForm").querySelector("input,textarea,select")?.focus(), 150);
  }
  function shrink(file) {
    return new Promise((res, rej) => {
      const img = new Image(); const url = URL.createObjectURL(file);
      img.onload = () => { const N = 160, c = document.createElement("canvas"); c.width = c.height = N; const k = Math.min(img.width, img.height);
        c.getContext("2d").drawImage(img, (img.width - k) / 2, (img.height - k) / 2, k, k, 0, 0, N, N); URL.revokeObjectURL(url); res(c.toDataURL("image/jpeg", 0.82)); };
      img.onerror = rej; img.src = url;
    });
  }
  function wirePhotos(s, it) {
    const pf = s.fields.find((f) => f.primary) || s.fields[0];
    $("#drawerForm").querySelectorAll("[data-photo]").forEach((box) => {
      const hidden = box.querySelector("input[type=hidden]"), file = box.querySelector("input[type=file]");
      const paint = () => { box.querySelector(".photo-prev").innerHTML = avatarHtml(hidden.value, $("#drawerForm").elements[pf.key]?.value || it[pf.key], true); };
      const set = async (f) => { if (!f || !/^image\//.test(f.type)) return toast("That isn't an image"); try { hidden.value = await shrink(f); paint(); } catch { toast("Couldn't read that image"); } };
      box.querySelector("[data-upload]").onclick = () => file.click();
      box.querySelector("[data-rmphoto]").onclick = () => { hidden.value = ""; paint(); };
      file.onchange = () => set(file.files[0]);
      box.ondragover = (e) => e.preventDefault(); box.ondrop = (e) => { e.preventDefault(); set(e.dataTransfer.files[0]); };
      S.pastePhoto = set; paint();
    });
  }
  document.addEventListener("paste", (e) => {
    if (!S.editing || !S.pastePhoto) return;
    const f = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"))?.getAsFile();
    if (f) { e.preventDefault(); S.pastePhoto(f); }
  });
  function closeDrawer() { $("#drawer").classList.remove("open"); $("#scrim").classList.remove("on"); S.editing = null; S.pastePhoto = null; }
  function applyItem() {
    const { sectionId, id } = S.editing; const s = S.data.sections.find((x) => x.id === sectionId);
    const vals = {}; new FormData($("#drawerForm")).forEach((v, k) => { v = String(v).trim(); if (v) vals[k] = v; });
    const pf = s.fields.find((f) => f.primary) || s.fields[0];
    if (!vals[pf.key]) { toast(`${pf.label} is required`); return; }
    const logoVal = vals.__logo; delete vals.__logo;
    const lf = s.fields.find((f) => f.logo);
    if (lf && vals[lf.key]) { S.data.logos = S.data.logos || {}; if (logoVal) S.data.logos[vals[lf.key]] = logoVal; else delete S.data.logos[vals[lf.key]]; }
    if (id) {
      const i = s.items.findIndex((x) => x.id === id); const prev = s.items[i];
      const formKeys = new Set([...$("#drawerForm").elements].map((el) => el.name).filter(Boolean));
      const { updatedAt, updatedBy, ...prevCore } = prev;
      const hidden = Object.fromEntries(Object.entries(prevCore).filter(([k]) => k !== "id" && !formKeys.has(k)));
      const next = { id, ...hidden, ...vals };
      if (!same(prevCore, next)) s.items[i] = { ...next, updatedBy: userName() || "?", updatedAt: new Date().toISOString() };
    } else s.items.push({ id: uid(), ...vals, updatedBy: userName() || "?", updatedAt: new Date().toISOString() });
    closeDrawer(); render();
  }
  function deleteItem() {
    const { sectionId, id } = S.editing; const s = S.data.sections.find((x) => x.id === sectionId);
    const it = s.items.find((x) => x.id === id);
    if (!confirm(`Delete “${it[(s.fields.find((f) => f.primary) || s.fields[0]).key]}”? (Recoverable from GitHub history after saving.)`)) return;
    s.items = s.items.filter((x) => x.id !== id); closeDrawer(); render();
  }

  /* ---------------- modals ---------------- */
  function modal(html, wire) { $("#modalCard").innerHTML = html; $("#modal").classList.add("open"); $("#scrim").classList.add("on"); wire?.($("#modalCard")); }
  function closeModal() { $("#modal").classList.remove("open"); if (!S.editing) $("#scrim").classList.remove("on"); }

  function openSettings(note) {
    modal(`<h3>Settings</h3>${note ? `<p class="help"><b>${esc(note)}</b></p>` : ""}
      <label class="f"><span>Your name (shown on saves)</span><input id="setName" value="${esc(userName())}" placeholder="e.g. Erica Winograd"></label>
      <label class="f"><span>GitHub token</span><input id="setToken" type="password" value="${esc(token())}" placeholder="github_pat_… or ghp_…"></label>
      <p class="help">Stored only in this browser. Needs access to <b>${esc(CFG.owner)}/${esc(CFG.repo)}</b> with <b>Contents: read &amp; write</b>.
      Repo owner: <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">fine-grained token</a> limited to that repo.
      Collaborators: <a href="https://github.com/settings/tokens/new?scopes=repo&description=Ventureland%20x%20PRESENT%20board" target="_blank" rel="noopener">classic token</a> with <code>repo</code> scope (fine-grained tokens can't reach other people's personal repos).</p>
      <details><summary class="help" style="cursor:pointer"><b>Invite someone without a GitHub account</b></summary>
        <p class="help">Make a fine-grained token limited to <b>${esc(CFG.repo)}</b> (Contents: read &amp; write), named for them so you can revoke it anytime. Then generate their link and send it privately. Anyone with the link can edit the board.</p>
        <div class="row2"><label class="f"><span>Their name</span><input id="invName" placeholder="Erica Winograd"></label>
        <label class="f"><span>Token for them</span><input id="invTok" type="password" placeholder="github_pat_…"></label></div>
        <div class="actions"><button class="btn btn-ghost" id="invMake">Copy invite link</button></div></details>
      <div class="actions">${token() ? `<button class="btn btn-danger" id="setClear">Sign out</button><span class="spacer"></span>` : ""}<button class="btn btn-ghost" data-mclose>Cancel</button><button class="btn btn-primary" id="setSave">Save &amp; connect</button></div>`,
    (c) => {
      c.querySelector("#setSave").onclick = () => {
        localStorage.setItem(LS.name, c.querySelector("#setName").value.trim());
        const t = c.querySelector("#setToken").value.trim(); const changed = t !== token();
        t ? localStorage.setItem(LS.token, t) : localStorage.removeItem(LS.token);
        closeModal(); if (changed && !dirty()) load(); else render();
      };
      c.querySelector("#invMake").onclick = async () => {
        const n = c.querySelector("#invName").value.trim(), t = c.querySelector("#invTok").value.trim();
        if (!n || !t) return toast("Add their name and token");
        const link = `${location.origin}${location.pathname}#invite=${encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify({ n, t })))))}`;
        try { await navigator.clipboard.writeText(link); toast("Invite link copied — send it privately"); } catch { prompt("Copy this invite link:", link); }
      };
      c.querySelector("#setClear")?.addEventListener("click", () => { localStorage.removeItem(LS.token); closeModal(); S.data = null; load(); });
    });
  }

  const FIELD_TYPES = ["text", "longtext", "select", "person", "date", "url", "number", "photo"];
  function openSectionSettings(s) {
    const draw = () => modal(`<h3>Section settings</h3>
      <label class="f"><span>Title</span><input id="ssTitle" value="${esc(s.title)}"></label>
      <label class="f"><span>Description</span><textarea id="ssBlurb">${esc(s.blurb)}</textarea></label>
      <div class="row2">
        <label class="f"><span>Layout</span><select id="ssView">${["table", "cards"].map((v) => `<option ${s.view === v || (!s.view && v === "table") ? "selected" : ""}>${v}</option>`).join("")}</select></label>
        <label class="f"><span>Group by</span><select id="ssGroup"><option value="">— none —</option>${s.fields.filter((f) => ["select", "person", "text", "date"].includes(f.type)).map((f) => `<option value="${f.key}" ${s.groupBy === f.key ? "selected" : ""}>${esc(f.label)}</option>`).join("")}</select></label>
      </div>
      <p class="eyebrow" style="margin-top:6px">Columns</p>
      <div class="fieldlist">${s.fields.map((f, i) => `<div><b>${esc(f.label)}</b><code>${f.type}${f.options ? ": " + esc(f.options.join(", ")) : ""}</code><span class="spacer"></span>
        <button class="icon-btn" data-up="${i}" title="Move up">↑</button>${f.primary ? "" : `<button class="icon-btn" data-rm="${i}" title="Remove column">✕</button>`}</div>`).join("")}</div>
      <div class="row2">
        <label class="f"><span>New column name</span><input id="nfLabel" placeholder="e.g. Budget"></label>
        <label class="f"><span>Type</span><select id="nfType">${FIELD_TYPES.map((t) => `<option>${t}</option>`).join("")}</select></label>
      </div>
      <label class="f"><span>Options (for select — comma separated)</span><input id="nfOpts" placeholder="Low, Medium, High"></label>
      <div class="actions"><button class="btn btn-danger" id="ssDelete">Delete section</button><span class="spacer"></span><button class="btn btn-ghost" id="nfAdd">+ Add column</button><button class="btn btn-primary" id="ssDone">Done</button></div>`,
    (c) => {
      const keep = () => { s.title = c.querySelector("#ssTitle").value.trim() || s.title; s.blurb = c.querySelector("#ssBlurb").value.trim(); s.view = c.querySelector("#ssView").value; s.groupBy = c.querySelector("#ssGroup").value || undefined; };
      c.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => { keep(); const f = s.fields[+b.dataset.rm]; if (confirm(`Remove column “${f.label}”? Existing values stay in the data but are hidden.`)) { s.fields.splice(+b.dataset.rm, 1); if (s.groupBy === f.key) delete s.groupBy; } draw(); }));
      c.querySelectorAll("[data-up]").forEach((b) => (b.onclick = () => { keep(); const i = +b.dataset.up; if (i > 0) [s.fields[i - 1], s.fields[i]] = [s.fields[i], s.fields[i - 1]]; draw(); }));
      c.querySelector("#nfAdd").onclick = () => {
        keep(); const label = c.querySelector("#nfLabel").value.trim(); if (!label) return toast("Name the column");
        const type = c.querySelector("#nfType").value; let key = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "field";
        while (s.fields.some((f) => f.key === key)) key += "_";
        const f = { key, label, type }; if (type === "select") { f.options = c.querySelector("#nfOpts").value.split(",").map((x) => x.trim()).filter(Boolean); f.filter = true; }
        if (type === "person") f.filter = true;
        s.fields.push(f); draw();
      };
      c.querySelector("#ssDelete").onclick = () => {
        if (!confirm(`Delete the whole “${s.title}” section and its ${s.items.length} entries? (Recoverable from GitHub history after saving.)`)) return;
        S.data.sections = S.data.sections.filter((x) => x.id !== s.id); closeModal(); render();
      };
      c.querySelector("#ssDone").onclick = () => { keep(); closeModal(); render(); };
    });
    draw();
  }

  function addSection() {
    modal(`<h3>New section</h3>
      <label class="f"><span>Title</span><input id="nsTitle" placeholder="e.g. Partners & Agencies"></label>
      <label class="f"><span>Description</span><textarea id="nsBlurb"></textarea></label>
      <p class="help">Starts with Name · Status · Owner · Date · Notes. Add or remove columns in Section ⚙︎.</p>
      <div class="actions"><button class="btn btn-ghost" data-mclose>Cancel</button><button class="btn btn-primary" id="nsCreate">Create</button></div>`,
    (c) => {
      c.querySelector("#nsCreate").onclick = () => {
        const title = c.querySelector("#nsTitle").value.trim(); if (!title) return toast("Give it a title");
        const sec = { id: "s_" + uid(), title, blurb: c.querySelector("#nsBlurb").value.trim(), view: "table", fields: [
          { key: "name", label: "Name", type: "text", primary: true },
          { key: "status", label: "Status", type: "select", options: ["Idea", "In progress", "Done", "Parked"], filter: true },
          { key: "owner", label: "Owner", type: "person", filter: true },
          { key: "date", label: "Date", type: "date" },
          { key: "notes", label: "Notes", type: "longtext" } ], items: [] };
        S.data.sections.push(sec); S.tab = sec.id; closeModal(); render();
      };
    });
  }

  /* ---------------- wiring ---------------- */
  $("#saveBtn").onclick = save;
  $("#settingsBtn").onclick = () => openSettings();
  $("#applyItemBtn").onclick = applyItem;
  $("#deleteItemBtn").onclick = deleteItem;
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) closeDrawer();
    if (e.target.closest("[data-mclose]")) closeModal();
    if (e.target === $("#scrim")) { closeModal(); closeDrawer(); }
    if (e.target === $("#modal")) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); if (S.editing) applyItem(); save(); }
    if (e.key === "Escape") { closeModal(); closeDrawer(); }
    if (e.key === "Enter" && S.editing && e.target.tagName === "INPUT") { e.preventDefault(); applyItem(); }
  });
  window.addEventListener("beforeunload", (e) => { if (dirty()) { e.preventDefault(); e.returnValue = ""; } });
  // Pick up teammates' changes when you come back to the tab (only if you have nothing unsaved).
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible" || S.mode !== "github" || dirty() || S.editing) return;
    try { const r = await fetchRemote(); if (r.sha !== S.sha) { S.sha = r.sha; S.data = r.data; S.base = clone(r.data); await fetchLastCommit(); render(); toast("Updated with latest changes"); } } catch {}
  });

  // Invite links: #invite=<base64 {n,t}> sets name + token in this browser, then is stripped from the URL.
  (() => {
    const m = location.hash.match(/invite=([^&]+)/); if (!m) return;
    try {
      const { n, t } = JSON.parse(decodeURIComponent(escape(atob(decodeURIComponent(m[1])))));
      if (t) localStorage.setItem(LS.token, t); if (n) localStorage.setItem(LS.name, n);
      setTimeout(() => toast(`Welcome${n ? ", " + n.split(" ")[0] : ""} — you're connected`), 600);
    } catch { setTimeout(() => toast("That invite link looks broken"), 600); }
    history.replaceState(null, "", location.pathname + location.search);
  })();

  load();
})();
