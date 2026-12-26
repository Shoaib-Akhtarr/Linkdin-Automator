const path = require('path');
const fs = require('fs');
const hnAiGoldExtractor = require('../engine/hnAiGoldExtractor');

async function testExtractor() {
  console.log('='.repeat(80));
  console.log('🚀 TESTING AI GOLD EXTRACTOR ON HACKER NEWS JOBS');
  console.log('='.repeat(80));

  const hnJobsPath = path.join(__dirname, '..', 'data', 'hn_discovered_jobs.json');
  if (!fs.existsSync(hnJobsPath)) {
    console.error('File not found:', hnJobsPath);
    process.exit(1);
  }

  const data = JSON.parse(fs.readFileSync(hnJobsPath, 'utf8'));
  const jobs = data.jobs || [];
  console.log(`Loaded ${jobs.length} total HN jobs.`);

  // Pick top 3 jobs to test AI extraction (e.g. MixRank and 2 others)
  const testJobs = jobs.slice(0, 3);
  console.log(`Processing top ${testJobs.length} jobs with AI...`);

  const t0 = Date.now();
  const enriched = await hnAiGoldExtractor.enhanceAllJobs(testJobs, 3, (msg) => console.log(`  ${msg}`));
  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);

  console.log('\n' + '='.repeat(80));
  console.log(`✓ COMPLETED IN ${elapsed} SECONDS!`);
  console.log('='.repeat(80));

  for (const j of enriched) {
    console.log(`\n🏢 Company:       ${j.company}`);
    console.log(`💼 Title:         ${j.title}`);
    console.log(`🎯 Exact Apply URL: ${j.applyUrl}`);
    console.log(`✉️ Direct Email:   ${j.contactEmail || 'N/A'}`);
    console.log(`👤 Founder/Author: ${j.founderName || 'N/A'}`);
    console.log(`🛠️ Tech Stack:     ${(j.techStack || []).join(', ') || 'N/A'}`);
    console.log(`💡 AI Summary:     ${j.summaryHook || 'N/A'}`);
    console.log(`📝 Outreach Note:  ${j.directOutreachNote || 'N/A'}`);
  }

  // Sync to database
  hnAiGoldExtractor.syncFiles(enriched);
  console.log('\n✓ Synced AI-extracted gold into data/hn_discovered_jobs.json and data/ats_jobs.json');
  process.exit(0);
}

testExtractor().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
