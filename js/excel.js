// Reading the Excel files people upload.
// Pure functions: they take rows (array of arrays) from SheetJS and
// return clean records, so the same code runs in the browser and in tests.

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Accepted column headings, compared without spaces/brackets/capitals.
export const COLUMNS = {
  sales: {
    date:   ['date', 'billdate', 'saledate', 'invoicedate'],
    time:   ['saledatetime', 'billdatetime', 'saletime', 'billtime', 'invoicetime', 'datetime', 'time'],
    bill:   ['billno', 'billnumber', 'invoiceno', 'invoicenumber', 'billnum'],
    mobile: ['mobileno', 'mobile', 'mobilenumber', 'phone', 'phoneno', 'customermobile'],
    name:   ['medicinesname', 'medicinename', 'itemname', 'productname', 'medicine'],
    pack:   ['packsize', 'pack'],
    qty:    ['totalquantitystrip', 'totalquantity', 'quantity', 'qty', 'qtystrip'],
    // new software: "Item Amount" is the line value; its "Total Invoice Amount" is the whole bill, repeated on every line
    amount: ['itemamount', 'lineamount', 'netitemamount', 'totalinvoiceamount', 'invoiceamount', 'amount', 'netamount'],
    status: ['orderstatus', 'billstatus', 'invoicestatus', 'status'],
    store:  ['storedarkstore', 'store', 'storename', 'darkstore', 'branch'],
    sku:    ['itemcodeskuid', 'itemcode', 'skuid', 'sku', 'productcode'],
    loose:  ['quantityloose', 'qtyloose', 'looseqty', 'loosequantity'],
  },
  inventory: {   // Rio inventory export: Product, Pack size, Catalog ID, SKU ID, Status, Sellable qty …
    name: ['product', 'productname', 'medicinename', 'medicinesname', 'itemname', 'medicine'],
    pack: ['packsize', 'pack'],
    qty:  ['sellableqty', 'sellablequantity', 'qty', 'quantity', 'stock'],
  },
  stock: {
    name:  ['medicinesname', 'medicinename', 'itemname', 'productname', 'medicine'],
    pack:  ['packsize', 'pack'],
    loose: ['stockinloose', 'currentstockloose', 'loosestock', 'stockloose', 'closingstockloose',
            'loose', 'currentstock', 'stock'],
  },
  purchase: {
    date:   ['date', 'billdate', 'invoicedate', 'purchasedate'],
    bill:   ['billno', 'invoiceno', 'billnumber', 'invoicenumber', 'challanno'],
    dist:   ['distributorname', 'distributor', 'suppliername', 'supplier', 'partyname', 'party'],
    name:   ['medicinename', 'medicinesname', 'itemname', 'productname', 'medicine'],
    pack:   ['packsize', 'pack'],
    amount: ['invamount', 'invoiceamount', 'totalinvoiceamount', 'amount', 'netamount'],
    qty:    ['qty', 'quantity', 'totalquantity', 'qtystrip'],
    // optional: when the goods arrived (from the purchase register) — used for Turn Around Time
    arrival: ['arrivaltime', 'arrivaldatetime', 'arrivedat', 'entrytime', 'entrydatetime', 'receivedtime', 'receiveddatetime',
              'receivedat', 'inwardtime', 'inwarddatetime', 'grntime', 'grndatetime', 'grndateandtime', 'grndatetimestamp', 'deliverytime', 'deliverydatetime'],
    grnDate: ['grndate', 'inwarddate', 'arrivaldate', 'receiveddate', 'entrydate'],
  },
  details: {
    name:         ['medicinename', 'medicinesname', 'itemname', 'productname', 'medicine'],
    pack:         ['packsize', 'pack'],
    category:     ['category', 'shopbycategory', 'medicinecategory'],
    ailment:      ['typeofailment', 'ailment', 'ailmenttype', 'therapeuticailmenttype', 'therapeutictype'],
    brand:        ['brandname', 'brand'],
    manufacturer: ['manufacturer', 'manufacturername', 'companyname', 'company'],
    chronic:      ['chronic', 'type', 'chronicacute'],
  },
  // purchase return report (quantity in LOOSE units, e.g. tablets)
  returns: {
    date: ['date', 'returndate', 'challandate'],
    ref:  ['referenceno', 'refno', 'reference', 'returnno', 'challanno', 'returnchallanno', 'debitnoteno'],
    dist: ['distributor', 'distributorname', 'supplier', 'suppliername', 'party', 'partyname'],
    name: ['medicinesname', 'medicinename', 'itemname', 'productname', 'medicine'],
    pack: ['packsize', 'pack'],
    qty:  ['totalquantity', 'quantity', 'qty', 'returnqty', 'totalqty', 'qtyloose', 'looseqty'],
  },
  // Admin's own order sheet
  bounce: {
    name: ['medicinename', 'medicinesname', 'itemname', 'productname', 'medicine', 'bouncemedicine', 'bounceitem', 'item'],
    pack: ['packsize', 'pack'],
    qty:  ['qty', 'quantity', 'qtystrip', 'qtystrips', 'bounceqty', 'demandqty', 'requiredqty'],
    date: ['date', 'bouncedate', 'billdate', 'enquirydate'],
    cust: ['customername', 'customer', 'patientname', 'patient', 'mobileno', 'mobile', 'customermobile'],
    note: ['note', 'notes', 'remark', 'remarks', 'comment', 'comments'],
  },
  adminorder: {
    name: ['medicinename', 'medicinesname', 'itemname', 'productname', 'medicine'],
    pack: ['packsize', 'pack'],
    qty:  ['qtytoorder', 'qtytobeordered', 'qty', 'qtystrips', 'qtystrip', 'quantity', 'orderqty', 'orderquantity', 'ordqty', 'order'],
    tag:  ['tag', 'tags', 'priority', 'type', 'ordertype'],
    // optional figures from Admin's sheet — used where the app has none (e.g. first-time medicines)
    closing: ['closingstockstrip', 'closingstockstrips', 'closingstrip', 'closingstrips', 'closingqty', 'closingstock', 'closing', 'stockstrip', 'stock'],
    min:  ['min', 'minstock'],
    max:  ['max', 'maxstock'],
    s7:   ['7dayssale', '7daysale', '7dayssales', 'sale7days', 'sold7days', 'last7dayssale', 'last7dayssales'],
    s15:  ['15dayssale', '15daysale', '15dayssales', 'sale15days', 'sold15days', 'last15dayssale', 'last15dayssales'],
    s30:  ['30dayssale', '30daysale', '30dayssales', 'sale30days', 'sold30days', 'last30dayssale', 'last30dayssales'],
    mt:   ['medtype', 'medicinetype', 'movement', 'movementtype'],   // Fast / Average / Slow (Regular) / Rare …
    dist: ['distributorsuggested', 'suggesteddistributor', 'distributor', 'distributorname', 'supplier', 'suppliername', 'party', 'partyname'],
    note: ['note', 'notes', 'remark', 'remarks', 'scheme', 'offer'],
  },
  dupes: {
    name:     ['itemname', 'medicinesname', 'medicinename', 'productname'],
    pack:     ['packsize', 'pack'],
    decision: ['decision', 'status', 'action'],
  },
  items: {
    name:  ['itemname', 'medicinesname', 'medicinename', 'productname', 'medicine'],
    pack:  ['packsize', 'pack'],
    loose: ['qtyinloose', 'looseperstrip', 'qtyloose', 'looseqty', 'loose'],
  },
};

