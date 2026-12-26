const fs = require('fs');

try {
  const data = JSON.parse(fs.readFileSync('data/applications.json', 'utf8'));
  const apps = data.applications || [];
  console.log('Total records in applications.json:', apps.length);

  const statusCounts = {};
  const platformCounts = {};

  for (const a of apps) {
    statusCounts[a.status] = (statusCounts[a.status] || 0) + 1;
    platformCounts[a.platform] = (platformCounts[a.platform] || 0) + 1;
  }

  console.log('\n--- Breakdown by Status ---');
  console.log(JSON.stringify(statusCounts, null, 2));

  console.log('\n--- Breakdown by Platform ---');
  console.log(JSON.stringify(platformCounts, null, 2));

  console.log('\n--- Most Recent 15 Entries ---');
  const recent = apps.slice(-15);
  for (const a of recent) {
    console.log(`[${a.platform || 'ats'}] ${a.company} - "${a.title}"`);
    console.log(`   Status: ${a.status} | Code: ${a.code || 'none'}`);
    console.log(`   Time:   ${a.lastAttempt || a.appliedAt}`);
    console.log(`   Notes:  ${a.notes || JSON.stringify(a.metadata || {})}`);
    console.log(`   URL:    ${a.url}`);
    console.log('-'.repeat(60));
  }
} catch (e) {
  console.error('Error reading applications.json:', e);
}

// Also check ats_jobs.json
try {
  const ats = JSON.parse(fs.readFileSync('data/ats_jobs.json', 'utf8'));
  const jobs = ats.jobs || [];
  console.log('\nTotal jobs in ats_jobs.json:', jobs.length);
  const atsStatuses = {};
  for (const j of jobs) {
    atsStatuses[j.status] = (atsStatuses[j.status] || 0) + 1;
  }
  console.log('ats_jobs.json status counts:', JSON.stringify(atsStatuses, null, 2));
} catch (e) {
  console.error('Error reading ats_jobs.json:', e);
}
