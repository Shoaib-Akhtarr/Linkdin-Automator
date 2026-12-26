const fs = require('fs');
const path = require('path');
const eligibilityEngine = require('../engine/eligibilityEngine');

const OUTPUT_FILE = path.join(__dirname, '..', 'data', 'linkedin_discovered_jobs.json');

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

async function harvestLinkedIn(keywords = null) {
  const searchKeywords = Array.isArray(keywords) && keywords.length > 0 ? keywords : getAiKeywords();
  let isEasyOnly = false;
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const s = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      if (s.search?.easyApplyOnly === true || s.search?.applyType === 'easy_only' || s.search?.applyType === 'easy_apply') {
        isEasyOnly = true;
      }
    }
  } catch (_) {}

  console.log(`🚀 Sourcing live LinkedIn jobs (${isEasyOnly ? 'Easy Apply Only' : 'Easy Apply + External'}) strictly using AI keywords (${searchKeywords.join(', ')})...`);
  const allJobs = [];
  const seenIds = new Set();

  for (const kw of searchKeywords) {
    // If isEasyOnly: search f_AL=true
    // If not isEasyOnly: search f_AL=true first, then standard search
    const searchPasses = isEasyOnly ? [{ easy: true }] : [{ easy: true }, { easy: false }];

    for (const pass of searchPasses) {
      for (let start = 0; start <= (pass.easy ? 25 : 0); start += 25) {
        const eaParam = pass.easy ? '&f_AL=true' : '';
        const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${encodeURIComponent(kw)}&location=Worldwide&f_TPR=r2592000${eaParam}&start=${start}`;
        try {
          await new Promise(r => setTimeout(r, 500));
          const res = await fetch(url, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
              'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              'Accept-Language': 'en-US,en;q=0.9'
            }
          });

          if (!res.ok) {
            console.warn(`[LinkedIn] HTTP ${res.status} for ${kw} (easy=${pass.easy}) start=${start}`);
            continue;
          }

          const html = await res.text();
          const cards = html.split(/<li[^>]*>/).slice(1);

          for (const card of cards) {
            const titleMatch = card.match(/base-search-card__title">([\s\S]*?)<\/h3>/);
            const compMatch = card.match(/base-search-card__subtitle">([\s\S]*?)<\/h4>/);
            const locMatch = card.match(/job-search-card__location">([\s\S]*?)<\/span>/);
            const linkMatch = card.match(/base-card__full-link" href="([^"]+)"/) || card.match(/href="([^"]+)"/);
            const urnMatch = card.match(/data-entity-urn="urn:li:jobPosting:(\d+)"/);

            if (!titleMatch) continue;

            const rawTitle = titleMatch[1].replace(/<[^>]*>/g, '').trim();
            let rawComp = compMatch ? compMatch[1].replace(/<[^>]*>/g, '').trim() : 'Startup';
            const rawLoc = locMatch ? locMatch[1].replace(/<[^>]*>/g, '').trim() : 'Remote';
            let jobUrl = linkMatch ? linkMatch[1].split('?')[0] : '';
            const jobId = urnMatch ? `li_${urnMatch[1]}` : `li_${Math.random().toString(36).slice(2, 10)}`;

            if (!jobUrl || seenIds.has(jobId)) continue;
            seenIds.add(jobId);

            const job = {
              jobId,
              platform: 'linkedin',
              company: rawComp,
              companySlug: rawComp.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
              title: rawTitle,
              location: rawLoc,
              workplaceType: /remote/i.test(rawLoc) || /remote/i.test(rawTitle) ? 'remote' : 'unspecified',
              url: jobUrl,
              applyUrl: jobUrl,
              hasEasyApply: pass.easy,
              applyType: pass.easy ? 'easy_apply' : 'external',
              description: `${rawTitle} at ${rawComp}. Location: ${rawLoc}. ${pass.easy ? 'Easy Apply enabled.' : 'External application.'}`,
              source: pass.easy ? 'LinkedIn Easy Apply' : 'LinkedIn Direct',
              postedAt: new Date().toISOString()
            };

            // Check eligibility using our dynamic profile engine
            const evalResult = eligibilityEngine.evaluateEligibility(job, { excludeSeniorLevels: true });
            if (evalResult.eligible) {
              allJobs.push(job);
            }
          }
        } catch (err) {
          console.warn(`[LinkedIn] Error on ${kw}:`, err.message);
        }
      }
    }
  }

  console.log(`✓ Sourced and validated ${allJobs.length} eligible LinkedIn jobs!`);
  const payload = {
    lastScanTime: new Date().toISOString(),
    total: allJobs.length,
    jobs: allJobs
  };

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(payload, null, 2), 'utf8');
  return allJobs;
}

if (require.main === module) {
  harvestLinkedIn();
}

module.exports = harvestLinkedIn;