const REQUIRED = {
  sales: ['date', 'bill', 'name', 'pack', 'qty'],
  stock: ['name', 'pack', 'loose'],
  inventory: ['name', 'pack', 'qty'],
  items: ['name', 'pack', 'loose'],
  purchase: ['date', 'bill', 'dist', 'name', 'pack', 'qty'],
  dupes: ['name', 'pack', 'decision'],
  adminorder: ['name', 'pack', 'qty'],
  bounce: ['name'],
  returns: ['date', 'ref', 'dist', 'name', 'pack', 'qty'],
  details: ['name', 'pack'],
};
// besides the required columns, a sheet must have at least one of these
const ANY_OF = { details: ['category', 'ailment', 'brand', 'manufacturer', 'chronic'] };

// Some exports have a title block above the real headings (row 7 in the
// daily report), so look through the first 25 rows for the heading row.
export function findColumns(rows, kind) {
  const spec = COLUMNS[kind];
  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const cells = (rows[r] || []).map(norm);
    const map = {};
    for (const [field, aliases] of Object.entries(spec)) {
      // aliases are in priority order; the first matching column wins
      for (const a of aliases) {
        const idx = cells.indexOf(a);
        if (idx !== -1) { map[field] = idx; break; }
      }
    }
    if (REQUIRED[kind].every((f) => f in map) && (!ANY_OF[kind] || ANY_OF[kind].some((f) => f in map))) return { headerRow: r, map };
  }
  const want = REQUIRED[kind].map((f) => spec[f][0]).join(', ');
  throw new Error(`Could not find the column headings. The file needs columns like: ${want}.`);
}

const pad = (n) => String(n).padStart(2, '0');

// Excel stores some dates as numbers (days since 1900) and, in the same
// column, others as text like "08/04/2026". Text is always day first.
export function toISODate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date && !isNaN(v)) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  if (typeof v === 'number' && isFinite(v)) {
    if (v < 20000 || v > 80000) return null; // not a plausible date serial
    const ms = Math.round((Math.floor(v) - 25569) * 86400000);
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
  if (m) {
    let [, d, mo, y] = m.map(Number);
    if (y < 100) y += 2000;
    return valid(y, mo, d);
  }
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  m = s.match(/^(\d{1,2})[\s\-]([A-Za-z]{3})[A-Za-z]*[\s\-,]+(\d{4})/);
  if (m && months[m[2].toLowerCase()]) return valid(+m[3], months[m[2].toLowerCase()], +m[1]);
  return null;
}

// Time of sale as 'HH:MM:SS'. Accepts an Excel date-time number
// (46001.6 = 2:24 PM), a time-only number (0.6), or text like
// "08/04/2026 00:33:24", "14:35" or "2:35 PM".
export function toTime(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date && !isNaN(v)) return `${pad(v.getHours())}:${pad(v.getMinutes())}:${pad(v.getSeconds())}`;
  if (typeof v === 'number' && isFinite(v)) {
    const frac = v - Math.floor(v);
    if (frac === 0 && v >= 1) return null; // a date with no time part
    const secs = Math.round(frac * 86400) % 86400;
    return `${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`;
  }
  const m = String(v).match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?/i);
  if (!m) return null;
  let h = +m[1];
  const mi = +m[2], se = +(m[3] || 0), ap = (m[4] || '').toLowerCase()[0];
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  if (h > 23 || mi > 59 || se > 59) return null;
  return `${pad(h)}:${pad(mi)}:${pad(se)}`;
}

function valid(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCDate() !== d) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

function toNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[,\s₹]/g, ''));
  return isFinite(n) ? n : null;
}

