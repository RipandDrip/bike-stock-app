// Small .xlsx reader / writer for the import and the parts list download (no outside library).
// XLSX.read(arrayBuffer) -> [{ name, rows: [[cell text, ...], ...] }]   (one entry per tab)
// XLSX.write([{ name, rows, kinds, widths }]) -> Blob   kinds[i]: 'title' | 'head' | 'section' | '' per row
'use strict';
const XLSX = (() => {
  // ---------- zip ----------
  const u16 = (d, o) => d[o] | (d[o + 1] << 8);
  const u32 = (d, o) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;
  async function inflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function unzip(buf) {
    const d = new Uint8Array(buf);
    let e = d.length - 22;
    while (e >= 0 && u32(d, e) !== 0x06054b50) e--;
    if (e < 0) throw new Error('not a zip');
    const count = u16(d, e + 10);
    let p = u32(d, e + 16);
    const files = {};
    const dec = new TextDecoder();
    for (let i = 0; i < count; i++) {
      if (u32(d, p) !== 0x02014b50) break;
      const method = u16(d, p + 10), csize = u32(d, p + 20), nlen = u16(d, p + 28), xlen = u16(d, p + 30), clen = u16(d, p + 32), off = u32(d, p + 42);
      const name = dec.decode(d.subarray(p + 46, p + 46 + nlen));
      const start = off + 30 + u16(d, off + 26) + u16(d, off + 28);
      files[name] = { method, data: d.subarray(start, start + csize) };
      p += 46 + nlen + xlen + clen;
    }
    return {
      has: (n) => !!files[n],
      async text(n) {
        const f = files[n];
        if (!f) return null;
        const bytes = f.method === 0 ? f.data : f.method === 8 ? await inflate(f.data) : null;
        if (!bytes) throw new Error('unsupported compression');
        return dec.decode(bytes);
      },
    };
  }

  // ---------- read ----------
  const xml = (s) => new DOMParser().parseFromString(s, 'application/xml');
  const all = (node, tag) => [...node.getElementsByTagNameNS('*', tag)];
  const colNo = (ref) => { let n = 0; for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  function textOf(si) { return all(si, 't').filter((t) => !t.parentNode || t.parentNode.localName !== 'rPh').map((t) => t.textContent).join(''); }
  function numText(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return v;
    return String(Math.round(n * 1e6) / 1e6); // 3.4999999999 -> 3.5
  }
  async function read(buf) {
    const z = await unzip(buf);
    const wb = xml(await z.text('xl/workbook.xml') || '');
    const rels = xml(await z.text('xl/_rels/workbook.xml.rels') || '<r/>');
    const target = {};
    for (const r of all(rels, 'Relationship')) target[r.getAttribute('Id')] = r.getAttribute('Target');
    const ssText = await z.text('xl/sharedStrings.xml');
    const shared = ssText ? all(xml(ssText), 'si').map(textOf) : [];
    const out = [];
    for (const sh of all(wb, 'sheet')) {
      const rid = sh.getAttribute('r:id') || sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      let path = target[rid] || '';
      path = path.startsWith('/') ? path.slice(1) : 'xl/' + path.replace(/^\.\//, '');
      const s = await z.text(path);
      if (!s) continue;
      const rows = [];
      for (const row of all(xml(s), 'row')) {
        const ri = Number(row.getAttribute('r')) - 1;
        const cells = [];
        for (const c of all(row, 'c')) {
          const ref = c.getAttribute('r');
          const ci = ref ? colNo(ref) : cells.length;
          const type = c.getAttribute('t');
          const v = all(c, 'v')[0];
          let val = '';
          if (type === 's') val = shared[Number(v && v.textContent)] ?? '';
          else if (type === 'inlineStr') val = all(c, 'is').map(textOf).join('');
          else if (type === 'b') val = v && v.textContent === '1' ? 'TRUE' : 'FALSE';
          else if (type === 'str' || type === 'e') val = v ? v.textContent : '';
          else val = v ? numText(v.textContent) : '';
          cells[ci] = val;
        }
        rows[Number.isInteger(ri) && ri >= 0 ? ri : rows.length] = Array.from(cells, (x) => x ?? '');
      }
      out.push({ name: sh.getAttribute('name') || `Sheet${out.length + 1}`, rows: Array.from(rows, (r) => r || []) });
    }
    return out;
  }

  // ---------- write ----------
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  function zip(files) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let off = 0;
    const le = (n, size) => { const a = new Uint8Array(size); for (let i = 0; i < size; i++) a[i] = (n >>> (8 * i)) & 0xff; return a; };
    for (const [name, text] of files) {
      const nb = enc.encode(name), data = enc.encode(text), crc = crc32(data);
      const local = [le(0x04034b50, 4), le(20, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 2), le(crc, 4), le(data.length, 4), le(data.length, 4), le(nb.length, 2), le(0, 2), nb];
      const head = [le(0x02014b50, 4), le(20, 2), le(20, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 2), le(crc, 4), le(data.length, 4), le(data.length, 4), le(nb.length, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 4), le(off, 4), nb];
      parts.push(...local, data);
      central.push(...head);
      off += local.reduce((a, x) => a + x.length, 0) + data.length;
    }
    const csize = central.reduce((a, x) => a + x.length, 0);
    const end = [le(0x06054b50, 4), le(0, 2), le(0, 2), le(files.length, 2), le(files.length, 2), le(csize, 4), le(off, 4), le(0, 2)];
    return new Blob([...parts, ...central, ...end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const colName = (i) => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  const STYLE = { title: 1, head: 2, section: 3 };
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="4"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="16"/><color rgb="FFFFFFFF"/><name val="Arial"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font><font><b/><sz val="11"/><color rgb="FF1F3864"/><name val="Arial"/></font></fonts>
<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2F4F8F"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF3A5BA0"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9E1F2"/></patternFill></fill></fills>
<borders count="2"><border/><border><left style="thin"><color rgb="FFB4BCCB"/></left><right style="thin"><color rgb="FFB4BCCB"/></right><top style="thin"><color rgb="FFB4BCCB"/></top><bottom style="thin"><color rgb="FFB4BCCB"/></bottom></border></borders>
<cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="5"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf fontId="2" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1"/><xf fontId="3" fillId="4" applyFont="1" applyFill="1"/><xf borderId="1" applyBorder="1"/></cellXfs>
</styleSheet>`;
  function sheetXml(sh) {
    const width = Math.max(1, ...sh.rows.map((r) => r.length), ...(sh.widths ? [sh.widths.length] : []));
    const merges = [];
    const rowsXml = sh.rows.map((r, ri) => {
      const kind = (sh.kinds || [])[ri] || '';
      const st = STYLE[kind] || (r.length > 1 ? 4 : 0);
      const n = kind === 'title' || kind === 'section' ? width : r.length;
      if ((kind === 'title' || kind === 'section') && width > 1) merges.push(`A${ri + 1}:${colName(width - 1)}${ri + 1}`);
      let cells = '';
      for (let ci = 0; ci < n; ci++) {
        const v = r[ci] ?? '';
        const ref = colName(ci) + (ri + 1);
        const isNum = typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && !(sh.textCols || []).includes(ci) && v.length < 15);
        if (v === '' || v === null) cells += `<c r="${ref}"${st ? ` s="${st}"` : ''}/>`;
        else if (isNum) cells += `<c r="${ref}"${st ? ` s="${st}"` : ''}><v>${Number(v)}</v></c>`;
        else cells += `<c r="${ref}" t="inlineStr"${st ? ` s="${st}"` : ''}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
      }
      return `<row r="${ri + 1}"${kind === 'title' ? ' ht="26" customHeight="1"' : ''}>${cells}</row>`;
    }).join('');
    const cols = sh.widths ? `<cols>${sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
    const freeze = sh.freezeRow ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${sh.freezeRow}" topLeftCell="A${sh.freezeRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : '';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${freeze}${cols}<sheetData>${rowsXml}</sheetData>${merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}</worksheet>`;
  }
  function sheetName(name, used) {
    let n = String(name || 'Sheet').replace(/[\[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || 'Sheet';
    let k = 2; const base = n;
    while (used.has(n.toLowerCase())) n = (base.slice(0, 28) + ' ' + k++).trim();
    used.add(n.toLowerCase());
    return n;
  }
  function write(sheets) {
    const used = new Set();
    const names = sheets.map((s) => sheetName(s.name, used));
    const files = [
      ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
      ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', styles],
      ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
    ];
    return zip(files);
  }
  return { read, write };
})();
