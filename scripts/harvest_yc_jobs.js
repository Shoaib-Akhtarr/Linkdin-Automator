const fs = require('fs');
const path = require('path');
const eligibilityEngine = require('../engine/eligibilityEngine');

const OUTPUT_FILE = path.join(__dirname, '..', 'data', 'yc_discovered_jobs.json');

const SETTINGS_FILE = path.join(__dirname, '..', 'config', 'settings.json');

function getAiKeywords() {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const s = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      if (Array.isArray(s.search?.keywords) && s.search.keywords.length > 0) {
        return s.search.keywords;
      }
    }
  } catch (_) {}
  return ['AI Engineer', 'Python Developer'];
}

async function harvestYcJobs() {
  const aiKeywords = getAiKeywords();
  console.log(`🚀 Sourcing Y Combinator startup jobs strictly using AI keywords (${aiKeywords.slice(0, 5).join(', ')}...)...`);
  const allJobs = [];
  const seenIds = new Set();

  try {
    const url = 'https://hn.algolia.com/api/v1/search?query=YC%20hiring%20engineer&tags=comment&hitsPerPage=50';
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (res.ok) {
      const data = await res.json();
      for (const hit of (data.hits || [])) {
        const text = (hit.comment_text || '').replace(/<[^>]*>/g, ' ');
        if (!text || text.length < 50) continue;

        // Parse first line for Company | Title | Location
        const firstLine = text.split('\n')[0].trim();
        const parts = firstLine.split(/\||\s+-\s+/).map(p => p.trim());
        let company = parts[0] || 'YC Startup';
        let title = parts[1] || 'Software Engineer';
        let loc = parts[2] || 'Remote';

        // Extract apply URL or email
        const urlMatch = text.match(/https?:\/\/[^\s<>"')]+/);
        const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
        const applyUrl = urlMatch ? urlMatch[0] : (emailMatch ? `mailto:${emailMatch[0]}` : `https://news.ycombinator.com/item?id=${hit.objectID}`);

        // Strict match against AI keywords
        const matchesAiKeyword = aiKeywords.some(k => {
          const kLower = k.toLowerCase().trim();
          return title.toLowerCase().includes(kLower) || text.toLowerCase().includes(kLower);
        });
        if (!matchesAiKeyword) continue;

        const jobId = `yc_${hit.objectID}`;
        if (seenIds.has(jobId)) continue;
        seenIds.add(jobId);

        const job = {
          jobId,
          platform: 'ycombinator',
          company: company.replace(/[^\w\s()]/gi, '').trim() || 'YC Startup',
          companySlug: 'yc-startup',
          title: title.slice(0, 80),
          location: loc.slice(0, 80),
          workplaceType: /remote/i.test(loc) || /remote/i.test(text) ? 'remote' : 'unspecified',
          url: applyUrl,
          applyUrl: applyUrl,
          description: text.slice(0, 1500),
          source: 'Y Combinator (HN)',
          postedAt: hit.created_at || new Date().toISOString()
        };

        const evalResult = eligibilityEngine.evaluateEligibility(job, { excludeSeniorLevels: true });
        if (evalResult.eligible) {
          allJobs.push(job);
        }
      }
    }
  } catch (err) {
    console.warn('[YC] Error fetching YC jobs:', err.message);
  }

  // Also include any YC companies from ats_jobs or hn_jobs
  try {
    const hnPath = path.join(__dirname, '..', 'data', 'hn_discovered_jobs.json');
    if (fs.existsSync(hnPath)) {
      const hnData = JSON.parse(fs.readFileSync(hnPath, 'utf8'));
      for (const j of (hnData.jobs || [])) {
        if (/yc|y combinator/i.test(j.company) || /yc|y combinator/i.test(j.description || '')) {
          const ycJob = { ...j, platform: 'ycombinator', jobId: `yc_hn_${j.jobId}` };
          if (!seenIds.has(ycJob.jobId)) {
            allJobs.push(ycJob);
            seenIds.add(ycJob.jobId);
          }
        }
      }
    }
  } catch (_) {}

  console.log(`✓ Sourced ${allJobs.length} eligible Y Combinator jobs!`);
  const payload = {
    lastScanTime: new Date().toISOString(),
    total: allJobs.length,
    jobs: allJobs
  };

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(payload, null, 2), 'utf8');
  return allJobs;
}

if (require.main === module) {
  harvestYcJobs();
}

module.exports = harvestYcJobs;