const text = (v) => (v === null || v === undefined ? '' : String(v).trim());

function cleanMobile(v) {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'number' ? String(Math.round(v)) : String(v);
  s = s.replace(/\D/g, '');
  if (s.length > 10 && (s.startsWith('91') || s.startsWith('0'))) s = s.slice(-10);
  return s;
}

// Skip the "-" totals line and fully blank lines.
const isJunk = (name) => name === '' || name === '-' || /^total/i.test(name);

// New software: "Shelcal 500 Tablet | For Bones, Joints …" -> "Shelcal 500 Tablet"
export function cleanName(n) {
  const t = String(n ?? '');
  return t.includes('|') ? t.split('|')[0].trim() : t.trim();
}

// New software pack wording -> the item master's style, plus loose units per strip:
// "strip of 10 tablets" -> "10 Tablet" (10), "tube of 25 gm Cream" -> "25 Gm" (1), "bottle of 100 ml Syrup" -> "100 Ml" (1)
const UNIT = { tablet: 'Tablet', tablets: 'Tablet', tab: 'Tablet', tabs: 'Tablet', capsule: 'Capsule', capsules: 'Capsule', cap: 'Capsule', caps: 'Capsule',
  ml: 'Ml', gm: 'Gm', g: 'Gm', gms: 'Gm', gram: 'Gm', grams: 'Gm', kg: 'Kg', mg: 'Mg', l: 'Ltr', ltr: 'Ltr', litre: 'Ltr', liter: 'Ltr' };
export function cleanPack(p) {
  const t = String(p ?? '').trim();
  const m = t.match(/^\s*([a-z]+)s?\s+of\s+([\d.]+)\s*([a-z]+)?/i);
  if (!m) return { pack: t, perStrip: null };
  const box = m[1].toLowerCase(), qty = Number(m[2]), u = (m[3] || '').toLowerCase();
  const rest = t.slice(m.index + m[0].length - (m[3] || '').length).toLowerCase();   // e.g. "chewable tablets"
  const unit = /\btab(let)?s?\b/.test(rest) ? 'Tablet' : /\bcap(sule)?s?\b/.test(rest) ? 'Capsule'
    : UNIT[u] || (u ? u[0].toUpperCase() + u.slice(1).replace(/s$/, '') : '');
  const countable = unit === 'Tablet' || unit === 'Capsule';
  return { pack: `${m[2]}${unit ? ' ' + unit : ''}`, perStrip: countable && ['strip', 'box', 'packet', 'pack', 'blister'].includes(box) ? qty : 1 };
}

// Rio inventory (whole area): name, pack, sellable qty in strips / packs
export function parseInventory(rows) {
  const { headerRow, map } = findColumns(rows, 'inventory');
  const out = [];
  let skipped = 0;
  for (let i = headerRow + 1; i < rows.length; i++) {
    const row = rows[i] || [];
    const n = cleanName(text(row[map.name]));
    if (isJunk(n)) { skipped++; continue; }
    out.push({ n, p: cleanPack(text(row[map.pack])).pack, q: Math.max(0, numOf(row[map.qty]) || 0) });
  }
  return { rows: out, skipped };
}

export function parseSales(rows) {
  const { headerRow, map } = findColumns(rows, 'sales');
  const out = [];
  const problems = [];
  let first = null, last = null, noMobile = 0, withTime = 0, cancelled = 0, cancelledAmt = 0, withSku = 0;
  const bills = new Set(), medicines = new Set(), days = new Map(), stores = new Map();

  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const n = text(row[map.name]);
    if (isJunk(n) && !row[map.bill]) continue;
    // cancelled bills are not sales
    if (map.status !== undefined && /cancel|void|reject/i.test(text(row[map.status]))) {
      cancelled++; cancelledAmt += toNumber(row[map.amount]) || 0;
      continue;
    }
    if (map.store !== undefined) { const st = text(row[map.store]); if (st) stores.set(st, (stores.get(st) || 0) + 1); }
    const d = toISODate(row[map.date]);
    const b = text(row[map.bill]);
    const cp = cleanPack(row[map.pack]);
    let q = toNumber(row[map.qty]);
    const loose = map.loose !== undefined ? toNumber(row[map.loose]) : null;
    if (q !== null && loose > 0) q = Math.round((q + loose / (cp.perStrip || 1)) * 100) / 100;
    // time from the Sale Date Time column; if there isn't one, from the Date cell itself
    const t = toTime(map.time !== undefined ? row[map.time] : row[map.date]);
    const rec = {
      d, b, n: cleanName(n), t,
      m: map.mobile !== undefined ? cleanMobile(row[map.mobile]) : '',
      p: cp.pack,
      q,
      a: map.amount !== undefined ? toNumber(row[map.amount]) : null,
    };
    if (map.sku !== undefined && text(row[map.sku])) { rec.k = text(row[map.sku]); withSku++; }
    if (cp.perStrip) rec.l = cp.perStrip;
    if (!d || !b || !n || q === null) {
      if (problems.length < 50) problems.push({ row: r + 1, why: !d ? 'date not readable' : !b ? 'no bill number' : !n ? 'no medicine name' : 'quantity not a number', value: row });
      else problems.length++;
      continue;
    }
    if (!rec.m) noMobile++;
    if (t) withTime++;
    out.push(rec);
    if (!first || d < first) first = d;
    if (!last || d > last) last = d;
    bills.add(d + '|' + b);
    medicines.add(norm(n) + '|' + norm(rec.p));
    days.set(d, (days.get(d) || 0) + 1);
  }
  return {
    rows: out,
    summary: {
      lines: out.length, bills: bills.size, medicines: medicines.size, days: days.size,
      firstDate: first, lastDate: last, noMobile, withTime, problems: problems.length,
      perDay: [...days.entries()].sort(),
      cancelled, cancelledAmt: Math.round(cancelledAmt * 100) / 100, withSku, stores: [...stores.entries()],
      amount: Math.round(out.reduce((t, x) => t + (x.a || 0), 0) * 100) / 100,
      newFormat: map.sku !== undefined || map.status !== undefined,
      amountColumn: map.amount === undefined ? null : rows[headerRow][map.amount],
    },
    problems: problems.slice(0, 50),
    headerRow,
  };
}

