// シフト Excel（.xlsx）読み取り — ブラウザ内で完結（ファイルはどこにも送らない）
// 対象：店舗ごとの月間シフト表（シート名 例「本6」「八6仮」「ﾓ草6月」）。各シートは週ブロックの縦積み。
//   週ブロック：日付行（B〜H列が日付シリアル）→ 曜日行 → イベント行 → スタッフ行 … → HELP行
//   1スタッフが2行（A列結合）の場合は、A列が空の下段を上段に結合する。
// 出力形式は従来の window.SHIFT_2026_06 と同じ：{ month, stores:[{ store, sheet, dates, events, help, staff:[{name,days,hours,cells}] }] }
(function (root) {
  "use strict";

  // ── 拠点（シート名の先頭）→ 表示名。長い接頭辞から順に照合する ──
  var STORE_PREFIXES = [
    ["ﾓ草", "モールプラザ草加店"],
    ["マ安", "マミーマート川口安行店"],
    ["ﾙｰﾄ", "ルート"],
    ["2号", "東川口2号店"],
    ["東Y", "東川口工場"],
    ["本", "本店"],
    ["新", "新田店"],
    ["草", "草加西口店"],
    ["蒲", "蒲生店"],
    ["伊", "西友蒲生伊原店"],
    ["東", "東川口店"],
    ["八", "八潮工場"],
  ];
  var STORE_ORDER = STORE_PREFIXES.map(function (p) { return p[1]; });
  var DISPLAY_ORDER = ["本店", "新田店", "草加西口店", "モールプラザ草加店", "蒲生店", "西友蒲生伊原店", "東川口店", "東川口2号店", "マミーマート川口安行店", "八潮工場", "東川口工場", "ルート"];

  var pad2 = function (n) { return (n < 10 ? "0" : "") + n; };
  var serialToISO = function (v, yearFix) {
    var d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return (d.getUTCFullYear() + (yearFix || 0)) + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
  };
  var isDateSerial = function (v) { return typeof v === "number" && v > 40000 && v < 80000; };

  var parseTime = function (str) {
    if (!str) return null;
    var m = /(\d{1,2})(?::(\d{2}))?\s*[-~～]\s*(?:(\d{1,2})(?::(\d{2}))?)?/.exec(str);
    if (!m) return null;
    var s = +m[1] + (m[2] ? +m[2] / 60 : 0);
    var e = m[3] != null ? (+m[3] + (m[4] ? +m[4] / 60 : 0)) : null;
    if (e != null && e <= s) e += 12;
    return { s: s, e: e, text: m[0].replace(/\s+/g, "").replace("～", "-") };
  };
  // 複数の時間帯（例「9-13・17-19」）は raw はそのまま、time は最初の開始〜最後の終了
  var parseTimeAll = function (str) {
    if (!str) return null;
    var re = /(\d{1,2})(?::(\d{2}))?\s*[-~～]\s*(?:(\d{1,2})(?::(\d{2}))?)?/g, m, list = [];
    while ((m = re.exec(str))) { var t = parseTime(m[0]); if (t) list.push(t); }
    if (!list.length) return null;
    if (list.length === 1) return list[0];
    var s = Math.min.apply(null, list.map(function (t) { return t.s; }));
    var ends = list.map(function (t) { return t.e; }).filter(function (e) { return e != null; });
    var e = ends.length ? Math.max.apply(null, ends) : null;
    var h = 0, open = false;
    list.forEach(function (t) { if (t.e == null) open = true; else h += t.e - t.s; });
    return { s: s, e: e, h: open ? null : h, text: list.map(function (t) { return t.text; }).join("・") };
  };

  var KANA_TAIL = /[\u30A0-\u30FF\uFF66-\uFF9F\u3099\u309A]+$/;
  var cleanName = function (x) {
    var s = String(x == null ? "" : x).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
    s = s.replace(/[ⓒ©Ⓒ㊥★☆◎○●]+$/, "").trim();
    var stripped = s.replace(KANA_TAIL, "").trim().replace(/[ⓒ©Ⓒ㊥★☆◎○●]+$/, "").trim();
    return stripped || s;
  };
  var MEMO_RE = /休憩|◆|●|[①-⑳]|目安|まで|以上|合計|小計|分$|^[0-9]|出勤日数|日付|曜日|シフト$/;
  var WEEKDAY_RE = /^[月火水木金土日]$/;

  // ── XML ──
  var decXml = function (s) {
    return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(+n); }).replace(/&amp;/g, "&");
  };
  var textOf = function (xml) { // ふりがな（rPh）は除く
    var out = "", re = /<t[^>]*>([\s\S]*?)<\/t>/g, m;
    xml = xml.replace(/<rPh[\s\S]*?<\/rPh>/g, "");
    while ((m = re.exec(xml))) out += m[1];
    return decXml(out);
  };

  // ── ZIP（中央ディレクトリを読み、deflate は inflateRaw で展開） ──
  var unzip = async function (buf, inflateRaw, want) {
    var u8 = new Uint8Array(buf), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    var eocd = u8.length - 22;
    while (eocd >= 0 && dv.getUint32(eocd, true) !== 0x06054b50) eocd--;
    if (eocd < 0) throw new Error("Excel（.xlsx）ファイルではありません");
    var n = dv.getUint16(eocd + 10, true), p = dv.getUint32(eocd + 16, true), files = {};
    var td = new TextDecoder("utf-8");
    for (var i = 0; i < n; i++) {
      var method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      var fl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
      var name = td.decode(u8.subarray(p + 46, p + 46 + fl));
      if (!want || want(name)) {
        var lfl = dv.getUint16(lo + 26, true), lel = dv.getUint16(lo + 28, true);
        var data = u8.subarray(lo + 30 + lfl + lel, lo + 30 + lfl + lel + csize);
        files[name] = { method: method, data: data };
      }
      p += 46 + fl + el + cl;
    }
    var get = async function (name) {
      var f = files[name];
      if (!f) return null;
      var raw = f.method === 8 ? await inflateRaw(f.data) : f.data;
      return td.decode(raw);
    };
    return { names: Object.keys(files), get: get };
  };

  var browserInflateRaw = async function (data) {
    var ds = new DecompressionStream("deflate-raw");
    var stream = new Blob([data]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  };

  // シート名 → { prefix, store, kari, variant, monthNum }
  var classifySheet = function (name) {
    var s = String(name).trim();
    for (var i = 0; i < STORE_PREFIXES.length; i++) {
      var pre = STORE_PREFIXES[i][0];
      if (s.indexOf(pre) !== 0) continue;
      var rest = s.slice(pre.length);
      var m = /^(\d{1,2})月?\s*(仮)?\s*(?:\((.+)\))?$/.exec(rest);
      if (!m) continue;
      return { prefix: pre, store: STORE_PREFIXES[i][1], monthNum: +m[1], kari: !!m[2], variant: m[3] || "" };
    }
    return null;
  };

  // ── ブック読み込み：対象シートの一覧（月は中身の日付から判定） ──
  var readWorkbook = async function (arrayBuffer, opts) {
    var inflateRaw = (opts && opts.inflateRaw) || browserInflateRaw;
    var zip = await unzip(arrayBuffer, inflateRaw, function (n) { return /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(n); });
    var wb = await zip.get("xl/workbook.xml");
    var rels = await zip.get("xl/_rels/workbook.xml.rels");
    var ssXml = (await zip.get("xl/sharedStrings.xml")) || "";
    var shared = [], m, re = /<si>([\s\S]*?)<\/si>/g;
    while ((m = re.exec(ssXml))) shared.push(textOf(m[1]));
    var relMap = {};
    (rels.match(/<Relationship [^>]*>/g) || []).forEach(function (r) {
      var id = (r.match(/Id="([^"]+)"/) || [])[1], t = (r.match(/Target="([^"]+)"/) || [])[1];
      if (id && t) relMap[id] = "xl/" + t.replace(/^\/?xl\//, "").replace(/^\//, "");
    });
    var sheets = [];
    (wb.match(/<sheet [^>]*>/g) || []).forEach(function (tag) {
      var name = decXml((tag.match(/name="([^"]*)"/) || [])[1] || "");
      var rid = (tag.match(/r:id="([^"]+)"/) || [])[1];
      var cls = classifySheet(name);
      if (!cls || !relMap[rid]) return;
      sheets.push({ name: name, path: relMap[rid], cls: cls });
    });

    var readSheet = async function (path) {
      var x = await zip.get(path);
      if (!x) return {};
      var cells = {}, re2 = /<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, c;
      while ((c = re2.exec(x))) {
        var t = (c[3].match(/t="(\w+)"/) || [])[1], body = c[4] || "";
        var v = body.match(/<v>([\s\S]*?)<\/v>/), val;
        if (t === "inlineStr") { var is = body.match(/<is>([\s\S]*?)<\/is>/); val = is ? textOf(is[1]) : null; }
        else if (!v) continue;
        else if (t === "s") val = shared[+v[1]];
        else if (t === "str" || t === "e") val = decXml(v[1]);
        else if (t === "b") val = v[1] === "1";
        else val = +v[1];
        if (val == null || val === "") continue;
        (cells[+c[2]] = cells[+c[2]] || {})[c[1]] = val;
      }
      var merges = [], mm, reM = /<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g;
      while ((mm = reM.exec(x))) merges.push({ c1: mm[1], r1: +mm[2], c2: mm[3], r2: +mm[4] });
      Object.defineProperty(cells, "_merges", { value: merges, enumerable: false });
      return cells;
    };

    // 各シートの月（最初の日付行）を判定
    for (var i = 0; i < sheets.length; i++) {
      var cells = await readSheet(sheets[i].path);
      sheets[i].cells = cells;
      var dm = detectMonth(cells);
      sheets[i].month = dm ? dm.month : null;
      sheets[i].yearFix = dm ? dm.yearFix : 0;
    }
    return { sheets: sheets.filter(function (s) { return s.month; }) };
  };

  var colIndex = function (col) { var n = 0; for (var i = 0; i < col.length; i++) n = n * 26 + (col.charCodeAt(i) - 64); return n; };
  // 日付行：A列が「日付」で日付が1つ以上（月末の週は2日だけのこともある）、または日付が3つ以上並ぶ行
  var dateCols = function (row) {
    var out = [];
    Object.keys(row || {}).forEach(function (k) { if (colIndex(k) >= 2 && isDateSerial(row[k])) out.push(k); });
    var labeled = /日付/.test(String((row || {}).A || ""));
    return (out.length >= 3 || (labeled && out.length >= 1)) ? out : null;
  };
  var titleMonth = function (cells) {
    var rows = Object.keys(cells).map(Number).sort(function (a, b) { return a - b; }).slice(0, 3), hit = null;
    rows.forEach(function (r) { Object.keys(cells[r]).forEach(function (k) {
      var m = /(\d{4})\s*年\s*(\d{1,2})\s*月/.exec(String(cells[r][k]));
      if (m && !hit) hit = m[1] + "-" + pad2(+m[2]);
    }); });
    return hit;
  };
  // 戻り値 { month, yearFix }
  var detectMonth = function (cells) {
    var counts = {};
    Object.keys(cells).forEach(function (r) {
      var cols = dateCols(cells[r]);
      if (!cols) return;
      cols.forEach(function (k) { var ym = serialToISO(cells[r][k]).slice(0, 7); counts[ym] = (counts[ym] || 0) + 1; });
    });
    var best = null;
    Object.keys(counts).forEach(function (ym) { if (!best || counts[ym] > counts[best]) best = ym; });
    if (!best) return null;
    var title = titleMonth(cells);
    if (title && title !== best && title.slice(5) === best.slice(5)) {
      return { month: title, yearFix: +title.slice(0, 4) - +best.slice(0, 4) };
    }
    return { month: best, yearFix: 0 };
  };

  // 月ごとの候補（拠点ごとに確定版＞仮版、同種が複数なら「最新」＞無印＞その他）
  var listMonths = function (book) {
    var by = {};
    book.sheets.forEach(function (s) {
      (by[s.month] = by[s.month] || []).push(s);
    });
    return Object.keys(by).sort().reverse().map(function (month) {
      var picks = {};
      by[month].forEach(function (s) {
        var cur = picks[s.cls.store];
        if (!cur || rank(s) > rank(cur)) picks[s.cls.store] = s;
      });
      var stores = DISPLAY_ORDER.filter(function (n) { return picks[n]; }).map(function (n) { return picks[n]; });
      return { month: month, sheets: stores, missing: DISPLAY_ORDER.filter(function (n) { return !picks[n]; }) };
    });
  };
  var rank = function (s) {
    var r = s.cls.kari ? 0 : 100;
    if (/最新/.test(s.cls.variant)) r += 10;
    else if (!s.cls.variant) r += 5;
    return r;
  };

  // ── 1シート → 1拠点 ──
  var parseStoreSheet = function (sheet, month) {
    var cells = sheet.cells, rows = Object.keys(cells).map(Number).sort(function (a, b) { return a - b; });
    var staffMap = {}, staffOrder = [], events = {}, help = {};
    var colDate = null, mode = null, cur = null;

    var addCell = function (st, date, raw) {
      var prev = st.cells[date];
      var text = prev ? (prev.raw + " " + raw) : raw;
      var time = parseTimeAll(text);
      st.cells[date] = { raw: text, time: time };
    };
    var addHelp = function (date, raw) {
      var t = parseTimeAll(raw);
      if (!t) return;
      var name = cleanName(String(raw).replace(/\d{1,2}(?::\d{2})?\s*[-~～][\s\S]*$/, "").trim());
      (help[date] = help[date] || []).push({ raw: raw, name: name, time: t });
    };

    rows.forEach(function (r) {
      var row = cells[r];
      var dc = dateCols(row);
      if (dc) { colDate = {}; dc.forEach(function (k) { colDate[k] = serialToISO(row[k], sheet.yearFix); }); mode = null; cur = null; return; }
      if (!colDate) return;
      var a = row.A == null ? "" : String(row.A).trim();
      var vals = Object.keys(colDate).map(function (k) { return row[k]; }).filter(function (v) { return v != null && v !== ""; });
      if (vals.length && vals.every(function (v) { return WEEKDAY_RE.test(String(v).trim()); })) return; // 曜日行
      if (/^[A-ZＡ-Ｚ]?\s*シフト$/.test(a)) { mode = null; cur = null; return; } // 工場の人数行
      if (/イベント/.test(a)) {
        mode = "event"; cur = null;
        var ev = {};
        Object.keys(colDate).forEach(function (k) { if (row[k] != null && String(row[k]).trim()) ev[k] = String(row[k]).trim(); });
        // 横に結合されたイベント（例 金〜日の「10%セール」）は結合範囲の全日に付ける
        (cells._merges || []).forEach(function (m) {
          if (m.r1 !== r || ev[m.c1] == null) return;
          Object.keys(colDate).forEach(function (k) { if (colIndex(k) > colIndex(m.c1) && colIndex(k) <= colIndex(m.c2)) ev[k] = ev[m.c1]; });
        });
        Object.keys(ev).forEach(function (k) { (events[colDate[k]] = events[colDate[k]] || []).push(ev[k]); });
        return;
      }
      if (/^HELP/i.test(a)) { mode = "help"; cur = null; }
      else if (!a) {
        if (mode !== "help" && mode !== "staff") return;
      } else if (MEMO_RE.test(a) || a.length > 14) { mode = null; cur = null; return; }
      else {
        mode = "staff";
        var name = cleanName(a);
        if (!staffMap[name]) { staffMap[name] = { name: name, days: 0, hours: 0, cells: {} }; staffOrder.push(name); }
        cur = staffMap[name];
      }
      Object.keys(colDate).forEach(function (k) {
        var v = row[k];
        if (v == null) return;
        if (typeof v === "number") return; // 人数・時間数などの数値は対象外
        var raw = String(v).replace(/[\r\n]+/g, " ").trim();
        if (!raw) return;
        if (mode === "help") addHelp(colDate[k], raw);
        else if (mode === "staff" && cur) addCell(cur, colDate[k], raw);
      });
    });

    // 当月以外の日付（前後月の週の端）を除く
    var inMonth = function (d) { return d.slice(0, 7) === month; };
    var staff = staffOrder.map(function (n) {
      var st = staffMap[n], c2 = {};
      Object.keys(st.cells).forEach(function (d) { if (inMonth(d)) c2[d] = st.cells[d]; });
      return { name: st.name, days: 0, hours: 0, cells: c2 };
    });
    var ev2 = {}, help2 = {};
    Object.keys(events).forEach(function (d) { if (inMonth(d)) ev2[d] = events[d]; });
    Object.keys(help).forEach(function (d) { if (inMonth(d)) help2[d] = help[d]; });
    return { store: sheet.cls.store, sheet: sheet.name, dates: [], events: ev2, help: help2, staff: staff };
  };

  var hoursOf = function (c) {
    if (!c || !c.time) return 0;
    if (c.time.h != null) return c.time.h;
    return c.time.e != null ? (c.time.e - c.time.s) : 0;
  };
  var recompute = function (data) {
    var all = {};
    data.stores.forEach(function (st) {
      var ds = {};
      st.staff.forEach(function (p) { Object.keys(p.cells).forEach(function (d) { ds[d] = 1; }); });
      Object.keys(st.help || {}).forEach(function (d) { ds[d] = 1; });
      Object.keys(st.events || {}).forEach(function (d) { ds[d] = 1; });
      st.dates = Object.keys(ds).sort();
      st.dates.forEach(function (d) { all[d] = 1; });
      st.staff.forEach(function (p) {
        var days = 0, hours = 0;
        st.dates.forEach(function (d) { var c = p.cells[d]; if (c && c.time) { days++; hours += hoursOf(c); } });
        p.days = days; p.hours = Math.round(hours * 4) / 4;
      });
    });
    data._allDates = Object.keys(all).sort();
    return data;
  };

  var buildMonth = function (monthEntry) {
    var data = { month: monthEntry.month, generated: new Date().toISOString(), stores: monthEntry.sheets.map(function (s) { return parseStoreSheet(s, monthEntry.month); }) };
    return recompute(data);
  };

  var summarize = function (data) {
    var names = {}, cells = 0;
    data.stores.forEach(function (s) { s.staff.forEach(function (p) { names[p.name] = 1; cells += Object.keys(p.cells).length; }); });
    return { stores: data.stores.length, people: Object.keys(names).length, cells: cells, days: (data._allDates || []).length };
  };

  var api = {
    readWorkbook: readWorkbook, listMonths: listMonths, buildMonth: buildMonth, recompute: recompute, summarize: summarize,
    parseTime: parseTime, parseTimeAll: parseTimeAll, cleanName: cleanName, classifySheet: classifySheet,
    STORE_ORDER: DISPLAY_ORDER,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.MiwaShiftXlsx = api;
})(typeof window !== "undefined" ? window : null);
