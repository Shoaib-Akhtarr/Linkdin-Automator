const fs = require('fs');

const data = JSON.parse(fs.readFileSync('data/applications.json', 'utf8'));
const apps = data.applications || [];

// Look for anything in November 2026 or with the new status formats (FAILED_*, UNVERIFIED_*, etc.)
const recent = apps.filter(a => {
  const ts = a.lastAttempt || a.appliedAt || '';
  return ts.includes('2026-11') || (a.status && a.status.startsWith('FAILED_')) || (a.status && a.status.startsWith('CANCELED_')) || a.code;
});

console.log('Total recent/modern attempts:', recent.length);
for (const a of recent) {
  console.log(`Company:   ${a.company} (${a.platform})`);
  console.log(`Title:     ${a.title}`);
  console.log(`Status:    ${a.status}`);
  console.log(`Code:      ${a.code || 'N/A'}`);
  console.log(`Timestamp: ${a.lastAttempt || a.appliedAt}`);
  console.log(`Notes:     ${a.notes || ''}`);
  console.log(`URL:       ${a.url}`);
  console.log('-'.repeat(60));
}