function parseThreeColumns(rows, kind, field) {
  const { headerRow, map } = findColumns(rows, kind);
  const out = [];
  const problems = [];
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const n = text(row[map.name]);
    if (isJunk(n)) continue;
    const l = toNumber(row[map.loose]);
    if (l === null || l < 0) {
      problems.push({ row: r + 1, why: `${field} missing or not a number`, value: row });
      continue;
    }
    out.push({ n: cleanName(n), p: cleanPack(text(row[map.pack])).pack, l });   // same tidy name / pack as the sales upload
  }
  return { rows: out, problems, headerRow };
}

export function parsePurchase(rows) {
  const { headerRow, map } = findColumns(rows, 'purchase');
  const out = [], problems = [];
  let first = null, last = null;
  const bills = new Set(), dists = new Set();
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const n = text(row[map.name]);
    if (isJunk(n) && !row[map.bill]) continue;
    const rec = {
      d: toISODate(row[map.date]), b: text(row[map.bill]), s: text(row[map.dist]).replace(/\s+/g, ' '),
      n: cleanName(n), p: cleanPack(text(row[map.pack])).pack, q: toNumber(row[map.qty]),
      a: map.amount !== undefined ? toNumber(row[map.amount]) : null,
    };
    // arrival time: a date+time, or just a time (then the bill date is used). Indian time.
    if (map.arrival !== undefined && rec.d) {
      const v = row[map.arrival], tm = toTime(v);
      const whole = typeof v === 'number' && Number.isInteger(v);   // a date with no time
      const day = typeof v === 'number' && v < 1 ? null : toISODate(v);   // time-only cells: use the GRN date, else the bill date
      const gd = map.grnDate !== undefined ? toISODate(row[map.grnDate]) : null;
      if (tm && !whole) rec.t = `${day && day >= '2000' ? day : gd || rec.d}T${tm}+05:30`;
    }
    if (!rec.d || !rec.b || !rec.s || !n || rec.q === null) {
      if (problems.length < 50) problems.push({ row: r + 1, why: !rec.d ? 'date not readable' : !rec.b ? 'no bill number' : !rec.s ? 'no distributor' : !n ? 'no medicine name' : 'quantity not a number', value: row });
      continue;
    }
    out.push(rec);
    if (!first || rec.d < first) first = rec.d;
    if (!last || rec.d > last) last = rec.d;
    bills.add(rec.s + '|' + rec.b); dists.add(rec.s.toLowerCase());
  }
  return { rows: out, problems, headerRow,
    summary: { lines: out.length, bills: bills.size, distributors: dists.size, firstDate: first, lastDate: last, problems: problems.length,
      withArrival: out.filter((x) => x.t).length } };
}

export function parseDetails(rows) {
  const { headerRow, map } = findColumns(rows, 'details');
  const out = [];
  const col = (row, f) => (map[f] === undefined ? '' : text(row[map[f]]));
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const n = text(row[map.name]);
    if (isJunk(n)) continue;
    const c = col(row, 'category'), a = col(row, 'ailment'), b = col(row, 'brand'), m = col(row, 'manufacturer'), ch = col(row, 'chronic');
    // "Both / General" in a Type column means not chronic
    out.push({ n, p: text(row[map.pack]), c: c === '0' ? '' : c, a: a === '0' ? '' : a, b: b === '0' ? '' : b, m: m === '0' ? '' : m,
      ch: /^chronic$/i.test(ch) ? 'yes' : /both|general|acute/i.test(ch) ? 'no' : ch });
  }
  const found = ['category', 'ailment', 'brand', 'manufacturer', 'chronic'].filter((f) => f in map);
  return { rows: out, problems: [], headerRow, found };
}

export function parseReturns(rows) {
  const { headerRow, map } = findColumns(rows, 'returns');
  const out = [], problems = [];
  let first = null, last = null;
  const refs = new Set(), dists = new Set();
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const n = text(row[map.name]);
    if (isJunk(n) || n === '-') continue;          // the "-" total line at the bottom
    const rec = { d: toISODate(row[map.date]), b: text(row[map.ref]), s: text(row[map.dist]).replace(/\s+/g, ' '),
                  n: cleanName(n), p: cleanPack(text(row[map.pack])).pack, q: toNumber(row[map.qty]) };
    if (!rec.d || !rec.b || !rec.s || rec.q === null || rec.q <= 0) {
      if (problems.length < 50) problems.push({ row: r + 1, why: !rec.d ? 'date missing' : !rec.b ? 'reference no. missing' : !rec.s ? 'distributor missing' : 'quantity missing or 0', value: row });
      continue;
    }
    out.push(rec);
    refs.add(rec.d + '|' + rec.b); dists.add(rec.s.toLowerCase());
    if (!first || rec.d < first) first = rec.d;
    if (!last || rec.d > last) last = rec.d;
  }
  return { rows: out, problems, headerRow,
    summary: { lines: out.length, refs: refs.size, distributors: dists.size, firstDate: first, lastDate: last, problems: problems.length } };
}

