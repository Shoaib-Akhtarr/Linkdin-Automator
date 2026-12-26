const fs = require('fs');
const path = require('path');
const eligibilityEngine = require('../engine/eligibilityEngine');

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

async function fetchGreenhouseJobs() {
  const companies = JSON.parse(fs.readFileSync('config/companies.json', 'utf8')).filter(c => c.ats === 'greenhouse');
  const aiKeywords = getAiKeywords();
  console.log(`Scanning ${companies.length} Greenhouse companies strictly using AI keywords (${aiKeywords.slice(0, 5).join(', ')}...)...`);

  const atsDataPath = path.join(__dirname, '..', 'data', 'ats_jobs.json');
  let atsData = { lastScanTime: new Date().toISOString(), jobs: [] };
  if (fs.existsSync(atsDataPath)) {
    try { atsData = JSON.parse(fs.readFileSync(atsDataPath, 'utf8')); } catch (_) {}
  }
  if (!Array.isArray(atsData.jobs)) atsData.jobs = [];

  // Keep non-greenhouse jobs in ats_jobs.json
  const existingNonGh = atsData.jobs.filter(j => j.platform !== 'greenhouse');
  const seenIds = new Set(existingNonGh.map(j => j.jobId));
  const newGhJobs = [];

  for (const comp of companies) {
    const slug = comp.slug;
    const url = `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' } });
      if (!res.ok) continue;
      const data = await res.json();
      if (!data || !Array.isArray(data.jobs)) continue;

      for (const item of data.jobs) {
        const title = (item.title || '').trim();
        const loc = (item.location || {}).name || 'Remote';
        const cleanDesc = (item.content || '').replace(/<[^>]*>/g, ' ');

        const job = {
          jobId: `gh_${slug}_${item.id}`,
          platform: 'greenhouse',
          company: comp.name,
          companySlug: slug,
          title: title,
          location: loc,
          workplaceType: /remote/i.test(loc) ? 'remote' : 'unspecified',
          url: item.absolute_url,
          applyUrl: (item.absolute_url || '').replace(/#.*$/, '') + '#app',
          description: cleanDesc.slice(0, 2000),
          source: `Greenhouse (${comp.name})`,
          postedAt: item.updated_at || new Date().toISOString()
        };

        if (seenIds.has(job.jobId)) continue;

        // Strictly filter by AI-generated keywords (no more, no less)
        const fullJobText = `${title} ${cleanDesc}`.toLowerCase();
        const matchesAiKeyword = aiKeywords.some(k => {
          const kLower = k.toLowerCase().trim();
          return title.toLowerCase().includes(kLower) || fullJobText.includes(kLower);
        });
        if (!matchesAiKeyword) continue;

        // Dynamic profile eligibility check
        const evalResult = eligibilityEngine.evaluateEligibility(job, { excludeSeniorLevels: true });
        if (evalResult.eligible) {
          newGhJobs.push(job);
          seenIds.add(job.jobId);
        }
      }
    } catch (e) {
      console.warn(`[GH] Error fetching ${comp.name}:`, e.message);
    }
  }

  console.log(`✓ Added ${newGhJobs.length} eligible Greenhouse jobs!`);
  atsData.jobs = [...existingNonGh, ...newGhJobs];
  atsData.lastScanTime = new Date().toISOString();
  fs.writeFileSync(atsDataPath, JSON.stringify(atsData, null, 2), 'utf8');
}

fetchGreenhouseJobs();
