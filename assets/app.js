/* SuperbillOrbit — 100% browser-local Superbill + Good Faith Estimate generator.
   No upload. Google Analytics 4 runs only after consent. Client details are held in memory only. */
(function () {
  "use strict";

  var D = window.SB_DATA;
  var LS_PROVIDER = "superbillorbit_provider_v1";
  var LS_PRESETS = "superbillorbit_presets_v1";
  /* GA4 event helper — Consent Mode v2 default is set in <head>; gtag drops
   * storage (cookieless) until the visitor accepts in the consent banner. */
  function track(name, params) {
    try {
      if (typeof window.rltTrack === 'function') window.rltTrack(name, params || {});
      else if (typeof window.gtag === 'function') window.gtag('event', name, params || {});
    } catch (e) { /* analytics must never break the tool */ }
  }

  var MAX_FREE_PRESETS = 3;
  var MAX_PRO_PRESETS = 200;
  var PRO_PROFILES_KEY = "superbillorbit_pro_profiles_v1";
  var PRO_BRAND_KEY = "superbillorbit_pro_brand_v1";
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var TELE_CODES = ["90791", "90832", "90834", "90837", "90846", "90847", "90853", "90839", "90840", "90833", "90836", "90838"];

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function num(v) {
    if (v === "" || v == null) return 0;
    var n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }
  function fmtMoney(n) {
    var v = Number.isFinite(n) ? n : 0;
    var neg = v < 0;
    var parts = Math.abs(v).toFixed(2).split(".");
    var whole = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (neg ? "-$" : "$") + whole + "." + parts[1];
  }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function todayISO(offsetDays) {
    var d = new Date();
    d.setDate(d.getDate() + (offsetDays || 0));
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }
  function parseISO(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
    if (!m) return null;
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
    return d;
  }
  function validISODate(s) { return !!parseISO(s); }
  function isoFromDate(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
  function addDaysISO(iso, days) {
    var d = parseISO(iso);
    if (!d) return "";
    d.setDate(d.getDate() + days);
    return isoFromDate(d);
  }
  function addMonthsISO(iso, months) {
    var d = parseISO(iso);
    if (!d) return "";
    var day = d.getDate();
    d.setMonth(d.getMonth() + Number(months || 12));
    if (d.getDate() !== day) d.setDate(0);
    return isoFromDate(d);
  }
  function fmtDate(iso) {
    var d = parseISO(iso);
    if (!d) return "—";
    return MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear();
  }
  function normCode(s) { return String(s || "").trim().toUpperCase(); }
  function cptInfo(code) {
    var c = String(code || "").trim();
    for (var i = 0; i < D.CPT_PRESETS.length; i++) if (D.CPT_PRESETS[i].code === c) return D.CPT_PRESETS[i];
    return null;
  }
  function dxInfo(code) {
    var c = normCode(code);
    return D.ICD10_COMMON[c] || "";
  }
  function freqInfo(value) {
    for (var i = 0; i < D.FREQUENCY_OPTIONS.length; i++) if (D.FREQUENCY_OPTIONS[i].value === value) return D.FREQUENCY_OPTIONS[i];
    return D.FREQUENCY_OPTIONS[0];
  }
  function npiValid(npi) {
    var s = String(npi || "").trim();
    if (!/^\d{10}$/.test(s)) return false;
    var full = "80840" + s;
    var sum = 0;
    for (var i = 0; i < full.length; i++) {
      var d = Number(full.charAt(full.length - 1 - i));
      if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
    }
    return sum % 10 === 0;
  }

  /* ------------------------------ state ------------------------------ */
  var idSeq = 0;
  function uid() { idSeq += 1; return "r" + idSeq + "_" + Date.now().toString(36); }

  function blankProvider() {
    return {
      name: "", credentials: "", practice: "", npi: "", taxId: "", state: "", licenseType: "", licenseNumber: "",
      address: "", city: "", zip: "", phone: "", email: "", website: ""
    };
  }
  function emptySession(extra) {
    var s = { id: uid(), dos: todayISO(), cpt: "", modifier: "", pos: "11", icd10: "", charge: "", paid: "0" };
    if (extra) for (var k in extra) s[k] = extra[k];
    return s;
  }
  function emptyGfeItem(extra) {
    var s = { id: uid(), description: "", cpt: "", sessions: "1", unitFee: "", frequency: "weekly" };
    if (extra) for (var k in extra) s[k] = extra[k];
    return s;
  }
  function blankState() {
    return {
      provider: blankProvider(),
      superbill: {
        number: "", date: todayISO(), defaultFee: "",
        client: { name: "", dob: "", address: "", memberId: "", carrier: "", groupNo: "" },
        sessions: [emptySession({ cpt: "", charge: "" })]
      },
      gfe: {
        number: "", issueDate: todayISO(), startDate: addDaysISO(todayISO(), 7), validMonths: "12", diagnosis: "", note: "",
        client: { name: "", dob: "", email: "" },
        items: [emptyGfeItem({ description: "", unitFee: "" })]
      }
    };
  }

  function sampleState() {
    var t = todayISO();
    var year = t.slice(0, 4);
    return {
      provider: {
        name: "Dr. Maya R. Chen", credentials: "PsyD, LPCC", practice: "Riverbend Therapy",
        npi: "1234567893", taxId: "12-3456789", state: "CA", licenseType: "LPCC", licenseNumber: "LPCC-58211",
        address: "123 Main St, Suite 200", city: "Los Angeles", zip: "90001",
        phone: "(555) 010-2200", email: "billing@riverbendtherapy.example", website: "riverbendtherapy.example"
      },
      superbill: {
        number: "SB-" + year + "-0001", date: t, defaultFee: "160",
        client: {
          name: "Jordan A. Rivera", dob: "1990-04-12", address: "4460 Juniper Way, Apt 3, Pasadena, CA 91101",
          memberId: "AET-88451230", carrier: "Aetna PPO", groupNo: "GRP-2219"
        },
        sessions: [
          { id: uid(), dos: addDaysISO(t, -21), cpt: "90837", modifier: "", pos: "11", icd10: "F41.1", charge: "160", paid: "40" },
          { id: uid(), dos: addDaysISO(t, -14), cpt: "90834", modifier: "95", pos: "02", icd10: "F41.1", charge: "160", paid: "0" },
          { id: uid(), dos: addDaysISO(t, -7), cpt: "90837", modifier: "", pos: "11", icd10: "F41.1", charge: "160", paid: "0" }
        ]
      },
      gfe: {
        number: "GFE-" + year + "-0001", issueDate: t, startDate: addDaysISO(t, 7), validMonths: "12",
        diagnosis: "F41.1", note: "Weekly individual psychotherapy; sessions are billed at the end of each visit.",
        client: { name: "Jordan A. Rivera", dob: "1990-04-12", email: "jordan.rivera@example.com" },
        items: [
          { id: uid(), description: "Individual psychotherapy — 60 minutes", cpt: "90837", sessions: "12", unitFee: "160", frequency: "weekly" },
          { id: uid(), description: "Diagnostic evaluation (intake)", cpt: "90791", sessions: "1", unitFee: "200", frequency: "one-time" }
        ]
      }
    };
  }

  var state = blankState();
  var ui = { tab: "superbill", presets: [] };
  var toastTimer = null;

  /* ------------------------------ helpers ------------------------------ */
  function toast(msg, isError) {
    var el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.className = "toast" + (isError ? " error" : "");
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 3600);
  }
  function safeName(s) { return String(s || "case").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "case"; }
  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 1500);
  }

  /* ------------------------------ computations ------------------------------ */
  function computeSuperbill() {
    var list = state.superbill.sessions;
    var charge = 0, paid = 0;
    var rows = list.map(function (s) {
      var c = round2(num(s.charge)), p = round2(num(s.paid));
      charge += c; paid += p;
      return { s: s, charge: c, paid: p, balance: round2(c - p) };
    });
    charge = round2(charge); paid = round2(paid);
    return { rows: rows, sessions: rows.length, charge: charge, paid: paid, balance: round2(charge - paid) };
  }
  function computeGfe() {
    var total = 0, sessions = 0, maxWeeks = 0;
    var rows = state.gfe.items.map(function (it) {
      var n = Math.max(0, Math.round(num(it.sessions)));
      var fee = round2(num(it.unitFee));
      var line = round2(n * fee);
      total += line; sessions += n;
      var f = freqInfo(it.frequency);
      if (f.perWeek > 0 && n > 0) maxWeeks = Math.max(maxWeeks, n / f.perWeek);
      return { it: it, sessions: n, fee: fee, total: line, freq: f };
    });
    total = round2(total);
    return {
      rows: rows, sessions: sessions, total: total,
      avg: sessions > 0 ? round2(total / sessions) : 0,
      weeks: maxWeeks > 0 ? Math.ceil(maxWeeks) : 0
    };
  }

  /* ------------------------------ validation ------------------------------ */
  function superbillChecks() {
    var out = [];
    var p = state.provider, sb = state.superbill, c = sb.client;
    if (!String(p.name || "").trim()) out.push({ level: "error", text: "Add the provider name." });
    if (String(p.npi || "").trim()) {
      if (!npiValid(p.npi)) out.push({ level: "error", text: "NPI is not a valid 10-digit number (Luhn checksum failed)." });
    } else out.push({ level: "warn", text: "Add your 10-digit NPI — most out-of-network claims are returned without it." });
    if (String(p.taxId || "").trim() && !/^\d{2}-\d{7}$/.test(String(p.taxId).trim())) out.push({ level: "warn", text: "Tax ID / EIN is usually written as XX-XXXXXXX." });
    if (!String(p.licenseNumber || "").trim()) out.push({ level: "warn", text: "Add your license number and state for the superbill header." });
    if (!String(p.address || "").trim() || !String(p.city || "").trim() || !String(p.zip || "").trim()) out.push({ level: "warn", text: "Provider address is incomplete." });
    if (!String(p.phone || "").trim()) out.push({ level: "warn", text: "Add a provider phone number." });
    if (!String(c.name || "").trim()) out.push({ level: "error", text: "Add the client name." });
    if (!sb.date) out.push({ level: "error", text: "Add the statement date." });
    else if (!validISODate(sb.date)) out.push({ level: "error", text: "Statement date is not a valid date." });

    if (!sb.sessions.length) out.push({ level: "error", text: "Add at least one session." });
    var seen = {};
    sb.sessions.forEach(function (s, i) {
      var label = "Session " + (i + 1);
      if (!s.dos) out.push({ level: "error", text: label + ": add the date of service." });
      else if (!validISODate(s.dos)) out.push({ level: "error", text: label + ": date of service is not valid." });
      if (!String(s.cpt || "").trim()) out.push({ level: "error", text: label + ": add a CPT code." });
      else if (!/^[0-9]{5}$|^[0-9]{4}[A-Za-z]$/.test(String(s.cpt).trim())) out.push({ level: "warn", text: label + ": CPT \u201C" + s.cpt + "\u201D does not look like a 5-character code." });
      if (s.charge === "" || s.charge == null || !Number.isFinite(Number(s.charge))) out.push({ level: "error", text: label + ": enter the charge amount." });
      else if (Number(s.charge) < 0) out.push({ level: "error", text: label + ": charge cannot be negative." });
      if (s.paid !== "" && s.paid != null && Number(s.paid) < 0) out.push({ level: "error", text: label + ": paid amount cannot be negative." });
      if (s.dos && c.dob && validISODate(s.dos) && validISODate(c.dob) && s.dos < c.dob) out.push({ level: "error", text: label + ": date of service is before the client's date of birth." });
      var dx = normCode(s.icd10);
      if (dx && !/^[A-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$/.test(dx)) out.push({ level: "warn", text: label + ": ICD-10 \u201C" + s.icd10 + "\u201D does not look like a valid code (e.g. F41.1)." });
      var pos = String(s.pos || "");
      var cpt = String(s.cpt || "").trim();
      if ((pos === "02" || pos === "10") && TELE_CODES.indexOf(cpt) !== -1) {
        var mods = String(s.modifier || "").toUpperCase().split(/[\s,+/]+/);
        if (mods.indexOf("95") === -1 && mods.indexOf("93") === -1) out.push({ level: "warn", text: label + ": POS " + pos + " is telehealth — add modifier 95 (or 93 for audio-only) if the payer requires it." });
      }
      var key = String(s.dos || "") + "|" + cpt + "|" + pos;
      if (s.dos && cpt) {
        if (seen[key] != null) out.push({ level: "warn", text: label + ": same date, CPT and POS as session " + (seen[key] + 1) + " — check for a duplicate." });
        else seen[key] = i;
      }
    });
    if (sb.sessions.length && !sb.sessions.some(function (s) { return normCode(s.icd10); })) out.push({ level: "warn", text: "No ICD-10 diagnosis code on any session — most payers require one." });
    if (!String(c.carrier || "").trim() || !String(c.memberId || "").trim()) out.push({ level: "warn", text: "Add the insurance carrier and member ID so the claim can be processed." });
    var tot = computeSuperbill();
    if (sb.sessions.length && tot.charge <= 0) out.push({ level: "warn", text: "Total charges are $0.00." });
    if (tot.balance < 0) out.push({ level: "warn", text: "Paid amount is larger than the charges (" + fmtMoney(tot.balance) + ")." });
    if (String(p.npi || "").trim() && npiValid(p.npi)) out.push({ level: "ok", text: "NPI checksum valid." });
    if (!out.some(function (x) { return x.level !== "ok"; })) out.push({ level: "ok", text: "All checks passed — totals and required fields look good." });
    return out;
  }

  function gfeChecks() {
    var out = [];
    var p = state.provider, g = state.gfe, c = g.client;
    if (!String(p.name || "").trim()) out.push({ level: "error", text: "Add the provider name." });
    if (!String(g.number || "").trim()) out.push({ level: "warn", text: "Add a GFE number so the client can reference this estimate." });
    if (!String(c.name || "").trim()) out.push({ level: "error", text: "Add the client name." });
    if (!g.issueDate || !validISODate(g.issueDate)) out.push({ level: "error", text: "Add a valid issue date." });
    if (!g.startDate || !validISODate(g.startDate)) out.push({ level: "error", text: "Add a valid care start date." });
    if (g.issueDate && g.startDate && validISODate(g.issueDate) && validISODate(g.startDate) && g.startDate < g.issueDate) out.push({ level: "warn", text: "The care start date is before the issue date." });
    if (num(g.validMonths) < 12) out.push({ level: "warn", text: "A Good Faith Estimate is normally valid for at least 12 months." });
    var dx = normCode(g.diagnosis);
    if (!dx) out.push({ level: "warn", text: "If a diagnosis is known, add the expected ICD-10-CM code." });
    else if (!/^[A-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$/.test(dx)) out.push({ level: "warn", text: "Expected diagnosis does not look like a valid ICD-10 code (e.g. F41.1)." });
    if (!g.items.length) out.push({ level: "error", text: "Add at least one expected service." });
    g.items.forEach(function (it, i) {
      var label = "Service " + (i + 1);
      if (!String(it.description || "").trim()) out.push({ level: "error", text: label + ": add a plain-language description of the service." });
      var n = Number(it.sessions);
      if (it.sessions === "" || !Number.isFinite(n) || n < 1 || Math.round(n) !== n) out.push({ level: "error", text: label + ": expected sessions must be a whole number of 1 or more." });
      if (it.unitFee === "" || !Number.isFinite(Number(it.unitFee))) out.push({ level: "error", text: label + ": enter the unit charge." });
      else if (Number(it.unitFee) < 0) out.push({ level: "error", text: label + ": unit charge cannot be negative." });
      var cpt = String(it.cpt || "").trim();
      if (cpt && !/^[0-9]{5}$|^[0-9]{4}[A-Za-z]$/.test(cpt)) out.push({ level: "warn", text: label + ": CPT \u201C" + it.cpt + "\u201D does not look like a 5-character code." });
    });
    var tot = computeGfe();
    if (g.items.length && tot.total <= 0) out.push({ level: "warn", text: "Total expected cost is $0.00." });
    if (!out.some(function (x) { return x.level !== "ok"; })) out.push({ level: "ok", text: "All checks passed — the standard right-to-a-GFE notice will be included." });
    return out;
  }

  /* ------------------------------ rows (form) ------------------------------ */
  function posOptionsHtml(current) {
    var cur = String(current || "11");
    var found = false;
    var html = D.POS_OPTIONS.map(function (o) {
      if (o.code === cur) found = true;
      return '<option value="' + esc(o.code) + '"' + (o.code === cur ? " selected" : "") + ">" + esc(o.label) + "</option>";
    }).join("");
    if (!found) html = '<option value="' + esc(cur) + '" selected>' + esc(cur) + "</option>" + html;
    return html;
  }
  function freqOptionsHtml(current) {
    return D.FREQUENCY_OPTIONS.map(function (o) {
      return '<option value="' + esc(o.value) + '"' + (o.value === current ? " selected" : "") + ">" + esc(o.label) + "</option>";
    }).join("");
  }
  function renderSessions() {
    var box = $("#sbSessions");
    if (!box) return;
    var list = state.superbill.sessions;
    if (!list.length) {
      box.innerHTML = '<p class="hint" style="margin:8px 0">No sessions yet — press <strong>+ Add session</strong> or a quick-add chip above.</p>';
      return;
    }
    box.innerHTML = list.map(function (s, i) {
      return '' +
        '<div class="session-row" data-id="' + esc(s.id) + '">' +
          '<div class="row-top">' +
            '<label class="field"><span>Date of service *</span><input type="date" data-field="dos" value="' + esc(s.dos || "") + '" /></label>' +
            '<label class="field"><span>CPT code *</span><input data-field="cpt" list="cptList" autocomplete="off" placeholder="90837" value="' + esc(s.cpt || "") + '" /></label>' +
            '<label class="field"><span>Modifier</span><input data-field="modifier" list="modList" autocomplete="off" placeholder="95" value="' + esc(s.modifier || "") + '" /></label>' +
            '<label class="field"><span>Place of service</span><select data-field="pos">' + posOptionsHtml(s.pos) + "</select></label>" +
          "</div>" +
          '<div class="row-bottom">' +
            '<label class="field"><span>ICD-10 dx</span><input data-field="icd10" list="icdList" autocomplete="off" placeholder="F41.1" value="' + esc(s.icd10 || "") + '" /></label>' +
            '<label class="field"><span>Charge $</span><input type="number" min="0" step="0.01" inputmode="decimal" data-field="charge" value="' + esc(s.charge == null ? "" : s.charge) + '" /></label>' +
            '<label class="field"><span>Paid $</span><input type="number" min="0" step="0.01" inputmode="decimal" data-field="paid" value="' + esc(s.paid == null ? "" : s.paid) + '" /></label>' +
            '<div class="row-balance"><span>Balance</span><strong class="f-balance" data-balance-index="' + i + '">$0.00</strong></div>' +
            '<div class="row-actions">' +
              '<button type="button" class="row-save-preset" title="Save this row as a session preset" aria-label="Save session ' + (i + 1) + ' as a preset">\u2606</button>' +
              '<button type="button" class="row-remove" title="Remove session" aria-label="Remove session ' + (i + 1) + '">\u00D7</button>' +
            "</div>" +
          "</div>" +
        "</div>";
    }).join("");
  }

  function renderGfeItems() {
    var box = $("#gfeItems");
    if (!box) return;
    var list = state.gfe.items;
    if (!list.length) {
      box.innerHTML = '<p class="hint" style="margin:8px 0">No services yet — press <strong>+ Add service</strong>.</p>';
      return;
    }
    box.innerHTML = list.map(function (it, i) {
      return '' +
        '<div class="gfe-row" data-id="' + esc(it.id) + '">' +
          '<div class="row-top">' +
            '<label class="field"><span>Service description *</span><input data-field="description" autocomplete="off" placeholder="Individual psychotherapy — 60 minutes" value="' + esc(it.description || "") + '" /></label>' +
            '<label class="field"><span>CPT</span><input data-field="cpt" list="cptList" autocomplete="off" placeholder="90837" value="' + esc(it.cpt || "") + '" /></label>' +
            '<label class="field"><span># sessions *</span><input type="number" min="1" step="1" inputmode="numeric" data-field="sessions" value="' + esc(it.sessions == null ? "" : it.sessions) + '" /></label>' +
          "</div>" +
          '<div class="row-bottom">' +
            '<label class="field"><span>Unit charge $ *</span><input type="number" min="0" step="0.01" inputmode="decimal" data-field="unitFee" value="' + esc(it.unitFee == null ? "" : it.unitFee) + '" /></label>' +
            '<label class="field"><span>Frequency</span><select data-field="frequency">' + freqOptionsHtml(it.frequency) + "</select></label>" +
            '<div class="row-balance"><span>Line total</span><strong class="g-line-total" data-gline-index="' + i + '">$0.00</strong></div>' +
            '<div class="row-actions"><button type="button" class="row-remove" title="Remove service" aria-label="Remove service ' + (i + 1) + '">\u00D7</button></div>' +
          "</div>" +
        "</div>";
    }).join("");
  }

  /* ------------------------------ preview HTML ------------------------------ */
  function providerAddressLines(p) {
    var out = [];
    if (String(p.address || "").trim()) out.push(String(p.address).trim());
    var csz = [String(p.city || "").trim(), String(p.state || "").trim(), String(p.zip || "").trim()].filter(Boolean).join(", ");
    if (csz) out.push(csz);
    return out;
  }
  function providerIdLine(p) {
    var bits = [];
    if (String(p.npi || "").trim()) bits.push("NPI " + String(p.npi).trim());
    if (String(p.taxId || "").trim()) bits.push("Tax ID " + String(p.taxId).trim());
    var lic = [String(p.state || "").trim(), String(p.licenseType || "").trim(), String(p.licenseNumber || "").trim()].filter(Boolean).join(" ");
    if (lic) bits.push("License " + lic);
    return bits.join(" \u00B7 ");
  }
  function providerContactLine(p) {
    return [String(p.phone || "").trim(), String(p.email || "").trim(), String(p.website || "").trim()].filter(Boolean).join(" \u00B7 ");
  }

  function superbillPreviewHtml() {
    var p = state.provider, sb = state.superbill, c = sb.client;
    var tot = computeSuperbill();
    var practice = String(p.practice || "").trim() || String(p.name || "").trim() || "Your practice";
    var nameLine = [String(p.name || "").trim() || "Provider name", String(p.credentials || "").trim()].filter(Boolean).join(", ");
    var addr = providerAddressLines(p), ids = providerIdLine(p), contact = providerContactLine(p);

    var dates = sb.sessions.map(function (s) { return s.dos; }).filter(validISODate).sort();
    var period = dates.length ? (fmtDate(dates[0]) + " \u2013 " + fmtDate(dates[dates.length - 1])) : "\u2014";

    var rowsHtml = tot.rows.map(function (r) {
      var s = r.s;
      var info = cptInfo(s.cpt);
      var service = '<span class="code">' + esc(String(s.cpt || "").trim() || "\u2014") + "</span>" + (info ? '<span class="sub">' + esc(info.label) + "</span>" : "");
      var modpos = (String(s.modifier || "").trim() || "\u2014") + " \u00B7 " + (String(s.pos || "").trim() || "\u2014");
      var dx = normCode(s.icd10) || "\u2014";
      return '<tr>' +
        '<td>' + esc(fmtDate(s.dos)) + "</td>" +
        '<td>' + service + "</td>" +
        "<td>" + esc(modpos) + "</td>" +
        "<td>" + esc(dx) + "</td>" +
        '<td class="num">' + esc(fmtMoney(r.charge)) + "</td>" +
        '<td class="num">' + esc(fmtMoney(r.paid)) + "</td>" +
        '<td class="num">' + esc(fmtMoney(r.balance)) + "</td>" +
      "</tr>";
    }).join("");
    if (!rowsHtml) rowsHtml = '<tr class="empty-row"><td colspan="7">No sessions added yet</td></tr>';
    else rowsHtml += '<tr class="total-row">' +
      '<td colspan="4">TOTAL \u00B7 ' + tot.sessions + " session" + (tot.sessions === 1 ? "" : "s") + "</td>" +
      '<td class="num">' + esc(fmtMoney(tot.charge)) + "</td>" +
      '<td class="num">' + esc(fmtMoney(tot.paid)) + "</td>" +
      '<td class="num">' + esc(fmtMoney(tot.balance)) + "</td></tr>";

    var seenDx = [];
    sb.sessions.forEach(function (s) { var code = normCode(s.icd10); if (code && seenDx.indexOf(code) === -1) seenDx.push(code); });
    var dxHtml = seenDx.length ? seenDx.map(function (code) {
      var desc = dxInfo(code);
      return '<div class="pv-dx"><code>' + esc(code) + "</code>" + (desc ? " \u2014 " + esc(desc) : "") + "</div>";
    }).join("") : '<p class="pv-line">No diagnosis codes added.</p>';

    return '' + brandHeaderHtml() +
      '<div class="pv-head">' +
        '<div class="pv-provider">' +
          '<div class="pv-practice">' + esc(practice) + "</div>" +
          '<div class="pv-provider-name">' + esc(nameLine) + "</div>" +
          addr.map(function (l) { return '<div class="pv-line">' + esc(l) + "</div>"; }).join("") +
          (ids ? '<div class="pv-line">' + esc(ids) + "</div>" : "") +
          (contact ? '<div class="pv-line">' + esc(contact) + "</div>" : "") +
        "</div>" +
        '<div class="pv-title-right">' +
          '<div class="pv-title">Superbill</div>' +
          '<div class="pv-subtitle">Statement for insurance reimbursement</div>' +
          '<div class="pv-meta-row" style="margin-top:6px"><span>Statement #</span><span>' + esc(sb.number || "\u2014") + "</span></div>" +
          '<div class="pv-meta-row"><span>Statement date</span><span>' + esc(fmtDate(sb.date)) + "</span></div>" +
          '<div class="pv-meta-row"><span>Service period</span><span>' + esc(period) + "</span></div>" +
        "</div>" +
      "</div>" +
      '<div class="pv-grid2">' +
        '<div class="pv-box">' +
          '<div class="pv-label">Client</div>' +
          '<div class="pv-name">' + esc(c.name || "Client name") + "</div>" +
          '<div class="pv-meta-row"><span>Date of birth</span><span>' + esc(c.dob ? fmtDate(c.dob) : "\u2014") + "</span></div>" +
          (c.address ? '<div class="pv-meta-row"><span>Address</span><span>' + esc(c.address) + "</span></div>" : "") +
        "</div>" +
        '<div class="pv-box">' +
          '<div class="pv-label">Insurance</div>' +
          '<div class="pv-name">' + esc(c.carrier || "Carrier") + "</div>" +
          '<div class="pv-meta-row"><span>Member ID</span><span>' + esc(c.memberId || "\u2014") + "</span></div>" +
          '<div class="pv-meta-row"><span>Group #</span><span>' + esc(c.groupNo || "\u2014") + "</span></div>" +
        "</div>" +
      "</div>" +
      '<table class="pv-table">' +
        "<colgroup><col style=\"width:12%\"><col style=\"width:29%\"><col style=\"width:13%\"><col style=\"width:11%\"><col style=\"width:12%\"><col style=\"width:11%\"><col style=\"width:12%\"></colgroup>" +
        "<thead><tr><th>Date</th><th>CPT / service</th><th>Mod \u00B7 POS</th><th>ICD-10</th><th class=\"num\">Charge</th><th class=\"num\">Paid</th><th class=\"num\">Balance</th></tr></thead>" +
        "<tbody>" + rowsHtml + "</tbody>" +
      "</table>" +
      '<div class="pv-section"><h4>Diagnoses (ICD-10-CM)</h4>' + dxHtml + "</div>" +
      '<div class="pv-section"><p>This itemized statement is provided so the client can submit a claim to their health plan for out-of-network reimbursement. Attach receipts or payment records if requested by the plan.</p></div>' +
      '<div class="pv-disclaimer">Not legal or medical billing advice. Verify codes, payer requirements and No Surprises Act requirements independently.</div>' +
      brandFooterHtml();
  }

  function gfePreviewHtml() {
    var p = state.provider, g = state.gfe, c = g.client;
    var tot = computeGfe();
    var validThrough = g.issueDate && validISODate(g.issueDate) ? addMonthsISO(g.issueDate, num(g.validMonths) || 12) : "";
    var practice = String(p.practice || "").trim() || String(p.name || "").trim() || "Your practice";
    var nameLine = [String(p.name || "").trim() || "Provider name", String(p.credentials || "").trim()].filter(Boolean).join(", ");
    var addr = providerAddressLines(p), ids = providerIdLine(p), contact = providerContactLine(p);

    var rowsHtml = tot.rows.map(function (r) {
      var it = r.it;
      return "<tr>" +
        "<td>" + esc(String(it.description || "").trim() || "\u2014") + "</td>" +
        "<td>" + esc(String(it.cpt || "").trim() || "\u2014") + "</td>" +
        "<td>" + esc(r.freq.label) + "</td>" +
        '<td class="num">' + esc(String(r.sessions)) + "</td>" +
        '<td class="num">' + esc(fmtMoney(r.fee)) + "</td>" +
        '<td class="num">' + esc(fmtMoney(r.total)) + "</td>" +
      "</tr>";
    }).join("");
    if (!rowsHtml) rowsHtml = '<tr class="empty-row"><td colspan="6">No services added yet</td></tr>';

    var dx = normCode(g.diagnosis);
    var dxText = dx ? ("<code>" + esc(dx) + "</code>" + (dxInfo(dx) ? " \u2014 " + esc(dxInfo(dx)) : "")) : "Not provided — add the expected code if known.";
    var plan = tot.weeks > 0 ? "About " + tot.weeks + " week" + (tot.weeks === 1 ? "" : "s") + " at the stated frequency" : "\u2014";

    var noticeHtml = D.GFE_NOTICE.paragraphs.map(function (t) { return "<p>" + esc(t) + "</p>"; }).join("") +
      "<ul>" + D.GFE_NOTICE.additional.map(function (t) { return "<li>" + esc(t) + "</li>"; }).join("") + "</ul>" +
      '<p class="pv-small-note">' + esc(D.GFE_NOTICE.source) + "</p>";

    return '' + brandHeaderHtml() +
      '<div class="pv-head">' +
        '<div class="pv-provider">' +
          '<div class="pv-title" style="font-size:18px">Good Faith Estimate</div>' +
          '<div class="pv-subtitle">For uninsured or self-pay individuals \u00B7 No Surprises Act</div>' +
          '<div class="pv-practice" style="margin-top:8px">' + esc(practice) + "</div>" +
          '<div class="pv-provider-name">' + esc(nameLine) + "</div>" +
          addr.map(function (l) { return '<div class="pv-line">' + esc(l) + "</div>"; }).join("") +
          (ids ? '<div class="pv-line">' + esc(ids) + "</div>" : "") +
          (contact ? '<div class="pv-line">' + esc(contact) + "</div>" : "") +
        "</div>" +
        '<div class="pv-title-right">' +
          '<div class="pv-meta-row" style="margin-top:4px"><span>GFE ID</span><span>' + esc(g.number || "\u2014") + "</span></div>" +
          '<div class="pv-meta-row"><span>Issue date</span><span>' + esc(fmtDate(g.issueDate)) + "</span></div>" +
          '<div class="pv-meta-row"><span>Care start date</span><span>' + esc(fmtDate(g.startDate)) + "</span></div>" +
          '<div class="pv-meta-row"><span>Valid through</span><span>' + esc(validThrough ? fmtDate(validThrough) : "\u2014") + "</span></div>" +
        "</div>" +
      "</div>" +
      '<div class="pv-grid2">' +
        '<div class="pv-box">' +
          '<div class="pv-label">Client</div>' +
          '<div class="pv-name">' + esc(c.name || "Client name") + "</div>" +
          '<div class="pv-meta-row"><span>Date of birth</span><span>' + esc(c.dob ? fmtDate(c.dob) : "\u2014") + "</span></div>" +
          (c.email ? '<div class="pv-meta-row"><span>Email</span><span>' + esc(c.email) + "</span></div>" : "") +
        "</div>" +
        '<div class="pv-box">' +
          '<div class="pv-label">Expected diagnosis (ICD-10-CM)</div>' +
          '<div class="pv-dx">' + dxText + "</div>" +
        "</div>" +
      "</div>" +
      '<table class="pv-table">' +
        "<colgroup><col style=\"width:36%\"><col style=\"width:9%\"><col style=\"width:19%\"><col style=\"width:10%\"><col style=\"width:13%\"><col style=\"width:13%\"></colgroup>" +
        "<thead><tr><th>Item or service</th><th>CPT</th><th>Frequency</th><th class=\"num\">Sessions</th><th class=\"num\">Unit</th><th class=\"num\">Total</th></tr></thead>" +
        "<tbody>" + rowsHtml + "</tbody>" +
      "</table>" +
      '<div class="pv-gfe-total"><div><div class="pv-label">Total expected cost</div><div class="pv-line">for the items and services listed above</div></div><strong>' + esc(fmtMoney(tot.total)) + "</strong></div>" +
      '<div class="pv-gfe-summary">' +
        '<div class="pv-gfe-stat"><span>Expected sessions</span><strong>' + esc(String(tot.sessions)) + "</strong></div>" +
        '<div class="pv-gfe-stat"><span>Average per session</span><strong>' + esc(fmtMoney(tot.avg)) + "</strong></div>" +
        '<div class="pv-gfe-stat"><span>Estimated plan</span><strong>' + esc(plan) + "</strong></div>" +
      "</div>" +
      (String(g.note || "").trim() ? '<div class="pv-section"><h4>Notes</h4><p>' + esc(g.note) + "</p></div>" : "") +
      '<div class="pv-notice"><h4>' + esc(D.GFE_NOTICE.title) + "</h4>" + noticeHtml + "</div>" +
      '<div class="pv-disclaimer">Not legal or medical billing advice or HIPAA compliance certification. Verify codes and No Surprises Act requirements independently.</div>' +
      brandFooterHtml();
  }

  /* ------------------------------ render ------------------------------ */
  function updateRowTotals() {
    var tot = computeSuperbill();
    $$("#sbSessions .f-balance").forEach(function (el) {
      var i = Number(el.getAttribute("data-balance-index"));
      if (tot.rows[i]) el.textContent = fmtMoney(tot.rows[i].balance);
    });
    var g = computeGfe();
    $$("#gfeItems .g-line-total").forEach(function (el) {
      var i = Number(el.getAttribute("data-gline-index"));
      if (g.rows[i]) el.textContent = fmtMoney(g.rows[i].total);
    });
    var sbSet = {
      "sessions": String(tot.sessions),
      "charge": fmtMoney(tot.charge),
      "paid": fmtMoney(tot.paid),
      "balance": fmtMoney(tot.balance)
    };
    $$("#sbTotals [data-total]").forEach(function (el) { el.textContent = sbSet[el.getAttribute("data-total")]; });
    var gSet = {
      "sessions": String(g.sessions),
      "avg": fmtMoney(g.avg),
      "total": fmtMoney(g.total)
    };
    $$("#gfeTotals [data-gtot]").forEach(function (el) { el.textContent = gSet[el.getAttribute("data-gtot")]; });
    var hint = document.getElementById("gfePlanHint");
    if (hint) {
      hint.textContent = g.weeks > 0
        ? ("Estimated plan length: about " + g.weeks + " week" + (g.weeks === 1 ? "" : "s") + " at the stated frequency.")
        : "Estimated plan length: \u2014";
    }
  }

  function updatePeriod() {
    var el = $("#sbPeriod");
    if (!el) return;
    var dates = state.superbill.sessions.map(function (s) { return s.dos; }).filter(validISODate).sort();
    el.value = dates.length ? (fmtDate(dates[0]) + " \u2013 " + fmtDate(dates[dates.length - 1])) : "Auto from sessions";
  }

  function renderChecks() {
    var sb = superbillChecks(), gfe = gfeChecks();
    function li(x) {
      var ico = x.level === "error" ? "\u2715" : x.level === "warn" ? "!" : "\u2713";
      return '<li class="check ' + x.level + '"><span class="ico" aria-hidden="true">' + ico + "</span><span>" + esc(x.text) + "</span></li>";
    }
    var sbList = $("#sbChecks"), gfeList = $("#gfeChecks");
    if (sbList) sbList.innerHTML = sb.map(li).join("");
    if (gfeList) gfeList.innerHTML = gfe.map(li).join("");
    function count(arr) {
      var e = arr.filter(function (x) { return x.level === "error"; }).length;
      var w = arr.filter(function (x) { return x.level === "warn"; }).length;
      if (e && w) return e + " error" + (e === 1 ? "" : "s") + " \u00B7 " + w + " warning" + (w === 1 ? "" : "s");
      if (e) return e + " error" + (e === 1 ? "" : "s");
      if (w) return w + " warning" + (w === 1 ? "" : "s");
      return "All clear";
    }
    var sc = $("#sbCheckCount"), gc = $("#gfeCheckCount");
    if (sc) sc.textContent = count(sb);
    if (gc) gc.textContent = count(gfe);
  }

  function renderPreview() {
    var content = $("#paperContent");
    if (!content) return;
    if (ui.tab === "superbill") {
      content.innerHTML = superbillPreviewHtml();
      $("#previewTitle").textContent = "Superbill preview";
      $("#downloadSuperbillBtn").hidden = false;
      $("#downloadGfeBtn").hidden = true;
    } else {
      content.innerHTML = gfePreviewHtml();
      $("#previewTitle").textContent = "Good Faith Estimate preview";
      $("#downloadSuperbillBtn").hidden = true;
      $("#downloadGfeBtn").hidden = false;
    }
  }

  function renderTabs() {
    $$(".doc-type-btn").forEach(function (b) {
      var on = b.getAttribute("data-tab") === ui.tab;
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    var sb = $("#panelSuperbill"), gfe = $("#panelGfe");
    if (sb) sb.hidden = ui.tab !== "superbill";
    if (gfe) gfe.hidden = ui.tab !== "gfe";
  }

  function renderPresets() {
    var box = $("#presetChips");
    if (!box) return;
    if (!ui.presets.length) {
      box.innerHTML = '<span class="hint" style="margin:0">No presets saved yet. Press \u2606 on a session row to keep its CPT, modifier, POS and fee here.</span>';
      return;
    }
    box.innerHTML = ui.presets.map(function (p, i) {
      var label = p.cpt + " \u00B7 POS " + p.pos + " \u00B7 " + fmtMoney(num(p.charge));
      return '<span class="preset-chip"><button type="button" class="pc-use" data-preset-index="' + i + '" title="Add a session row from this preset">' + esc(label) + "</button>" +
        '<button type="button" class="pc-del" data-preset-del="' + i + '" aria-label="Delete preset ' + esc(label) + '">\u00D7</button></span>';
    }).join("");
  }

  function render() {
    renderTabs();
    updateRowTotals();
    updatePeriod();
    renderChecks();
    renderPreview();
  }

  /* ------------------------------ form sync ------------------------------ */
  var BINDS = [
    ["provName", function (s) { return s.provider.name; }, function (s, v) { s.provider.name = v; }],
    ["provCredentials", function (s) { return s.provider.credentials; }, function (s, v) { s.provider.credentials = v; }],
    ["provPractice", function (s) { return s.provider.practice; }, function (s, v) { s.provider.practice = v; }],
    ["provNpi", function (s) { return s.provider.npi; }, function (s, v) { s.provider.npi = v; }],
    ["provTaxId", function (s) { return s.provider.taxId; }, function (s, v) { s.provider.taxId = v; }],
    ["provLicenseType", function (s) { return s.provider.licenseType; }, function (s, v) { s.provider.licenseType = v; }],
    ["provLicenseNumber", function (s) { return s.provider.licenseNumber; }, function (s, v) { s.provider.licenseNumber = v; }],
    ["provAddress", function (s) { return s.provider.address; }, function (s, v) { s.provider.address = v; }],
    ["provCity", function (s) { return s.provider.city; }, function (s, v) { s.provider.city = v; }],
    ["provZip", function (s) { return s.provider.zip; }, function (s, v) { s.provider.zip = v; }],
    ["provPhone", function (s) { return s.provider.phone; }, function (s, v) { s.provider.phone = v; }],
    ["provEmail", function (s) { return s.provider.email; }, function (s, v) { s.provider.email = v; }],
    ["provWebsite", function (s) { return s.provider.website; }, function (s, v) { s.provider.website = v; }],
    ["sbNumber", function (s) { return s.superbill.number; }, function (s, v) { s.superbill.number = v; }],
    ["sbDate", function (s) { return s.superbill.date; }, function (s, v) { s.superbill.date = v; }],
    ["sbClientName", function (s) { return s.superbill.client.name; }, function (s, v) { s.superbill.client.name = v; }],
    ["sbClientDob", function (s) { return s.superbill.client.dob; }, function (s, v) { s.superbill.client.dob = v; }],
    ["sbClientAddress", function (s) { return s.superbill.client.address; }, function (s, v) { s.superbill.client.address = v; }],
    ["sbMemberId", function (s) { return s.superbill.client.memberId; }, function (s, v) { s.superbill.client.memberId = v; }],
    ["sbCarrier", function (s) { return s.superbill.client.carrier; }, function (s, v) { s.superbill.client.carrier = v; }],
    ["sbGroupNo", function (s) { return s.superbill.client.groupNo; }, function (s, v) { s.superbill.client.groupNo = v; }],
    ["sbDefaultFee", function (s) { return s.superbill.defaultFee; }, function (s, v) { s.superbill.defaultFee = v; }],
    ["gfeNumber", function (s) { return s.gfe.number; }, function (s, v) { s.gfe.number = v; }],
    ["gfeIssueDate", function (s) { return s.gfe.issueDate; }, function (s, v) { s.gfe.issueDate = v; }],
    ["gfeStartDate", function (s) { return s.gfe.startDate; }, function (s, v) { s.gfe.startDate = v; }],
    ["gfeClientName", function (s) { return s.gfe.client.name; }, function (s, v) { s.gfe.client.name = v; }],
    ["gfeClientDob", function (s) { return s.gfe.client.dob; }, function (s, v) { s.gfe.client.dob = v; }],
    ["gfeClientEmail", function (s) { return s.gfe.client.email; }, function (s, v) { s.gfe.client.email = v; }],
    ["gfeDiagnosis", function (s) { return s.gfe.diagnosis; }, function (s, v) { s.gfe.diagnosis = v; }],
    ["gfeValidMonths", function (s) { return s.gfe.validMonths; }, function (s, v) { s.gfe.validMonths = v; }],
    ["gfeNote", function (s) { return s.gfe.note; }, function (s, v) { s.gfe.note = v; }]
  ];

  function syncFormFromState() {
    BINDS.forEach(function (b) {
      var el = document.getElementById(b[0]);
      if (el) el.value = b[1](state) == null ? "" : String(b[1](state));
    });
    var st = $("#provLicenseState");
    if (st) st.value = state.provider.state || "";
    updateLicenseHint();
  }
  function updateLicenseHint() {
    var hint = $("#licenseHint");
    if (!hint) return;
    var st = state.provider.state;
    var info = st && D.STATE_LICENSES[st];
    if (info) {
      hint.innerHTML = "Common counseling license title in <strong>" + esc(info.name) + ": " + esc(info.lic) + "</strong>. Credential titles vary by profession (psychologist, LCSW, LMFT …) — verify what your state board requires.";
      var lt = $("#provLicenseType");
      if (lt) lt.placeholder = info.lic;
    } else {
      hint.textContent = "License type fills in automatically from the state — e.g. LPCC in California, LMHC in New York, LPC in Texas. That is a common counseling title only; verify what your state board requires.";
    }
  }

  /* ------------------------------ presets / provider storage ------------------------------ */
  function loadPresets() {
    try {
      var raw = localStorage.getItem(LS_PRESETS);
      var arr = raw ? JSON.parse(raw) : [];
      ui.presets = Array.isArray(arr) ? arr.filter(function (p) { return p && p.cpt; }).slice(0, isPro() ? MAX_PRO_PRESETS : 50) : [];
    } catch (e) { ui.presets = []; }
    renderPresets();
  }
  function persistPresets() {
    try { localStorage.setItem(LS_PRESETS, JSON.stringify(ui.presets)); } catch (e) { /* storage may be blocked */ }
  }
  function savePresetFrom(item) {
    var cpt = String(item.cpt || "").trim();
    if (!cpt) { toast("Add a CPT code to the row before saving a preset.", true); return; }
    if (!isPro() && ui.presets.length >= MAX_FREE_PRESETS) {
      toast("Free saves up to " + MAX_FREE_PRESETS + " presets. Unlock Pro for unlimited presets.", true);
      track("pro_gate_click", { feature: "presets" });
      return;
    }
    var preset = { cpt: cpt, modifier: String(item.modifier || "").trim(), pos: String(item.pos || "11"), charge: String(item.charge == null ? "" : item.charge) };
    ui.presets.push(preset);
    persistPresets();
    renderPresets();
    toast("Preset saved in this browser: " + preset.cpt + ".");
  }

  function setProviderStatus(text) {
    var el = $("#providerStatus");
    if (el) el.textContent = text || "";
    var st = $("#storageStatus");
    if (st) st.textContent = text ? text : "";
  }
  function saveProvider() {
    if (!String(state.provider.name || "").trim()) { toast("Add the provider name before saving the profile.", true); return; }
    try {
      localStorage.setItem(LS_PROVIDER, JSON.stringify(state.provider));
      setProviderStatus("Provider profile saved in this browser only (localStorage). Nothing was uploaded.");
      toast("Provider profile saved on this device.");
    } catch (e) {
      toast("Could not save to this browser's local storage.", true);
    }
  }
  function removeSavedProvider() {
    try { localStorage.removeItem(LS_PROVIDER); } catch (e) {}
    setProviderStatus("Saved provider profile removed from this browser.");
    toast("Saved provider profile removed.");
  }
  function loadSavedProvider() {
    try {
      var raw = localStorage.getItem(LS_PROVIDER);
      if (!raw) { setProviderStatus(""); return false; }
      var obj = JSON.parse(raw);
      if (!obj || typeof obj !== "object") return false;
      var base = blankProvider();
      Object.keys(base).forEach(function (k) { if (typeof obj[k] === "string") base[k] = obj[k]; });
      state.provider = base;
      setProviderStatus("Provider profile loaded from this browser only (saved previously on this device).");
      return true;
    } catch (e) { return false; }
  }

  /* ------------------------------ JSON backup ------------------------------ */
  function normalizeState(raw) {
    var base = blankState();
    if (!raw || typeof raw !== "object") return base;
    var p = raw.provider && typeof raw.provider === "object" ? raw.provider : {};
    Object.keys(base.provider).forEach(function (k) { if (typeof p[k] === "string") base.provider[k] = p[k]; });
    var sb = raw.superbill && typeof raw.superbill === "object" ? raw.superbill : {};
    ["number", "date", "defaultFee"].forEach(function (k) { if (typeof sb[k] === "string") base.superbill[k] = sb[k]; });
    var c = sb.client && typeof sb.client === "object" ? sb.client : {};
    Object.keys(base.superbill.client).forEach(function (k) { if (typeof c[k] === "string") base.superbill.client[k] = c[k]; });
    if (Array.isArray(sb.sessions)) {
      base.superbill.sessions = sb.sessions.map(function (s) {
        s = s && typeof s === "object" ? s : {};
        return {
          id: uid(), dos: String(s.dos || ""), cpt: String(s.cpt || ""), modifier: String(s.modifier || ""),
          pos: String(s.pos || "11"), icd10: String(s.icd10 || ""),
          charge: s.charge == null ? "" : String(s.charge), paid: s.paid == null ? "0" : String(s.paid)
        };
      });
    }
    var g = raw.gfe && typeof raw.gfe === "object" ? raw.gfe : {};
    ["number", "issueDate", "startDate", "validMonths", "diagnosis", "note"].forEach(function (k) { if (typeof g[k] === "string" || typeof g[k] === "number") base.gfe[k] = String(g[k]); });
    var gc = g.client && typeof g.client === "object" ? g.client : {};
    Object.keys(base.gfe.client).forEach(function (k) { if (typeof gc[k] === "string") base.gfe.client[k] = gc[k]; });
    if (Array.isArray(g.items)) {
      base.gfe.items = g.items.map(function (it) {
        it = it && typeof it === "object" ? it : {};
        return {
          id: uid(), description: String(it.description || ""), cpt: String(it.cpt || ""),
          sessions: it.sessions == null ? "1" : String(it.sessions),
          unitFee: it.unitFee == null ? "" : String(it.unitFee),
          frequency: String(it.frequency || "weekly")
        };
      });
    }
    return base;
  }
  function backupJson() {
    var payload = {
      app: "SuperbillOrbit", version: 1, exportedAt: new Date().toISOString(),
      notice: "Local case backup. Contains client information if you filled it in — store it securely.",
      state: { provider: state.provider, superbill: state.superbill, gfe: state.gfe }
    };
    var name = "superbillorbit-case-" + safeName(state.superbill.number || todayISO()) + ".json";
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }), name);
    toast("Case JSON downloaded: " + name);
  }
  function restoreJson(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(String(reader.result || ""));
        if (!data || data.app !== "SuperbillOrbit" || !data.state || typeof data.state !== "object") throw new Error("bad");
        state = normalizeState(data.state);
        syncFormFromState();
        renderSessions();
        renderGfeItems();
        render();
        toast("Case restored from JSON (kept only in this tab until you close it).");
      } catch (e) {
        toast("That file is not a SuperbillOrbit case backup.", true);
      }
      var inp = $("#restoreInput");
      if (inp) inp.value = "";
    };
    reader.readAsText(file);
  }

  /* ------------------------------ PDF helpers ------------------------------ */
  var WIN_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
  function pdfSafe(input) {
    var out = "";
    var str = String(input == null ? "" : input);
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      var cp = ch.charCodeAt(0);
      if (ch === "\n") { out += "\n"; continue; }
      if (ch === "\r" || ch === "\t") { out += " "; continue; }
      if (cp >= 0x20 && cp <= 0x7e) { out += ch; continue; }
      if (cp >= 0xa0 && cp <= 0xff) { out += ch; continue; }
      if (WIN_EXTRA.indexOf(ch) !== -1) { out += ch; continue; }
      if (ch === "\u2192") { out += "->"; continue; }
      if (ch === "\u00d7") { out += "x"; continue; }
      if (ch === "\u2713") { out += "v"; continue; }
      if (ch === "\u2013" || ch === "\u2014") { out += "-"; continue; }
      if (ch === "\u201c" || ch === "\u201d") { out += '"'; continue; }
      if (ch === "\u2018" || ch === "\u2019") { out += "'"; continue; }
      out += "?";
    }
    return out;
  }

  function makePainter(PDFLib, doc, reg, bold) {
    var PW = 612, PH = 792, M = 40;
    var colors = {
      ink: PDFLib.rgb(0.06, 0.09, 0.16),
      slate: PDFLib.rgb(0.28, 0.34, 0.42),
      gray: PDFLib.rgb(0.42, 0.48, 0.56),
      light: PDFLib.rgb(0.90, 0.92, 0.95),
      accent: PDFLib.rgb(0.059, 0.463, 0.431),
      accentSoft: PDFLib.rgb(0.937, 0.988, 0.973),
      white: PDFLib.rgb(1, 1, 1),
      stripe: PDFLib.rgb(0.972, 0.98, 0.988)
    };
    var p = {
      doc: doc, reg: reg, bold: bold, PW: PW, PH: PH, M: M, contentW: PW - 2 * M,
      y: PH - M, page: null, pageCount: 0, colors: colors
    };
    p.newPage = function () {
      p.page = doc.addPage([PW, PH]);
      p.pageCount += 1;
      // top accent bar
      p.page.drawRectangle({ x: 0, y: PH - 8, width: PW, height: 8, color: colors.accent });
      p.y = PH - M;
      return p.page;
    };
    p.ensure = function (h) {
      if (p.y - h < M + 22) p.newPage();
    };
    p.text = function (str, x, y, opts) {
      opts = opts || {};
      var font = opts.bold ? bold : reg;
      var size = opts.size || 9;
      p.page.drawText(pdfSafe(str), { x: x, y: y, size: size, font: font, color: opts.color || colors.ink });
    };
    p.width = function (str, size, isBold) {
      var font = isBold ? bold : reg;
      return font.widthOfTextAtSize(pdfSafe(str), size);
    };
    p.textRight = function (str, xRight, y, opts) {
      opts = opts || {};
      var size = opts.size || 9;
      var w = p.width(str, size, !!opts.bold);
      p.text(str, xRight - w, y, opts);
    };
    p.textCenter = function (str, xc, y, opts) {
      opts = opts || {};
      var size = opts.size || 9;
      var w = p.width(str, size, !!opts.bold);
      p.text(str, xc - w / 2, y, opts);
    };
    p.wrap = function (str, font, size, maxWidth) {
      var out = [];
      var paras = pdfSafe(str).split("\n");
      for (var pi = 0; pi < paras.length; pi++) {
        var words = paras[pi].split(/\s+/).filter(function (w) { return w.length; });
        if (!words.length) { out.push(""); continue; }
        var line = "";
        for (var wi = 0; wi < words.length; wi++) {
          var w = words[wi];
          var test = line ? line + " " + w : w;
          if (font.widthOfTextAtSize(test, size) <= maxWidth || !line) { line = test; }
          else { out.push(line); line = w; }
          while (font.widthOfTextAtSize(line, size) > maxWidth && line.length > 1) {
            var lo = 1, hi = line.length;
            while (lo < hi) { var mid = Math.ceil((lo + hi) / 2); if (font.widthOfTextAtSize(line.slice(0, mid), size) <= maxWidth) lo = mid; else hi = mid - 1; }
            out.push(line.slice(0, lo)); line = line.slice(lo);
          }
        }
        if (line) out.push(line);
      }
      return out;
    };
    p.para = function (str, opts) {
      opts = opts || {};
      var size = opts.size || 8.6;
      var lead = opts.leading || size * 1.38;
      var font = opts.bold ? bold : reg;
      var x = opts.x == null ? M : opts.x;
      var maxW = opts.maxWidth || (p.PW - M - x);
      var lines = p.wrap(str, font, size, maxW);
      for (var i = 0; i < lines.length; i++) {
        p.ensure(lead + 4);
        if (lines[i]) p.page.drawText(lines[i], { x: x, y: p.y - size, size: size, font: font, color: opts.color || colors.ink });
        p.y -= lead;
      }
      if (opts.gap) p.y -= opts.gap;
      return lines.length;
    };
    p.rule = function (y, color) {
      p.page.drawLine({ start: { x: M, y: y }, end: { x: PW - M, y: y }, thickness: 0.7, color: color || colors.light });
    };
    p.newPage();
    return p;
  }

  function drawFooters(PDFLib, p, doc, footerLeft) {
    var pages = doc.getPages();
    var total = pages.length;
    var brand = activeBrand();
    var brandFooter = brand.footer ? pdfSafe(brand.footer).slice(0, 140) : "";
    for (var i = 0; i < total; i++) {
      var pg = pages[i];
      pg.drawLine({ start: { x: p.M, y: 34 }, end: { x: p.PW - p.M, y: 34 }, thickness: 0.5, color: p.colors.light });
      if (brandFooter) {
        var fsz = 7.4;
        if (p.reg.widthOfTextAtSize(brandFooter, fsz) > p.contentW) fsz = 6.4;
        if (p.reg.widthOfTextAtSize(brandFooter, fsz) <= p.contentW) {
          var fw = p.reg.widthOfTextAtSize(brandFooter, fsz);
          pg.drawText(brandFooter, { x: p.M + (p.contentW - fw) / 2, y: 46, size: fsz, font: p.reg, color: p.colors.slate });
        }
      }
      var left = pdfSafe(footerLeft + " \u00B7 Not legal or medical billing advice.");
      if (p.reg.widthOfTextAtSize(left, 6.6) > p.contentW - 60) {
        left = pdfSafe(footerLeft);
      }
      pg.drawText(left, { x: p.M, y: 24, size: 6.6, font: p.reg, color: p.colors.gray });
      var pgLabel = "Page " + (i + 1) + " of " + total;
      var w = p.reg.widthOfTextAtSize(pgLabel, 6.6);
      pg.drawText(pgLabel, { x: p.PW - p.M - w, y: 24, size: 6.6, font: p.reg, color: p.colors.gray });
    }
  }

  function drawInfoBox(p, x, yTop, w, h, label, lines) {
    p.page.drawRectangle({ x: x, y: yTop - h, width: w, height: h, borderColor: p.colors.light, borderWidth: 0.8 });
    var cy = yTop - 11;
    p.text(label.toUpperCase(), x + 8, cy, { bold: true, size: 6.4, color: p.colors.gray });
    cy -= 12;
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (!ln) continue;
      var txt = String(ln.text == null ? ln : ln.text);
      var size = ln.size || (i === 0 ? 9.2 : 7.8);
      var isBold = ln.bold != null ? ln.bold : i === 0;
      var color = ln.color || (i === 0 ? p.colors.ink : p.colors.slate);
      var maxW = w - 16;
      var font = isBold ? p.bold : p.reg;
      var wrapped = p.wrap(txt, font, size, maxW);
      for (var k = 0; k < wrapped.length && cy > yTop - h + 6; k++) {
        p.page.drawText(wrapped[k], { x: x + 8, y: cy - size + 1, size: size, font: font, color: color });
        cy -= size * 1.22;
      }
      cy -= 1.5;
    }
  }

  async function buildSuperbillPdf() {
    var PDFLib = window.PDFLib;
    var doc = await PDFLib.PDFDocument.create();
    var reg = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    var bold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
    var p = makePainter(PDFLib, doc, reg, bold);
    var C = p.colors;
    var prov = state.provider, sb = state.superbill, c = sb.client;
    var tot = computeSuperbill();
    var sbBrand = activeBrand();
    var sbLogo = sbBrand.logo ? await embedLogoImage(doc, sbBrand.logo) : null;
    var practice = String(prov.practice || "").trim() || String(prov.name || "").trim() || "Practice";
    var nameLine = [String(prov.name || "").trim() || "Provider name", String(prov.credentials || "").trim()].filter(Boolean).join(", ");
    var addr = providerAddressLines(prov), ids = providerIdLine(prov), contact = providerContactLine(prov);

    // --- header
    var leftX = p.M, rightX = p.PW - p.M;
    var topY = p.y;
    var sbLogoShift = 0;
    if (sbLogo) {
      var slsc = Math.min(120 / (sbLogo.width || 200), 26 / (sbLogo.height || 60));
      var slw = (sbLogo.width || 200) * slsc, slh = (sbLogo.height || 60) * slsc;
      p.page.drawImage(sbLogo, { x: leftX, y: topY - slh + 2, width: slw, height: slh });
      sbLogoShift = slh + 6;
    }
    p.text(practice, leftX, topY - 15 - sbLogoShift, { bold: true, size: 15, color: C.ink });
    var ly = topY - 30 - sbLogoShift;
    p.text(nameLine, leftX, ly, { size: 9.4, color: C.ink, bold: false });
    ly -= 12;
    addr.forEach(function (l) { p.text(l, leftX, ly, { size: 7.8, color: C.slate }); ly -= 10.4; });
    if (ids) { p.wrap(ids, reg, 7.6, 330).forEach(function (l) { p.text(l, leftX, ly, { size: 7.6, color: C.slate }); ly -= 10; }); }
    if (contact) { p.wrap(contact, reg, 7.6, 330).forEach(function (l) { p.text(l, leftX, ly, { size: 7.6, color: C.slate }); ly -= 10; }); }

    p.textRight("SUPERBILL", rightX, topY - 19, { bold: true, size: 22, color: C.accent });
    p.textRight("Statement for insurance reimbursement", rightX, topY - 31, { size: 7, color: C.gray });
    var dates = sb.sessions.map(function (s) { return s.dos; }).filter(validISODate).sort();
    var period = dates.length ? (fmtDate(dates[0]) + " - " + fmtDate(dates[dates.length - 1])) : "-";
    var metaY = topY - 48;
    [["Statement #", sb.number || "-"], ["Statement date", fmtDate(sb.date)], ["Service period", period]].forEach(function (row) {
      p.textRight(row[0], rightX - 110, metaY, { size: 7.4, color: C.gray });
      p.textRight(row[1], rightX, metaY, { size: 7.6, color: C.ink, bold: true });
      metaY -= 10.5;
    });

    p.y = Math.min(ly, metaY) - 8;
    p.ensure(66);

    // --- client / insurance boxes
    var boxY = p.y;
    var gap = 12;
    var bw = (p.contentW - gap) / 2;
    drawInfoBox(p, p.M, boxY, bw, 58, "Client", [
      { text: c.name || "Client name", size: 9.4, bold: true },
      { text: "DOB: " + (c.dob ? fmtDate(c.dob) : "-"), size: 7.8 },
      { text: c.address || "Address: -", size: 7.2, color: C.gray }
    ]);
    drawInfoBox(p, p.M + bw + gap, boxY, bw, 58, "Insurance", [
      { text: c.carrier || "Carrier", size: 9.4, bold: true },
      { text: "Member ID: " + (c.memberId || "-"), size: 7.8 },
      { text: "Group #: " + (c.groupNo || "-"), size: 7.8 }
    ]);
    p.y = boxY - 58 - 14;

    // --- table
    var colW = [56, 176, 58, 54, 64, 58, 66]; // sum 532
    var headers = ["DATE", "CPT / SERVICE", "MOD \u00B7 POS", "ICD-10", "CHARGE", "PAID", "BALANCE"];
    var aligns = ["L", "L", "L", "L", "R", "R", "R"];
    function drawTableHeader() {
      p.ensure(30);
      var hh = 17;
      p.page.drawRectangle({ x: p.M, y: p.y - hh, width: p.contentW, height: hh, color: C.accent });
      var x = p.M;
      for (var i = 0; i < headers.length; i++) {
        var hx = aligns[i] === "R" ? x + colW[i] - 4 - p.reg.widthOfTextAtSize(headers[i], 6.6) : x + 4;
        p.page.drawText(headers[i], { x: hx, y: p.y - 11.2, size: 6.6, font: bold, color: C.white });
        x += colW[i];
      }
      p.y -= hh;
    }
    drawTableHeader();
    if (!tot.rows.length) {
      p.ensure(20);
      p.page.drawRectangle({ x: p.M, y: p.y - 16, width: p.contentW, height: 16, color: C.stripe });
      p.text("No sessions added yet", p.M + 4, p.y - 11, { size: 7.8, color: C.gray });
      p.y -= 16;
    }
    tot.rows.forEach(function (r, idx) {
      var s = r.s;
      var info = cptInfo(s.cpt);
      var cpt = String(s.cpt || "").trim() || "-";
      var serviceLeft = info ? (cpt + "  " + info.label) : cpt;
      var serviceLines = p.wrap(serviceLeft, reg, 7.6, colW[1] - 8);
      var rowH = Math.max(17, serviceLines.length * 9.4 + 7);
      if (p.y - rowH < p.M + 22) { p.newPage(); drawTableHeader(); }
      if (idx % 2 === 1) p.page.drawRectangle({ x: p.M, y: p.y - rowH, width: p.contentW, height: rowH, color: C.stripe });
      p.page.drawLine({ start: { x: p.M, y: p.y - rowH }, end: { x: p.PW - p.M, y: p.y - rowH }, thickness: 0.5, color: C.light });
      var x = p.M;
      // date
      p.page.drawText(pdfSafe(fmtDate(s.dos)), { x: x + 4, y: p.y - 11.5, size: 7.4, font: reg, color: C.ink });
      x += colW[0];
      // service
      for (var li = 0; li < serviceLines.length; li++) {
        p.page.drawText(serviceLines[li], { x: x + 4, y: p.y - 11.5 - li * 9.4, size: li === 0 ? 7.5 : 6.6, font: li === 0 ? bold : reg, color: li === 0 ? C.ink : C.gray });
      }
      x += colW[1];
      var modpos = (String(s.modifier || "").trim() || "-") + " / " + (String(s.pos || "").trim() || "-");
      p.page.drawText(pdfSafe(modpos), { x: x + 4, y: p.y - 11.5, size: 7.4, font: reg, color: C.ink });
      x += colW[2];
      p.page.drawText(pdfSafe(normCode(s.icd10) || "-"), { x: x + 4, y: p.y - 11.5, size: 7.4, font: reg, color: C.ink });
      x += colW[3];
      ["charge", "paid", "balance"].forEach(function (k, ki) {
        var val = fmtMoney(r[k]);
        var w = reg.widthOfTextAtSize(pdfSafe(val), 7.4);
        p.page.drawText(pdfSafe(val), { x: x + colW[4 + ki] - 4 - w, y: p.y - 11.5, size: 7.4, font: ki === 2 ? bold : reg, color: C.ink });
      });
      p.y -= rowH;
    });
    // total row
    p.ensure(22);
    p.page.drawRectangle({ x: p.M, y: p.y - 18, width: p.contentW, height: 18, color: PDFLib.rgb(0.945, 0.965, 0.975) });
    p.page.drawLine({ start: { x: p.M, y: p.y }, end: { x: p.PW - p.M, y: p.y }, thickness: 1.2, color: C.accent });
    p.text("TOTAL \u00B7 " + tot.sessions + " session" + (tot.sessions === 1 ? "" : "s"), p.M + 4, p.y - 12.4, { bold: true, size: 7.6 });
    var xT = p.M + colW[0] + colW[1] + colW[2] + colW[3];
    [fmtMoney(tot.charge), fmtMoney(tot.paid), fmtMoney(tot.balance)].forEach(function (val, ki) {
      var w = bold.widthOfTextAtSize(pdfSafe(val), 7.6);
      p.page.drawText(pdfSafe(val), { x: xT + colW[4 + ki] - 4 - w, y: p.y - 12.4, size: 7.6, font: bold, color: C.ink });
    });
    p.y -= 18 + 10;

    // --- totals summary (right) + diagnoses (left)
    var seenDx = [];
    sb.sessions.forEach(function (s) { var code = normCode(s.icd10); if (code && seenDx.indexOf(code) === -1) seenDx.push(code); });
    p.ensure(60);
    var dxTopY = p.y;
    p.text("DIAGNOSES (ICD-10-CM)", p.M + 4, p.y - 8, { bold: true, size: 6.6, color: C.gray });
    var dxY = p.y - 20;
    if (!seenDx.length) {
      p.text("No diagnosis codes added.", p.M + 4, dxY, { size: 7.6, color: C.gray });
      dxY -= 11;
    } else {
      seenDx.forEach(function (code) {
        var line = code + (dxInfo(code) ? "  -  " + dxInfo(code) : "");
        var lines = p.wrap(line, reg, 7.6, p.contentW - 190);
        lines.forEach(function (l) { p.page.drawText(l, { x: p.M + 4, y: dxY, size: 7.6, font: reg, color: C.ink }); dxY -= 10; });
      });
    }
    // totals block right
    var tw = 170, tx = p.PW - p.M - tw, ty = dxTopY;
    [["Total charges", fmtMoney(tot.charge)], ["Paid by client", fmtMoney(tot.paid)]].forEach(function (row) {
      p.textRight(row[0], tx + 60, ty - 8, { size: 7.6, color: C.gray });
      p.textRight(row[1], tx + tw, ty - 8, { size: 7.8, bold: true });
      ty -= 12;
    });
    p.page.drawRectangle({ x: tx, y: ty - 17, width: tw, height: 17, color: C.accent });
    p.text("Balance due", tx + 5, ty - 12, { size: 7.8, bold: true, color: C.white });
    p.textRight(fmtMoney(tot.balance), tx + tw - 5, ty - 12, { size: 9.2, bold: true, color: C.white });
    ty -= 24;
    p.y = Math.min(dxY, ty) - 4;

    // --- note
    p.ensure(34);
    p.para("This itemized statement is provided so the client can submit a claim to their health plan for out-of-network reimbursement. Attach receipts or payment records if the plan requests them.", { size: 7.8, color: C.slate, gap: 4 });
    p.para("Not legal or medical billing advice. Verify codes, payer requirements and No Surprises Act requirements independently.", { size: 6.9, color: C.gray });

    drawFooters(PDFLib, p, doc, "Superbill " + (sb.number || "") + " \u00B7 " + practice);
    doc.setTitle("Superbill " + (sb.number || ""));
    doc.setAuthor(String(prov.name || ""));
    doc.setSubject("Out-of-network superbill");
    doc.setCreator("SuperbillOrbit");
    doc.setProducer("SuperbillOrbit (pdf-lib)");
    doc.setCreationDate(new Date());
    doc.setModificationDate(new Date());
    return doc.save();
  }

  async function buildGfePdf() {
    var PDFLib = window.PDFLib;
    var doc = await PDFLib.PDFDocument.create();
    var reg = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    var bold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
    var p = makePainter(PDFLib, doc, reg, bold);
    var C = p.colors;
    var prov = state.provider, g = state.gfe, c = g.client;
    var tot = computeGfe();
    var gfeBrand = activeBrand();
    var gfeLogo = gfeBrand.logo ? await embedLogoImage(doc, gfeBrand.logo) : null;
    var practice = String(prov.practice || "").trim() || String(prov.name || "").trim() || "Practice";
    var nameLine = [String(prov.name || "").trim() || "Provider name", String(prov.credentials || "").trim()].filter(Boolean).join(", ");
    var addr = providerAddressLines(prov), ids = providerIdLine(prov), contact = providerContactLine(prov);
    var validThrough = g.issueDate && validISODate(g.issueDate) ? addMonthsISO(g.issueDate, num(g.validMonths) || 12) : "";

    // --- header
    var leftX = p.M, rightX = p.PW - p.M, topY = p.y;
    var gfeLogoShift = 0;
    if (gfeLogo) {
      var glsc = Math.min(120 / (gfeLogo.width || 200), 26 / (gfeLogo.height || 60));
      var glw = (gfeLogo.width || 200) * glsc, glh = (gfeLogo.height || 60) * glsc;
      p.page.drawImage(gfeLogo, { x: leftX, y: topY - glh + 2, width: glw, height: glh });
      gfeLogoShift = glh + 6;
    }
    p.text("GOOD FAITH ESTIMATE", leftX, topY - 17 - gfeLogoShift, { bold: true, size: 20, color: C.accent });
    p.text("For uninsured or self-pay individuals \u00B7 No Surprises Act", leftX, topY - 29 - gfeLogoShift, { size: 7.2, color: C.gray });
    p.textRight("GFE ID: " + (g.number || "-"), rightX, topY - 8, { size: 7.6, color: C.ink, bold: true });
    p.textRight("Issue date: " + fmtDate(g.issueDate), rightX, topY - 19, { size: 7.6, color: C.ink });
    p.textRight("Care start: " + fmtDate(g.startDate), rightX, topY - 30, { size: 7.6, color: C.ink });
    p.textRight("Valid through: " + (validThrough ? fmtDate(validThrough) : "-"), rightX, topY - 41, { size: 7.6, color: C.ink });
    p.y = topY - 48 - gfeLogoShift;

    // --- provider / client boxes
    p.ensure(70);
    var boxY = p.y;
    var gap = 12, bw = (p.contentW - gap) / 2;
    drawInfoBox(p, leftX, boxY, bw, 80, "Provider", [
      { text: nameLine, size: 9.2, bold: true },
      { text: practice, size: 7.6, color: C.slate },
      { text: addr.join(", ") || "-", size: 7.1, color: C.slate },
      { text: ids || "", size: 7.0, color: C.gray },
      { text: contact || "", size: 7.0, color: C.gray }
    ]);
    var dx = normCode(g.diagnosis);
    drawInfoBox(p, leftX + bw + gap, boxY, bw, 80, "Client", [
      { text: c.name || "Client name", size: 9.2, bold: true },
      { text: "DOB: " + (c.dob ? fmtDate(c.dob) : "-"), size: 7.6, color: C.slate },
      { text: c.email || "", size: 7.2, color: C.gray },
      { text: "Expected diagnosis: " + (dx ? (dx + (dxInfo(dx) ? " - " + dxInfo(dx) : "")) : "not provided"), size: 7.4, color: C.ink }
    ]);
    p.y = boxY - 80 - 14;

    // --- items table
    var colW = [182, 46, 92, 48, 72, 92]; // 532
    var headers = ["ITEM OR SERVICE", "CPT", "FREQUENCY", "SESSIONS", "UNIT", "TOTAL"];
    var aligns = ["L", "L", "L", "R", "R", "R"];
    function drawGfeHeader() {
      p.ensure(30);
      var hh = 17;
      p.page.drawRectangle({ x: p.M, y: p.y - hh, width: p.contentW, height: hh, color: C.accent });
      var x = p.M;
      for (var i = 0; i < headers.length; i++) {
        var hx = aligns[i] === "R" ? x + colW[i] - 4 - p.reg.widthOfTextAtSize(headers[i], 6.4) : x + 4;
        p.page.drawText(headers[i], { x: hx, y: p.y - 11.1, size: 6.4, font: bold, color: C.white });
        x += colW[i];
      }
      p.y -= hh;
    }
    drawGfeHeader();
    if (!tot.rows.length) {
      p.ensure(18);
      p.page.drawRectangle({ x: p.M, y: p.y - 16, width: p.contentW, height: 16, color: C.stripe });
      p.text("No services added yet", p.M + 4, p.y - 11, { size: 7.8, color: C.gray });
      p.y -= 16;
    }
    tot.rows.forEach(function (r, idx) {
      var it = r.it;
      var desc = p.wrap(String(it.description || "").trim() || "-", reg, 7.7, colW[0] - 8);
      var rowH = Math.max(17, desc.length * 9.5 + 7);
      if (p.y - rowH < p.M + 22) { p.newPage(); drawGfeHeader(); }
      if (idx % 2 === 1) p.page.drawRectangle({ x: p.M, y: p.y - rowH, width: p.contentW, height: rowH, color: C.stripe });
      p.page.drawLine({ start: { x: p.M, y: p.y - rowH }, end: { x: p.PW - p.M, y: p.y - rowH }, thickness: 0.5, color: C.light });
      var x = p.M;
      for (var li = 0; li < desc.length; li++) p.page.drawText(desc[li], { x: x + 4, y: p.y - 11.5 - li * 9.5, size: 7.7, font: reg, color: C.ink });
      x += colW[0];
      p.page.drawText(pdfSafe(String(it.cpt || "").trim() || "-"), { x: x + 4, y: p.y - 11.5, size: 7.4, font: reg, color: C.ink });
      x += colW[1];
      p.page.drawText(pdfSafe(r.freq.label), { x: x + 4, y: p.y - 11.5, size: 7.4, font: reg, color: C.ink });
      x += colW[2];
      var sessionsStr = String(r.sessions);
      p.page.drawText(pdfSafe(sessionsStr), { x: x + colW[3] - 4 - reg.widthOfTextAtSize(sessionsStr, 7.4), y: p.y - 11.5, size: 7.4, font: reg, color: C.ink });
      x += colW[3];
      var feeStr = fmtMoney(r.fee);
      p.page.drawText(pdfSafe(feeStr), { x: x + colW[4] - 4 - reg.widthOfTextAtSize(pdfSafe(feeStr), 7.4), y: p.y - 11.5, size: 7.4, font: reg, color: C.ink });
      x += colW[4];
      var lineStr = fmtMoney(r.total);
      p.page.drawText(pdfSafe(lineStr), { x: x + colW[5] - 4 - bold.widthOfTextAtSize(pdfSafe(lineStr), 7.4), y: p.y - 11.5, size: 7.4, font: bold, color: C.ink });
      p.y -= rowH;
    });
    p.y -= 12;

    // --- total box
    p.ensure(46);
    var boxH = 38;
    p.page.drawRectangle({ x: p.M, y: p.y - boxH, width: p.contentW, height: boxH, color: C.accentSoft, borderColor: C.accent, borderWidth: 1.2 });
    p.text("TOTAL EXPECTED COST", p.M + 12, p.y - 14, { bold: true, size: 7.4, color: C.accent });
    p.text("for the items and services listed above", p.M + 12, p.y - 26, { size: 6.9, color: C.gray });
    p.textRight(fmtMoney(tot.total), p.PW - p.M - 12, p.y - 24, { bold: true, size: 18, color: C.ink });
    p.y -= boxH + 10;

    // --- summary line
    p.ensure(14);
    var plan = tot.weeks > 0 ? ("about " + tot.weeks + " week" + (tot.weeks === 1 ? "" : "s") + " at the stated frequency") : "-";
    p.text("Expected sessions: " + tot.sessions + "   \u00B7   Average per session: " + fmtMoney(tot.avg) + "   \u00B7   Estimated plan length: " + plan, p.M + 2, p.y - 9, { size: 7.6, color: C.slate });
    p.y -= 22;

    if (String(g.note || "").trim()) {
      p.para("NOTES", { size: 6.6, bold: true, color: C.gray });
      p.para(String(g.note).trim(), { size: 7.8, color: C.ink, gap: 6 });
    }

    // --- required notice block
    p.ensure(84);
    var nTop = p.y;
    // The notice may span pages; we draw a heading and paragraphs individually with page breaks.
    p.text(D.GFE_NOTICE.title, p.M + 2, p.y - 10, { bold: true, size: 10.6, color: C.ink });
    p.y -= 18;
    D.GFE_NOTICE.paragraphs.forEach(function (t, i) {
      p.ensure(24);
      p.para((i + 1) + ".  " + t, { size: 8.4, color: C.ink, gap: 4 });
    });
    p.ensure(20);
    D.GFE_NOTICE.additional.forEach(function (t) {
      p.ensure(20);
      p.para("\u2022  " + t, { size: 7.9, color: C.slate, gap: 2.5 });
    });
    p.ensure(16);
    p.para(D.GFE_NOTICE.source, { size: 6.9, color: C.gray, gap: 2 });
    p.ensure(16);
    p.para("Not legal or medical billing advice or HIPAA compliance certification. Verify codes and No Surprises Act requirements independently.", { size: 6.9, color: C.gray });

    drawFooters(PDFLib, p, doc, "Good Faith Estimate " + (g.number || "") + " \u00B7 " + practice);
    doc.setTitle("Good Faith Estimate " + (g.number || ""));
    doc.setAuthor(String(prov.name || ""));
    doc.setSubject("No Surprises Act Good Faith Estimate");
    doc.setCreator("SuperbillOrbit");
    doc.setProducer("SuperbillOrbit (pdf-lib)");
    doc.setCreationDate(new Date());
    doc.setModificationDate(new Date());
    return doc.save();
  }

  async function downloadSuperbill() {
    var btn = $("#downloadSuperbillBtn");
    var old = btn ? btn.textContent : "";
    try {
      if (btn) { btn.disabled = true; btn.textContent = "Building PDF…"; }
      var bytes = await buildSuperbillPdf();
      var name = "superbill-" + safeName(state.superbill.number || todayISO()) + ".pdf";
      downloadBlob(new Blob([bytes], { type: "application/pdf" }), name);
      track("pdf_export", { kind: "superbill", pro: isPro() });
      toast("Superbill PDF downloaded: " + name);
    } catch (e) {
      console.error(e);
      toast("Could not build the PDF: " + (e && e.message ? e.message : "unknown error"), true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old || "Download Superbill PDF"; }
    }
  }
  async function downloadGfe() {
    var btn = $("#downloadGfeBtn");
    var old = btn ? btn.textContent : "";
    try {
      if (btn) { btn.disabled = true; btn.textContent = "Building PDF…"; }
      var bytes = await buildGfePdf();
      var name = "good-faith-estimate-" + safeName(state.gfe.number || todayISO()) + ".pdf";
      downloadBlob(new Blob([bytes], { type: "application/pdf" }), name);
      track("pdf_export", { kind: "gfe", pro: isPro() });
      toast("GFE PDF downloaded: " + name);
    } catch (e) {
      console.error(e);
      toast("Could not build the GFE PDF: " + (e && e.message ? e.message : "unknown error"), true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old || "Download GFE PDF"; }
    }
  }

  /* ------------------------------ Pro: profiles, logo/footer, batch ZIP ------------------------------ */
  function isPro() {
    return !!(window.SuperbillPro && window.SuperbillPro.isActive());
  }
  function readJson(key, fallback) {
    try { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; }
  }
  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }

  /* local ZIP writer (Store/Deflate) */
  var CRC_TABLE = null;
  function crcTable() {
    if (CRC_TABLE) return CRC_TABLE;
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    CRC_TABLE = table;
    return table;
  }
  function crc32(bytes) {
    var table = crcTable();
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 0xFF];
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function dosDateTime(d) {
    var time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((Math.floor(d.getSeconds() / 2)) & 31);
    var date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
    return { time: time, date: date };
  }
  async function deflateRaw(bytes) {
    if (typeof CompressionStream === "undefined" || typeof Response === "undefined") return null;
    try {
      var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (e) { return null; }
  }
  async function buildZip(entries) {
    var encoder = new TextEncoder();
    var stamp = dosDateTime(new Date());
    var parts = [], central = [], offset = 0;
    for (var i = 0; i < entries.length; i++) {
      var nameBytes = encoder.encode(entries[i].name);
      var raw = entries[i].data;
      var crc = crc32(raw);
      var method = 0, payload = raw;
      if (raw.length > 512) {
        var deflated = await deflateRaw(raw);
        if (deflated && deflated.length < raw.length) { method = 8; payload = deflated; }
      }
      var local = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, method, true); lv.setUint16(10, stamp.time, true); lv.setUint16(12, stamp.date, true);
      lv.setUint32(14, crc, true); lv.setUint32(18, payload.length, true); lv.setUint32(22, raw.length, true);
      lv.setUint16(26, nameBytes.length, true); lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      parts.push(local, payload);
      var cd = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, method, true); cv.setUint16(12, stamp.time, true); cv.setUint16(14, stamp.date, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, payload.length, true); cv.setUint32(24, raw.length, true);
      cv.setUint16(28, nameBytes.length, true); cv.setUint16(30, 0, true); cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true); cv.setUint16(36, 0, true); cv.setUint32(38, 0, true); cv.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);
      offset += local.length + payload.length;
    }
    var centralSize = 0;
    for (var j = 0; j < central.length; j++) centralSize += central[j].length;
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(4, 0, true); ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true); ev.setUint16(20, 0, true);
    var total = offset + centralSize + eocd.length;
    var out = new Uint8Array(total), pos = 0;
    for (var a = 0; a < parts.length; a++) { out.set(parts[a], pos); pos += parts[a].length; }
    for (var b = 0; b < central.length; b++) { out.set(central[b], pos); pos += central[b].length; }
    out.set(eocd, pos);
    return out;
  }

  /* brand (logo + custom footer) */
  function proBrand() {
    var b = readJson(PRO_BRAND_KEY, null);
    if (b && typeof b.logo === "string" && /^data:image\/(png|jpe?g);base64,/i.test(b.logo)) {
      return { logo: b.logo, w: Number(b.w) || 2, h: Number(b.h) || 1, footer: typeof b.footer === "string" ? b.footer : "" };
    }
    return { logo: "", w: 2, h: 1, footer: b && typeof b.footer === "string" ? b.footer : "" };
  }
  function activeBrand() {
    if (!isPro()) return { logo: "", w: 2, h: 1, footer: "" };
    return proBrand();
  }
  function dataUrlToBytes(dataUrl) {
    var m = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/.exec(String(dataUrl || ""));
    if (!m) return null;
    try {
      var bin = atob(m[1]);
      var out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch (e) { return null; }
  }
  async function embedLogoImage(pdfDoc, dataUrl) {
    var bytes = dataUrlToBytes(dataUrl);
    if (!bytes) return null;
    try {
      return /^data:image\/png/i.test(dataUrl) ? await pdfDoc.embedPng(bytes) : await pdfDoc.embedJpg(bytes);
    } catch (e) { return null; }
  }
  function brandHeaderHtml() {
    if (!isPro()) return "";
    var b = proBrand();
    return b.logo ? '<div class="pv-brand-logo"><img src="' + b.logo + '" alt="Clinic logo" /></div>' : "";
  }
  function brandFooterHtml() {
    if (!isPro()) return "";
    var b = proBrand();
    return b.footer ? '<div class="pv-brand-footer">' + esc(b.footer) + "</div>" : "";
  }
  function renderBrandPreview() {
    var img = $("#proLogoPreview");
    var hint = $("#proLogoHint");
    var fhint = $("#proFooterHint");
    var fi = $("#proFooterInput");
    var b = proBrand();
    if (img) {
      if (b.logo) { img.src = b.logo; img.hidden = false; } else { img.removeAttribute("src"); img.hidden = true; }
    }
    if (fi && document.activeElement !== fi) fi.value = isPro() ? (b.footer || "") : "";
    if (hint) {
      hint.textContent = !isPro()
        ? "Clinic logo and custom footer are part of Pro — activate a license to use them on your PDFs."
        : (b.logo ? "Clinic logo saved in this browser. It is drawn on the superbill and GFE PDFs." : "Upload a PNG or JPG logo (max 1 MB).");
    }
    if (fhint) {
      fhint.textContent = !isPro()
        ? "Free keeps the standard footer. Pro adds your clinic logo and custom footer line to PDFs."
        : (b.footer ? "Custom footer saved in this browser: \"" + b.footer + "\"" : "Add a custom footer line (e.g. clinic name, address, phone) and press Save footer.");
    }
  }
  function setProLogoFromFile(file) {
    if (!file) return;
    if (!isPro()) { toast("Clinic logo is a Pro feature. Activate a license to use it.", true); track("pro_gate_click", { feature: "logo" }); if (window.SuperbillPro) window.SuperbillPro.openModal(); return; }
    if (!/^image\/(png|jpeg)$/i.test(file.type) || file.size > 1024 * 1024) { toast("Use a PNG or JPG logo under 1 MB.", true); return; }
    var reader = new FileReader();
    reader.onload = function () {
      var dataUrl = String(reader.result || "");
      var tmp = new Image();
      tmp.onload = function () {
        var b = proBrand();
        writeJson(PRO_BRAND_KEY, { logo: dataUrl, w: tmp.naturalWidth || 2, h: tmp.naturalHeight || 1, footer: b.footer || "" });
        renderBrandPreview();
        renderPreview();
        toast("Clinic logo saved in this browser.");
      };
      tmp.onerror = function () { toast("Could not read that image.", true); };
      tmp.src = dataUrl;
    };
    reader.onerror = function () { toast("Could not read that image.", true); };
    reader.readAsDataURL(file);
  }
  function clearProLogo() {
    var b = proBrand();
    writeJson(PRO_BRAND_KEY, { logo: "", w: 2, h: 1, footer: b.footer || "" });
    renderBrandPreview();
    renderPreview();
    toast("Clinic logo removed.");
  }
  function saveProFooter() {
    if (!isPro()) { toast("Custom footer is a Pro feature. Activate a license to use it.", true); track("pro_gate_click", { feature: "custom_footer" }); if (window.SuperbillPro) window.SuperbillPro.openModal(); return; }
    var fi = $("#proFooterInput");
    var text = fi ? String(fi.value || "").trim().slice(0, 120) : "";
    var b = proBrand();
    writeJson(PRO_BRAND_KEY, { logo: b.logo, w: b.w, h: b.h, footer: text });
    renderBrandPreview();
    renderPreview();
    toast(text ? "Custom footer saved in this browser." : "Custom footer removed.");
  }

  /* provider profile library */
  function readProfiles() {
    var arr = readJson(PRO_PROFILES_KEY, []);
    return Array.isArray(arr) ? arr.filter(function (e) { return e && e.id && e.provider; }) : [];
  }
  function renderProfiles() {
    var host = $("#proProfileList");
    var list = readProfiles();
    if (host) {
      host.innerHTML = list.map(function (e) {
        return '<div class="pro-item" data-prof-id="' + esc(e.id) + '"><div><strong>' + esc(e.name || "Untitled profile") +
          '</strong><br><span class="hint">' + esc(String(e.provider && e.provider.name || "") + (e.provider && e.provider.practice ? " · " + e.provider.practice : "")) +
          '</span></div><div class="inline-actions"><button type="button" class="btn-secondary btn-sm" data-prof-load="' + esc(e.id) + '">Load</button>' +
          '<button type="button" class="btn-ghost btn-sm" data-prof-del="' + esc(e.id) + '">Delete</button></div></div>';
      }).join("");
    }
    var hint = $("#proProfileHint");
    if (hint) {
      hint.textContent = isPro()
        ? "Pro active — unlimited saved provider profiles (" + list.length + " saved)."
        : "Free saves 1 profile slot (" + list.length + " of 1 used). Pro unlocks unlimited profiles.";
    }
  }
  function saveProfileToLibrary() {
    var list = readProfiles();
    if (!isPro() && list.length >= 1) {
      toast("Free saves 1 profile slot. Unlock Pro for unlimited saved provider profiles.", true);
      track("pro_gate_click", { feature: "provider_profiles" });
      if (window.SuperbillPro) window.SuperbillPro.openModal();
      return;
    }
    if (!String(state.provider.name || "").trim()) { toast("Add the provider name before saving a profile to the library.", true); return; }
    var name = ($("#proProfileName") && $("#proProfileName").value || "").trim() || state.provider.name;
    list.unshift({ id: "pr" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name, savedAt: new Date().toISOString(), provider: JSON.parse(JSON.stringify(state.provider)) });
    if (list.length > 100) list = list.slice(0, 100);
    writeJson(PRO_PROFILES_KEY, list);
    if ($("#proProfileName")) $("#proProfileName").value = "";
    renderProfiles();
    toast("Provider profile saved to the library: " + name);
  }
  function loadProfileFromLibrary(id) {
    var list = readProfiles(), e = null;
    for (var i = 0; i < list.length; i++) { if (list[i].id === id) { e = list[i]; break; } }
    if (!e) return;
    var base = blankProvider();
    Object.keys(base).forEach(function (k) { if (typeof e.provider[k] === "string") base[k] = e.provider[k]; });
    state.provider = base;
    syncFormFromState();
    render();
    toast("Provider profile loaded: " + (e.name || "Untitled") + ".");
  }
  function deleteProfileFromLibrary(id) {
    var list = readProfiles().filter(function (e) { return e.id !== id; });
    writeJson(PRO_PROFILES_KEY, list);
    renderProfiles();
    toast("Saved provider profile removed from the library.");
  }

  /* monthly batch ZIP */
  function parseBatchText(text) {
    var rows = [];
    String(text || "").split(/\r?\n/).forEach(function (line) {
      var t = line.trim();
      if (!t || t.charAt(0) === "#") return;
      var parts = t.indexOf("|") >= 0 ? t.split("|") : (t.indexOf("\t") >= 0 ? t.split("\t") : t.split(","));
      parts = parts.map(function (x) { return String(x || "").trim(); });
      var client = parts[0] || "";
      var cpt = parts[2] || "";
      if (!client || !cpt) return;
      rows.push({ client: client, dos: parts[1] || todayISO(), cpt: cpt, icd10: parts[3] || "", charge: parts[4] || "", paid: parts[5] || "0" });
    });
    return rows;
  }
  async function buildBatchZip() {
    if (!isPro()) {
      toast("Monthly batch ZIP is a Pro feature. Activate a license to use it.", true);
      track("pro_gate_click", { feature: "batch_zip" });
      if (window.SuperbillPro) window.SuperbillPro.openModal();
      return;
    }
    var input = $("#proBatchInput");
    var rows = parseBatchText(input ? input.value : "");
    if (!rows.length) { toast("Add at least one line: Client name | Date | CPT | ICD-10 | Charge | Paid", true); return; }
    var groups = [], byName = {};
    rows.forEach(function (r) {
      var key = r.client.toLowerCase();
      if (!byName[key]) { byName[key] = { name: r.client, rows: [] }; groups.push(byName[key]); }
      byName[key].rows.push(r);
    });
    var btn = $("#proBatchZipBtn");
    if (btn) btn.disabled = true;
    var orig = state;
    try {
      var entries = [];
      var manifest = ["SuperbillOrbit monthly batch ZIP", "Generated: " + new Date().toISOString(), "Clients: " + groups.length, ""];
      for (var gi = 0; gi < groups.length; gi++) {
        var g = groups[gi];
        var b = blankState();
        b.provider = JSON.parse(JSON.stringify(orig.provider));
        b.superbill.number = (orig.superbill.number || "SB") + "-" + (gi + 1);
        b.superbill.date = todayISO();
        b.superbill.defaultFee = orig.superbill.defaultFee || "";
        b.superbill.client = { name: g.name, dob: "", address: "", memberId: "", carrier: "", groupNo: "" };
        b.superbill.sessions = g.rows.map(function (r, ri) {
          return { id: "b" + gi + "_" + ri, dos: r.dos, cpt: r.cpt, modifier: "", pos: "11", icd10: r.icd10, charge: r.charge, paid: r.paid || "0" };
        });
        state = b;
        var bytes = await buildSuperbillPdf();
        var fn = "superbill-" + safeName(g.name).toLowerCase() + ".pdf";
        entries.push({ name: fn, data: bytes });
        manifest.push("- " + g.name + " → " + fn + " (" + g.rows.length + " session" + (g.rows.length === 1 ? "" : "s") + ")");
      }
      manifest.push("", "Each superbill PDF was generated locally in the browser with the current provider profile.", "Client details are included in the PDFs — store the ZIP securely.");
      entries.push({ name: "batch-manifest.txt", data: new TextEncoder().encode(manifest.join("\n")) });
      var zipBytes = await buildZip(entries);
      downloadBlob(new Blob([zipBytes], { type: "application/zip" }), "superbillorbit-batch.zip");
      track("pdf_export", { kind: "batch_zip", pro: true });
      toast("Batch ZIP downloaded — " + groups.length + " client superbill" + (groups.length === 1 ? "" : "s") + ".");
    } catch (err) {
      console.error(err);
      toast("Could not build the batch ZIP: " + (err && err.message ? err.message : "unknown error"), true);
    } finally {
      state = orig;
      try { renderPreview(); } catch (e) { /* noop */ }
      if (btn) btn.disabled = false;
    }
  }
  function fillBatchExample() {
    var ta = $("#proBatchInput");
    if (!ta) return;
    var d = todayISO();
    ta.value = "Jordan Rivera | " + d + " | 90837 | F41.1 | 160 | 0\n" +
      "Jordan Rivera | " + d + " | 90834 | F41.1 | 140 | 40\n" +
      "Alex Kim | " + d + " | 90837 | F33.1 | 160 | 0";
  }

  function applyProFeatures() {
    renderProfiles();
    renderBrandPreview();
    renderPresets();
    renderPreview();
    var bh = $("#proBatchHint");
    if (bh) bh.textContent = isPro()
      ? "Pro active — one superbill PDF per client in one ZIP. One line per session: Client name | Date (YYYY-MM-DD) | CPT | ICD-10 | Charge | Paid."
      : "One line per session: Client name | Date (YYYY-MM-DD) | CPT | ICD-10 | Charge | Paid. Batch ZIP is part of Pro — the free tool keeps unlimited single superbill and GFE PDFs.";
  }

  /* ------------------------------ init ------------------------------ */
  function populateDataLists() {
    var cpt = $("#cptList");
    if (cpt) cpt.innerHTML = D.CPT_PRESETS.map(function (c) { return '<option value="' + esc(c.code) + '">' + esc(c.code + " — " + c.label) + "</option>"; }).join("");
    var icd = $("#icdList");
    if (icd) icd.innerHTML = Object.keys(D.ICD10_COMMON).map(function (k) { return '<option value="' + esc(k) + '">' + esc(D.ICD10_COMMON[k]) + "</option>"; }).join("");
    var mod = $("#modList");
    if (mod) mod.innerHTML = D.MODIFIER_SUGGESTIONS.map(function (m) { return '<option value="' + esc(m) + '"></option>'; }).join("");
    var lic = $("#licenseTypeList");
    if (lic) {
      var seen = [];
      Object.keys(D.STATE_LICENSES).forEach(function (k) { var l = D.STATE_LICENSES[k].lic; if (seen.indexOf(l) === -1) seen.push(l); });
      lic.innerHTML = seen.map(function (l) { return '<option value="' + esc(l) + '"></option>'; }).join("");
    }
    var stSel = $("#provLicenseState");
    if (stSel) {
      Object.keys(D.STATE_LICENSES).sort(function (a, b) { return D.STATE_LICENSES[a].name.localeCompare(D.STATE_LICENSES[b].name); }).forEach(function (code) {
        var o = document.createElement("option");
        o.value = code; o.textContent = D.STATE_LICENSES[code].name + " (" + code + ")";
        stSel.appendChild(o);
      });
    }
  }

  function setTab(tab) {
    ui.tab = tab === "gfe" ? "gfe" : "superbill";
    render();
  }

  function addSession(partial) {
    var base = { dos: todayISO(), cpt: "90837", pos: "11" };
    var firstDx = "";
    for (var i = 0; i < state.superbill.sessions.length; i++) { if (normCode(state.superbill.sessions[i].icd10)) { firstDx = normCode(state.superbill.sessions[i].icd10); break; } }
    base.icd10 = firstDx;
    base.charge = String(state.superbill.defaultFee == null ? "" : state.superbill.defaultFee);
    base.modifier = "";
    base.paid = "0";
    if (partial) for (var k in partial) base[k] = partial[k];
    state.superbill.sessions.push(emptySession(base));
    renderSessions();
    render();
  }
  function addGfeItem(partial) {
    var base = {
      description: "Individual psychotherapy — 60 minutes", cpt: "90837", sessions: "1",
      unitFee: String(state.superbill.defaultFee || state.gfe.items[0] && state.gfe.items[0].unitFee || ""), frequency: "weekly"
    };
    if (partial) for (var k in partial) base[k] = partial[k];
    state.gfe.items.push(emptyGfeItem(base));
    renderGfeItems();
    render();
  }

  function onRowInput(containerSel, rowSel, getList) {
    var box = $(containerSel);
    if (!box) return;
    function handler(e) {
      var el = e.target;
      if (!el || !el.getAttribute) return;
      var field = el.getAttribute("data-field");
      if (!field) return;
      var row = el.closest(rowSel);
      if (!row) return;
      var id = row.getAttribute("data-id");
      var list = getList();
      var item = null;
      for (var i = 0; i < list.length; i++) if (list[i].id === id) { item = list[i]; break; }
      if (!item) return;
      item[field] = el.value;
      render();
    }
    box.addEventListener("input", handler);
    box.addEventListener("change", handler);
  }

  function init() {
    populateDataLists();

    // initial state: sample data so the preview is populated; provider profile saved locally overrides.
    state = sampleState();
    var loadedProvider = loadSavedProvider();
    syncFormFromState();
    renderSessions();
    renderGfeItems();
    loadPresets();
    render();
    if (loadedProvider) toast("Saved provider profile loaded from this browser.");

    // simple field bindings
    BINDS.forEach(function (b) {
      var el = document.getElementById(b[0]);
      if (!el) return;
      var onEdit = function () { b[2](state, el.value); render(); };
      el.addEventListener("input", onEdit);
      el.addEventListener("change", onEdit);
    });
    var stSel = $("#provLicenseState");
    if (stSel) {
      stSel.addEventListener("change", function () {
        var prev = state.provider.state;
        var next = stSel.value;
        state.provider.state = next;
        var prevAuto = prev && D.STATE_LICENSES[prev] ? D.STATE_LICENSES[prev].lic : "";
        var nextAuto = next && D.STATE_LICENSES[next] ? D.STATE_LICENSES[next].lic : "";
        var lt = state.provider.licenseType;
        if (nextAuto && (!lt || lt === prevAuto || lt === nextAuto)) {
          state.provider.licenseType = nextAuto;
          var ltEl = $("#provLicenseType");
          if (ltEl) ltEl.value = nextAuto;
        }
        updateLicenseHint();
        render();
      });
    }

    // tabs
    $$(".doc-type-btn").forEach(function (b) {
      b.addEventListener("click", function () { setTab(b.getAttribute("data-tab")); });
    });

    // mobile edit/preview switch
    $$(".mobile-tab").forEach(function (b) {
      b.addEventListener("click", function () {
        var view = b.getAttribute("data-view");
        var ws = $("#workspace");
        if (ws) ws.setAttribute("data-view", view);
        $$(".mobile-tab").forEach(function (x) { x.classList.toggle("active", x === b); });
      });
    });

    // nav toggle
    var navToggle = $("#navToggle"), siteNav = $("#siteNav");
    if (navToggle && siteNav) {
      navToggle.addEventListener("click", function () {
        var open = siteNav.classList.toggle("open");
        navToggle.setAttribute("aria-expanded", open ? "true" : "false");
      });
    }

    // rows
    onRowInput("#sbSessions", ".session-row", function () { return state.superbill.sessions; });
    onRowInput("#gfeItems", ".gfe-row", function () { return state.gfe.items; });

    // row actions (delegated)
    var sbBox = $("#sbSessions");
    if (sbBox) {
      sbBox.addEventListener("click", function (e) {
        var rm = e.target.closest ? e.target.closest(".row-remove") : null;
        var sp = e.target.closest ? e.target.closest(".row-save-preset") : null;
        var row = e.target.closest ? e.target.closest(".session-row") : null;
        if (!row) return;
        var id = row.getAttribute("data-id");
        var idx = -1;
        for (var i = 0; i < state.superbill.sessions.length; i++) if (state.superbill.sessions[i].id === id) { idx = i; break; }
        if (idx === -1) return;
        if (rm) {
          state.superbill.sessions.splice(idx, 1);
          renderSessions();
          render();
        } else if (sp) {
          savePresetFrom(state.superbill.sessions[idx]);
        }
      });
    }
    var gBox = $("#gfeItems");
    if (gBox) {
      gBox.addEventListener("click", function (e) {
        var rm = e.target.closest ? e.target.closest(".row-remove") : null;
        var row = e.target.closest ? e.target.closest(".gfe-row") : null;
        if (!rm || !row) return;
        var id = row.getAttribute("data-id");
        for (var i = 0; i < state.gfe.items.length; i++) if (state.gfe.items[i].id === id) { state.gfe.items.splice(i, 1); break; }
        renderGfeItems();
        render();
      });
    }

    // add buttons
    $("#addSessionBtn").addEventListener("click", function () {
      addSession({});
      if (ui.tab !== "superbill") setTab("superbill");
    });
    $$("#sbQuickChips [data-add-cpt]").forEach(function (b) {
      b.addEventListener("click", function () {
        var code = b.getAttribute("data-add-cpt");
        var fee = state.superbill.defaultFee;
        var mod = "";
        addSession({ cpt: code, charge: fee == null ? "" : String(fee), modifier: mod });
      });
    });
    $("#addGfeItemBtn").addEventListener("click", function () { addGfeItem({}); });

    // preset chips
    var pc = $("#presetChips");
    if (pc) {
      pc.addEventListener("click", function (e) {
        var use = e.target.closest ? e.target.closest(".pc-use") : null;
        var del = e.target.closest ? e.target.closest(".pc-del") : null;
        if (del) {
          var di = Number(del.getAttribute("data-preset-del"));
          ui.presets.splice(di, 1);
          persistPresets();
          renderPresets();
          return;
        }
        if (use) {
          var i = Number(use.getAttribute("data-preset-index"));
          var p = ui.presets[i];
          if (p) {
            addSession({ cpt: p.cpt, modifier: p.modifier || "", pos: p.pos || "11", charge: p.charge == null ? "" : p.charge });
            if (ui.tab !== "superbill") setTab("superbill");
          }
        }
      });
    }

    // provider save / remove
    $("#saveProviderBtn").addEventListener("click", saveProvider);
    $("#clearProviderBtn").addEventListener("click", removeSavedProvider);

    // download / print
    $("#downloadSuperbillBtn").addEventListener("click", downloadSuperbill);
    $("#downloadGfeBtn").addEventListener("click", downloadGfe);
    $("#printBtn").addEventListener("click", function () { window.print(); });

    // backup / restore
    $("#backupBtn").addEventListener("click", backupJson);
    var restoreInput = $("#restoreInput");
    if (restoreInput) restoreInput.addEventListener("change", function () { restoreJson(restoreInput.files && restoreInput.files[0]); });

    // sample / reset
    $("#loadSampleBtn").addEventListener("click", function () {
      state = sampleState();
      syncFormFromState();
      renderSessions();
      renderGfeItems();
      render();
      toast("Sample data loaded. Replace it with your own details — nothing is uploaded.");
    });
    $("#resetAllBtn").addEventListener("click", function () {
      state = blankState();
      syncFormFromState();
      renderSessions();
      renderGfeItems();
      render();
      toast("All fields cleared. Any saved provider profile stays saved unless you remove it.");
    });

    // Pro: profile library, logo/footer, batch ZIP
    if ($("#proSaveProfileBtn")) $("#proSaveProfileBtn").addEventListener("click", saveProfileToLibrary);
    if ($("#proProfileList")) $("#proProfileList").addEventListener("click", function (e) {
      var t = e.target.closest ? e.target.closest("[data-prof-load],[data-prof-del]") : null;
      if (!t) return;
      if (t.getAttribute("data-prof-load")) loadProfileFromLibrary(t.getAttribute("data-prof-load"));
      else if (t.getAttribute("data-prof-del")) deleteProfileFromLibrary(t.getAttribute("data-prof-del"));
    });
    if ($("#proLogoBtn")) $("#proLogoBtn").addEventListener("click", function () {
      if (!isPro()) { toast("Clinic logo is a Pro feature. Activate a license to use it.", true); track("pro_gate_click", { feature: "logo" }); if (window.SuperbillPro) window.SuperbillPro.openModal(); return; }
      $("#proLogoInput").click();
    });
    if ($("#proLogoInput")) $("#proLogoInput").addEventListener("change", function (e) {
      var f = e.target.files && e.target.files[0];
      setProLogoFromFile(f);
      e.target.value = "";
    });
    if ($("#proLogoClearBtn")) $("#proLogoClearBtn").addEventListener("click", clearProLogo);
    if ($("#proFooterSaveBtn")) $("#proFooterSaveBtn").addEventListener("click", saveProFooter);
    if ($("#proBatchSampleBtn")) $("#proBatchSampleBtn").addEventListener("click", fillBatchExample);
    if ($("#proBatchZipBtn")) $("#proBatchZipBtn").addEventListener("click", buildBatchZip);

    window.__toast = toast;
    if (window.SuperbillPro) window.SuperbillPro.onChange(applyProFeatures);
    applyProFeatures();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