export function parseAdminOrder(rows) {
  const { headerRow, map } = findColumns(rows, 'adminorder');
  const out = [], problems = [];
  let skipped = 0;
  const col = (row, f) => (map[f] === undefined ? '' : text(row[map[f]]));
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const n = text(row[map.name]);
    if (isJunk(n)) continue;
    const q = toNumber(row[map.qty]);
    if (q === null || q <= 0) { skipped++; continue; }   // nothing to order on this line
    const num = (f) => (map[f] === undefined ? null : toNumber(row[map[f]]));
    const tg = col(row, 'tag');   // a "Type" column may hold other words (Ok, discontinue): only the four tags count
    out.push({ n: cleanName(n), p: cleanPack(text(row[map.pack])).pack, q, t: /^(urg|reg|rare)|dup/i.test(tg) ? tg : '', d: col(row, 'dist'), note: col(row, 'note'), mt: col(row, 'mt'),
      c: num('closing'), mn: num('min'), mx: num('max'), s7: num('s7'), s15: num('s15'), s30: num('s30') });
  }
  return { rows: out, problems, skipped, headerRow,
    found: ['tag', 'closing', 'min', 'max', 's7', 's15', 's30', 'mt', 'dist', 'note'].filter((f) => f in map) };
}

// Medicine bounce list (store did not have what a customer asked for): only the medicine name is required
export function parseBounce(rows) {
  const { headerRow, map } = findColumns(rows, 'bounce');
  const out = [], problems = [];
  const col = (row, f) => (map[f] === undefined ? '' : text(row[map[f]]));
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const n = text(row[map.name]);
    if (isJunk(n)) continue;
    const q = map.qty === undefined ? null : toNumber(row[map.qty]);
    const d = map.date === undefined ? null : toISODate(row[map.date]);
    out.push({ n: cleanName(n), p: cleanPack(col(row, 'pack')).pack, q, d, c: col(row, 'cust'), note: col(row, 'note') });
  }
  return { rows: out, problems, skipped: 0, headerRow, found: ['pack', 'qty', 'date', 'cust', 'note'].filter((f) => f in map) };
}

export function parseDupes(rows) {
  const { headerRow, map } = findColumns(rows, 'dupes');
  const out = [];
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const n = text(row[map.name]);
    if (isJunk(n)) continue;
    out.push({ n, p: text(row[map.pack]), x: text(row[map.decision]) });
  }
  return { rows: out, problems: [], headerRow };
}

export const parseStock = (rows) => parseThreeColumns(rows, 'stock', 'Stock in loose');
export const parseItemMaster = (rows) => parseThreeColumns(rows, 'items', 'Qty in Loose');

// Pick the sheet that actually holds the data (first sheet whose
// headings match), so multi-sheet workbooks work too.
export function pickSheet(XLSX, wb, kind) {
  const errors = [];
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false });
    try { findColumns(rows, kind); return { sheet: name, rows }; }
    catch (e) { errors.push(e.message); }
  }
  throw new Error(errors[0] || 'The file is empty.');
}

export function parseWorkbook(XLSX, data, kind) {
  const wb = XLSX.read(data, { type: 'array', cellDates: false, cellFormula: false, cellHTML: false, cellStyles: false });
  if (kind === 'mapfile') return { sheets: parseMappingSheets(XLSX, wb) };
  if (kind === 'distlist') {   // distributor lists: any layout, take the sheet with the most rows
    const all = wb.SheetNames.map((name) => ({ sheet: name, rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false }) }));
    const best = all.sort((a, b) => b.rows.length - a.rows.length)[0];
    if (!best || !best.rows.length) throw new Error('The file is empty.');
    return { sheet: best.sheet, ...parseDistList(best.rows) };
  }
  if (kind === 'rioarr') {   // Rio "Distributor Items" export (Arrangement app)
    const name = wb.SheetNames.find((n) => /distributor/i.test(n)) || wb.SheetNames[0];
    return { sheet: name, ...parseRioArrangement(XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false })) };
  }
  if (kind === 'adminorder') {   // one sheet per area: read every sheet that has the columns, the screen asks which
    const sheets = [];
    for (const name of wb.SheetNames) {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false });
      try { findColumns(rows, kind); } catch { continue; }
      sheets.push({ sheet: name, ...parseAdminOrder(rows) });
    }
    if (!sheets.length) pickSheet(XLSX, wb, kind);   // throws the usual "could not find the column headings"
    return { ...sheets[0], sheets };
  }
  const { sheet, rows } = pickSheet(XLSX, wb, kind);
  const parser = { sales: parseSales, stock: parseStock, items: parseItemMaster, purchase: parsePurchase, dupes: parseDupes, details: parseDetails, adminorder: parseAdminOrder, bounce: parseBounce, returns: parseReturns, inventory: parseInventory }[kind];
  return { sheet, ...parser(rows) };
}

