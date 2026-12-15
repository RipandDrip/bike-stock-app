// Turn a stock app backup file (.json.gz) back into a database.
// Usage:  node tools/restore.mjs stock-backup-XXXX.json.gz restore.sql
// Then load restore.sql into an EMPTY D1 database, e.g.:
//   npx wrangler d1 execute NEW_DATABASE_NAME --remote --file restore.sql
// Never load it into the database you are using: make a new one, check it, then switch over.
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const [, , input, output = 'restore.sql'] = process.argv;
if (!input) { console.error('Usage: node tools/restore.mjs BACKUP.json.gz [restore.sql]'); process.exit(1); }
const doc = JSON.parse(gunzipSync(readFileSync(input)).toString('utf8'));
const q = (v) => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'object' && v.$b64 !== undefined) return `X'${Buffer.from(v.$b64, 'base64').toString('hex')}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
};
const out = [];
for (const [table, sql] of Object.entries(doc.schema)) {
  out.push(`${sql.replace(/^CREATE TABLE/i, 'CREATE TABLE IF NOT EXISTS')};`);
  for (const row of doc.tables[table] || []) {
    const cols = Object.keys(row);
    out.push(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map((c) => q(row[c])).join(', ')});`);
  }
}
writeFileSync(output, out.join('\n') + '\n');
console.log(`Backup from ${doc.made_at} (${doc.kind}). Wrote ${output}:`);
for (const [t, n] of Object.entries(doc.counts)) console.log(`  ${t}: ${n} rows`);
