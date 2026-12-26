const fs = require('fs');

const data = JSON.parse(fs.readFileSync('data/applications.json', 'utf8'));
const apps = data.applications || [];

// Look at the last 24-48 hours (November 19-21, 2026)
const last24h = apps.filter(a => {
  const ts = a.lastAttempt || a.appliedAt || '';
  return ts.includes('2026-11-19') || ts.includes('2026-11-20') || ts.includes('2026-11-21');
});

console.log(`\n=== LAST 24-48 HOURS ATTEMPTS (${last24h.length} total) ===\n`);
for (const a of last24h) {
  console.log(`• [${a.platform || 'ats'}] "${a.title}" at "${a.company}"`);
  console.log(`  Outcome: ${a.status} (Code: ${a.code || 'N/A'})`);
  console.log(`  Time:    ${a.lastAttempt || a.appliedAt}`);
  console.log(`  Notes:   ${a.notes || a.message || ''}`);
  console.log(`  URL:     ${a.url}`);
  console.log('');
}