// ---------------------------------------------------------------------
// Distributor lists (their stock report or their product / order form).
// Every distributor sends a different layout, so this reads what it can:
//   * a sheet with headings (Item name, Pack, Qty / Stock, Rate / Value …)
//   * a Marg "Order Form": one column, "NAME<spaces>PACK", company names
//     as heading lines in between, no stock
//   * a PDF stock report (see parseDistPdfLines)
// Result rows: { n: name, p: pack, c: company, q: stock qty or null, r: rate or null, k: their code }
// ---------------------------------------------------------------------
const MON3 = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
export function findListDate(text) {
  const s = String(text || '');
  let m = s.match(/(?:as\s+on|dated?|on)\s*:?\s*(\d{1,2})[\s\-\/.]([A-Za-z]{3})[A-Za-z]*[\s\-\/.,]+(\d{2,4})/i);
  if (m && MON3[m[2].toLowerCase()]) { let y = +m[3]; if (y < 100) y += 2000; return valid(y, MON3[m[2].toLowerCase()], +m[1]); }
  m = s.match(/(?:as\s+on|dated?|on)\s*:?\s*(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/i);
  if (m) { let y = +m[3]; if (y < 100) y += 2000; return valid(y, +m[2], +m[1]); }
  return null;
}
const DL_NAME = ['itemname', 'productname', 'medicinename', 'medicinesname', 'item', 'product', 'particulars', 'description', 'itemdescription', 'name'];
const DL_PACK = ['pack', 'packing', 'packsize', 'pck'];
const DL_QTY = ['qty', 'stock', 'closing', 'closingstock', 'closingqty', 'balance', 'balanceqty', 'quantity', 'clqty', 'currentstock', 'stockqty',
  'totalstock', 'totalqty', 'closingbalance', 'availableqty', 'avlqty', 'availablestock', 'freestock'];
const DL_RATE = ['rate', 'ptr', 'purchaserate', 'prate', 'netrate', 'price'];
const DL_VALUE = ['value', 'amount', 'subtotal', 'stockvalue', 'closingvalue', 'total'];
const DL_COMP = ['company', 'companyname', 'mfg', 'mfr', 'manufacturer', 'mfgname', 'brand'];
const DL_CODE = ['code', 'itemcode', 'productcode', 'icode'];
const DL_SCHEME = ['scheme', 'schemes', 'deal', 'offer', 'freescheme'];
const DL_MRP = ['mrp', 'mrprate'];
// "5+1", "5+1` 5+1", "10 + 1" → "5+1"
export const schemeOf = (v) => { const m = String(v ?? '').match(/(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)/); return m && Number(m[1]) > 0 && Number(m[2]) > 0 ? `${Number(m[1])}+${Number(m[2])}` : null; };
const numOf = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(String(v).replace(/,/g, '').trim()); return isFinite(n) ? n : null; };
const cleanListName = (s) => String(s ?? '').replace(/\s*\*\s*/g, ' ').replace(/\s+/g, ' ').trim();
const JUNK = /^(continued|cont\.*|sub\s*total|grand\s*total|page\s*:?|total\b|gstin|phone|e-?mail|order\s+form|closing\s+stock|item\s+name)/i;

export function parseDistList(rows, aoaStyles) {
  const text = rows.slice(0, 20).map((r) => (r || []).filter((x) => x != null).join(' ')).join('\n');
  const date = findListDate(text);
  // 1) a sheet with headings
  for (let h = 0; h < Math.min(rows.length, 30); h++) {
    const cells = (rows[h] || []).map(norm);
    const at = (al) => { for (const a of al) { const i = cells.indexOf(a); if (i !== -1) return i; } return -1; };
    const ni = at(DL_NAME);
    if (ni === -1) continue;
    const pi = at(DL_PACK), qi = at(DL_QTY), ri = at(DL_RATE), vi = at(DL_VALUE), ci = at(DL_COMP), ki = at(DL_CODE), si = at(DL_SCHEME), mi = at(DL_MRP);
    if (pi === -1 && qi === -1) continue;
    const out = []; let company = null, skipped = 0;
    for (const row of rows.slice(h + 1)) {
      const filled = (row || []).filter((x) => x !== null && x !== undefined && String(x).trim() !== '');
      let n = cleanListName(row?.[ni]);
      if (!n) { if (filled.length === 1 && !numOf(filled[0]) && !JUNK.test(String(filled[0]).trim())) company = cleanListName(filled[0]); continue; }   // company heading in another column
      if (norm(n) === cells[ni]) { if (out.length) company = out[out.length - 1].c; continue; }   // heading repeated on the next page: the page-top lines were not companies
      const q = qi !== -1 ? numOf(row[qi]) : null;
      let p = pi !== -1 ? String(row[pi] ?? '').trim() : '';
      if (pi === -1) {   // Marg prints "NAME          PACK" in one cell
        const m = String(row[ni]).trim().match(/^(.+?)\s{3,}(\S.*)$/);
        if (m) { n = cleanListName(m[1]); p = m[2].trim(); }
      }
      if (JUNK.test(n)) { skipped++; continue; }
      if (!p && q === null && filled.length === 1) { company = n; continue; }   // company heading
      let r = ri !== -1 ? numOf(row[ri]) : null;
      const v = vi !== -1 ? numOf(row[vi]) : null;
      if (r === null && v !== null && q) r = Math.round((v / q) * 100) / 100;
      out.push({ n, p, c: ci !== -1 ? String(row[ci] ?? '').trim() || company : company, q, r, k: ki !== -1 && row[ki] != null ? String(row[ki]).trim() : null,
        s: si !== -1 ? schemeOf(row[si]) : null, m: mi !== -1 ? numOf(row[mi]) : null });
    }
    return { format: 'columns', hasStock: qi !== -1, hasScheme: si !== -1, date, rows: out, skipped, companies: new Set(out.map((x) => x.c).filter(Boolean)).size };
  }
  // 2) Marg "Order Form": a single column of "NAME   PACK"
  const lines = rows.map((r) => String((r || []).find((x) => x !== null && x !== '') ?? '').replace(/\s+$/, ''));
  const firm = String(lines.find((l) => l.trim()) || '').trim().toUpperCase();
  const recs = lines.map((raw) => {
    const t = raw.trim();
    if (!t || JUNK.test(t) || t.toUpperCase() === firm || /:/.test(t) || /^[A-Z]-?\d/.test(t) && /,/.test(t)) return null;
    const m = t.match(/^(.+?)\s{3,}(\S.*)$/);
    return m ? { sure: true, n: cleanListName(m[1]), p: m[2].trim() } : { sure: false, n: cleanListName(t) };
  });
  // a line without a pack is a company heading, unless it fits the A→Z order of
  // the medicines around it (Marg also prints some medicines without a pack)
  const out = []; let company = null, prev = null, skipped = 0;
  const sureIdx = recs.map((r, i) => (r?.sure ? i : -1)).filter((i) => i !== -1);
  if (!sureIdx.length) throw new Error('Could not find any medicines in this file. Please send this format to be added.');
  const firstSure = sureIdx[0];
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r) continue;
    if (r.sure) { out.push({ n: r.n, p: r.p, c: company, q: null, r: null, k: null }); prev = r.n; continue; }
    if (i < firstSure) { company = r.n; continue; }   // headings before the first medicine
    // candidates between two sure medicines
    let j = i + 1; while (j < recs.length && !(recs[j]?.sure)) j++;
    const next = j < recs.length ? recs[j].n : null;
    let lastCand = i; for (let x = i + 1; x < j; x++) if (recs[x]) lastCand = x;
    const restart = next !== null && prev !== null && next < prev;
    const fits = prev !== null && r.n >= prev && (next === null || r.n <= next || (restart && i !== lastCand));
    if (fits && !(restart && i === lastCand)) { out.push({ n: r.n, p: '', c: company, q: null, r: null, k: null }); prev = r.n; }
    else { company = r.n; if (restart && i === lastCand) prev = null; }
  }
  return { format: 'orderform', hasStock: false, date, rows: out, skipped, companies: new Set(out.map((x) => x.c).filter(Boolean)).size };
}

