const fs = require('fs');

const data = JSON.parse(fs.readFileSync('data/applications.json', 'utf8'));
const apps = data.applications || [];

const nov = apps.filter(a => {
  const ts = a.lastAttempt || a.appliedAt || '';
  return ts.includes('2026-11');
});

const byPlat = {};
for (const a of nov) {
  const p = a.platform || 'unknown';
  if (!byPlat[p]) byPlat[p] = { total: 0, applied: 0, failed: 0, unverified: 0, canceled: 0, other: 0 };
  byPlat[p].total++;
  if (a.status === 'applied') byPlat[p].applied++;
  else if (a.status.startsWith('FAILED_') || a.status === 'failed') byPlat[p].failed++;
  else if (a.status === 'UNVERIFIED_MANUAL_CHECK') byPlat[p].unverified++;
  else if (a.status.startsWith('CANCELED_')) byPlat[p].canceled++;
  else byPlat[p].other++;
}

console.log('=== PLATFORM SUCCESS/FAILURE BREAKDOWN (NOVEMBER 2026) ===');
console.table(byPlat);

const failReasons = {};
for (const a of nov) {
  if (a.status !== 'applied') {
    const key = `[${a.platform}] ${a.status} (${a.code || 'NO_CODE'}): ${String(a.notes || '').slice(0, 70)}`;
    failReasons[key] = (failReasons[key] || 0) + 1;
  }
}

console.log('\n=== TOP FAILURE PATTERNS ===');
const sorted = Object.entries(failReasons).sort((a,b) => b[1] - a[1]);
for (const [k, v] of sorted.slice(0, 20)) {
  console.log(`${v}x : ${k}`);
}