// PDF stock report: lines = [[{ s: text, x: left position }, …], …] in page order
export function parseDistPdfLines(lines) {
  const textOf = (l) => l.map((t) => t.s).join(' ');
  const date = findListDate(lines.slice(0, 12).map(textOf).join('\n'));
  let packX = null, qtyX = null;
  const out = []; let company = null, skipped = 0, hasStock = false;
  const firm = norm(textOf(lines.find((l) => l.some((t) => t.s.trim())) || []));   // the distributor's own name starts every page
  const isNum = (s) => /^-?[\d,]*\.?\d+$/.test(s.trim());
  for (const l0 of lines) {
    let l = l0.filter((t) => t.s.trim()).sort((a, b) => a.x - b.x);
    if (!l.length) continue;
    if (firm && norm(textOf(l)) === firm) { packX = null; continue; }   // next page's heading starts
    // a name printed right up to the pack column comes as one piece: cut it at the pack column
    if (packX !== null) l = l.flatMap((t) => {
      if (!t.w || t.x >= packX - 3 || t.x + t.w <= packX + 2) return [t];
      const cw = t.w / t.s.length, cut = Math.round((packX - t.x) / cw);
      return cut > 0 && cut < t.s.length ? [{ s: t.s.slice(0, cut), x: t.x, w: cut * cw }, { s: t.s.slice(cut), x: packX, w: t.w - cut * cw }] : [t];
    });
    const words = l.map((t) => norm(t.s));
    const pk = words.findIndex((w) => DL_PACK.includes(w)), qt = words.findIndex((w) => DL_QTY.includes(w) || w === 'qty');
    if (words.some((w) => DL_NAME.includes(w)) && (pk !== -1 || qt !== -1)) {   // heading line (repeats on every page)
      if (pk !== -1) packX = l[pk].x;
      if (qt !== -1) { qtyX = l[qt].x; hasStock = true; }
      continue;
    }
    if (packX === null) continue;   // still in the page heading
    const t0 = l[0].s.trim();
    if (JUNK.test(t0) || /^cont/i.test(t0)) { skipped++; continue; }
    const nums = []; let k = l.length;
    while (k > 0 && isNum(l[k - 1].s) && l[k - 1].x > packX + 5) { nums.unshift(numOf(l[k - 1].s)); k--; }
    const rest = l.slice(0, k);
    const name = cleanListName(rest.filter((t) => t.x < packX - 3).map((t) => t.s).join(' '));
    const pack = rest.filter((t) => t.x >= packX - 3).map((t) => t.s.trim()).join(' ').trim();
    if (!name) continue;
    if (!nums.length && !/[a-z0-9]/i.test(pack)) { company = name; continue; }
    const q = nums.length ? nums[0] : null, v = nums.length > 1 ? nums[nums.length - 1] : null;
    out.push({ n: name, p: pack, c: company, q, r: q && v !== null ? Math.round((v / q) * 100) / 100 : null, k: null });
  }
  if (!out.length) throw new Error('Could not find a medicine table in this PDF (it may be a scanned picture). Please send this format to be added.');
  return { format: 'pdf', hasStock, date, rows: out, skipped, companies: new Set(out.map((x) => x.c).filter(Boolean)).size };
}

// ---------------------------------------------------------------------
// Ready-made mapping file: one sheet per pairing.
//   Rio sheet:          Rio Catalog ID | Rio Medicine Name | Rio Pack Size | Evital Medicine Name | Evital Pack Size
//   distributor sheet:  Evital Medicine Name | Evital Pack Size | <their> Medicine Name | <their> Pack Size (optional)
//                       or "<their> Combine" | "Evital Medicine Pack Size" (name and pack written together)
// ---------------------------------------------------------------------
export function parseMappingSheets(XLSX, wb) {
  const out = [];
  for (const sheet of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, raw: false, defval: null, blankrows: false });
    if (rows.length < 2) continue;
    const h = (rows[0] || []).map((x) => norm(x));
    const at = (f) => h.findIndex(f);
    const sku = at((c) => /catalogid|skuid|^sku$|itemcode/.test(c));
    const ev = (c) => c.includes('evital');
    const evName = at((c) => ev(c) && /name/.test(c) && !/pack/.test(c));
    const evPack = at((c) => ev(c) && /pack/.test(c) && !/name|medicine/.test(c));
    const evGlued = evName === -1 ? at((c) => ev(c) && /pack/.test(c)) : -1;
    const v = (r, i) => (i === -1 || r[i] == null ? '' : String(r[i]).trim());
    if (sku !== -1) {
      const rn = at((c) => !ev(c) && /name/.test(c)), rp = at((c) => !ev(c) && /pack|packszie/.test(c));
      out.push({ sheet, type: 'rio', rows: rows.slice(1).map((r) => ({ s: v(r, sku), rn: cleanName(v(r, rn)), rp: cleanPack(v(r, rp)).pack, en: v(r, evName), ep: v(r, evPack) }))
        .filter((r) => r.s && r.en) });
      continue;
    }
    const tName = at((c) => !ev(c) && /name|item|combine|medicine/.test(c));
    const tPack = at((c) => !ev(c) && /pack/.test(c) && !/name|item|combine/.test(c));
    if (tName === -1 || (evName === -1 && evGlued === -1)) { out.push({ sheet, type: 'unknown', rows: [], headers: rows[0] }); continue; }
    const their = String(rows[0][tName] || '').replace(/\b(medicine|name|mapped|item|combine|packed|size)\b/gi, '').replace(/[-_]/g, ' ').trim();
    out.push({ sheet, type: 'dist', their: their || sheet, rows: rows.slice(1).map((r) => ({
      t: cleanListName(v(r, tName)), tp: v(r, tPack),
      en: evName !== -1 ? v(r, evName) : null, ep: evName !== -1 ? v(r, evPack) : null, eg: evGlued !== -1 ? v(r, evGlued) : null,
    })).filter((r) => r.t && (r.en || r.eg)) });
  }
  return out;
}


// ---------------------------------------------------------------------
// Rio "Distributor Items" export (customer orders to arrange). Headings:
// Scheduled Date & Time | Created Date & Time | Order # | Customer Name | Customer Phone |
// Item Name | Pack Size | Qty | Distributor Name | Rx | Unit Price | Line Total
// Dates come as text "2026-12-16, 8:53 pm" (India time) or as Excel dates.
// ---------------------------------------------------------------------
export function rioTime(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') {   // Excel serial date, India time
    const ms = Math.round((v - 25569) * 86400000);
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00+05:30`;
  }
  const s = String(v).trim();
  if (/^unschedul/i.test(s)) return null;
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[,\sT]*(\d{1,2})?(?::(\d{2}))?(?::\d{2})?\s*(am|pm)?/i)
         || null;
  let y, mo, d, h = 0, mi = 0, ap;
  if (m) { [, y, mo, d] = m; h = Number(m[4] || 0); mi = Number(m[5] || 0); ap = m[6]; }
  else {
    const m2 = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})[,\s]*(\d{1,2})?(?::(\d{2}))?\s*(am|pm)?/i);
    if (!m2) return null;
    [, d, mo, y] = m2; h = Number(m2[4] || 0); mi = Number(m2[5] || 0); ap = m2[6];
  }
  if (ap) { ap = ap.toLowerCase(); if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0; }
  const p = (n) => String(n).padStart(2, '0');
  return `${y}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}:00+05:30`;
}

export function parseRioArrangement(rows) {
  const norm = (h) => String(h ?? '').toLowerCase().replace(/[^a-z#]/g, '');
  let hr = rows.findIndex((r) => (r || []).some((c) => norm(c) === 'order#') && (r || []).some((c) => norm(c) === 'itemname'));
  if (hr < 0) throw new Error('This does not look like the Rio "Distributor Items" export — no "Order #" and "Item Name" headings found.');
  const H = rows[hr].map(norm);
  const at = (...names) => { for (const n of names) { const i = H.indexOf(n); if (i >= 0) return i; } return -1; };
  const c = { sch: at('scheduleddatetime', 'scheduleddate'), cr: at('createddatetime', 'createddate'), o: at('order#'),
    cu: at('customername'), ph: at('customerphone', 'phone'), n: at('itemname'), p: at('packsize'), q: at('qty', 'quantity'),
    d: at('distributorname'), rx: at('rx'), up: at('unitprice'), lt: at('linetotal') };
  const g = (r, i) => (i < 0 ? null : r[i]);
  const out = [];
  for (let i = hr + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const o = text(g(r, c.o)), n = text(g(r, c.n));
    if (!o || !n) continue;
    out.push({ o, n, p: text(g(r, c.p)), c: text(g(r, c.cu)), ph: text(g(r, c.ph)), q: toNumber(g(r, c.q)),
      rx: /^y/i.test(text(g(r, c.rx))), up: toNumber(g(r, c.up)), lt: toNumber(g(r, c.lt)),
      sch: rioTime(g(r, c.sch)), cr: rioTime(g(r, c.cr)), d: text(g(r, c.d)) });
  }
  return { rows: out, orders: new Set(out.map((x) => x.o)).size, problems: [] };
}
