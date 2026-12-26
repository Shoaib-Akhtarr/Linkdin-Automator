const fs = require('fs');
const path = require('path');
const cloudGateway = require('./cloudAiGateway');

const CACHE_FILE = path.join(__dirname, '..', 'data', 'hn_ai_gold_cache.json');
const HN_JOBS_FILE = path.join(__dirname, '..', 'data', 'hn_discovered_jobs.json');
const ATS_JOBS_FILE = path.join(__dirname, '..', 'data', 'ats_jobs.json');

class HnAiGoldExtractor {
  constructor() {
    this.cache = this.loadCache();
  }

  loadCache() {
    try {
      if (fs.existsSync(CACHE_FILE)) {
        return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
      }
    } catch (_) {}
    return {};
  }

  saveCache() {
    try {
      fs.writeFileSync(CACHE_FILE, JSON.stringify(this.cache, null, 2), 'utf8');
    } catch (_) {}
  }

  /**
   * Extract gold from a single raw HN posting using AI
   */
  async extractGoldFromJob(job, onUpdate = () => {}) {
    const jobId = job.jobId || `hn_${Date.now()}`;

    // Return instant cache hit if already extracted
    if (this.cache[jobId] && this.cache[jobId].applyUrl) {
      return { ...job, ...this.cache[jobId], isAiGold: true };
    }

    const rawText = job.description || job.rawText || '';
    if (!rawText || rawText.length < 30) {
      return job;
    }

    const systemPrompt = `You are an elite Tech Career Intelligence Extractor.
Your job is to read a raw Hacker News "Who is hiring" comment and extract 100% accurate, high-value structured data.

CRITICAL EXTRACTION RULES:
1. "applyUrl": Identify the EXACT URL where candidates actually apply or read the job spec (e.g. ycombinator.com/companies/.../jobs/..., jobs.ashbyhq.com/..., boards.greenhouse.io/..., jobs.lever.co/..., forms.gle/..., or company.com/careers/...). If multiple URLs exist, select the ATS / Application form URL. Never return an HN discussion thread or product landing page when an application URL is available.
2. "contactEmail": The exact email address of the founder, hiring manager, or careers team (e.g. founder@..., jobs@...).
3. "founderName": The name or handle of the hiring manager / founder if mentioned (e.g. "Kiran", "Alex").
4. "company": The pure company name (strip out "(YC S11)", "We are...", etc.).
5. "title": The most relevant specific role title for an engineer / developer.
6. "workplaceType": "remote", "hybrid", or "onsite".
7. "salary": Compensation range if mentioned, otherwise "Competitive / Unspecified".
8. "techStack": Array of up to 6 core technologies mentioned (e.g. ["Python", "PostgreSQL", "PyTorch", "FastAPI"]).
9. "summaryHook": A 1-sentence punchy summary of what the company builds and the role's mission.
10. "directOutreachNote": A 2-sentence personalized message to send directly to the founder/author referencing their exact tech stack.

OUTPUT FORMAT: Return ONLY valid JSON with no markdown wrapping or preamble.`;

    const userPrompt = `RAW HACKER NEWS POSTING:
Author: ${job.author || 'Unknown'}
Raw Text:
${rawText.slice(0, 3000)}

Return JSON matching:
{
  "company": "string",
  "title": "string",
  "applyUrl": "string",
  "contactEmail": "string",
  "founderName": "string",
  "workplaceType": "remote | hybrid | onsite",
  "salary": "string",
  "techStack": ["string"],
  "summaryHook": "string",
  "directOutreachNote": "string"
}`;

    try {
      onUpdate(`🤖 [AI Gold Extractor] Analyzing HN role with AI: "${job.company || job.author}"...`);
      
      const modelsToTry = ['llama-3.1-8b-instant', 'qwen/qwen3.8-27b', 'llama-3.3-70b-versatile'];
      let content = null;

      for (const modelName of modelsToTry) {
        try {
          const response = await cloudGateway.callChatCompletions({
            model: modelName,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt }
            ],
            temperature: 0.1,
            max_tokens: 350,
            response_format: { type: 'json_object' }
          }, { requestType: 'question_qa', timeoutMs: 10000 });

          content = response.choices?.[0]?.message?.content;
          if (content && content.includes('{')) break;
        } catch (modelErr) {
          // If rate limited or model error, try next model in tier
          continue;
        }
      }

      if (!content) {
        return job;
      }

      const cleanJson = content.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
      const gold = JSON.parse(cleanJson);

      const enriched = {
        ...job,
        company: (gold.company && gold.company.length > 1) ? gold.company : job.company,
        title: (gold.title && gold.title.length > 2) ? gold.title : job.title,
        applyUrl: (gold.applyUrl && gold.applyUrl.startsWith('http')) ? gold.applyUrl : (job.applyUrl || job.url),
        contactEmail: gold.contactEmail || job.contactEmail || '',
        founderName: gold.founderName || job.author || '',
        workplaceType: gold.workplaceType || job.workplaceType || 'remote',
        salary: gold.salary || job.salary || 'Competitive / Unspecified',
        techStack: gold.techStack || [],
        summaryHook: gold.summaryHook || '',
        directOutreachNote: gold.directOutreachNote || '',
        isAiGold: true,
        aiEnrichedAt: new Date().toISOString()
      };

      // Save to cache
      this.cache[jobId] = {
        company: enriched.company,
        title: enriched.title,
        applyUrl: enriched.applyUrl,
        contactEmail: enriched.contactEmail,
        founderName: enriched.founderName,
        workplaceType: enriched.workplaceType,
        salary: enriched.salary,
        techStack: enriched.techStack,
        summaryHook: enriched.summaryHook,
        directOutreachNote: enriched.directOutreachNote,
        aiEnrichedAt: enriched.aiEnrichedAt
      };
      this.saveCache();

      return enriched;
    } catch (err) {
      console.warn(`[AI Gold Extractor] AI parsing failed for ${jobId} (${err.message}). Keeping existing metadata.`);
      return job;
    }
  }

  /**
   * Batch process all jobs in parallel with concurrency limit (e.g. 4 at a time)
   */
  async enhanceAllJobs(jobs, maxConcurrency = 4, onProgress = () => {}) {
    const results = [];
    const queue = [...jobs];
    let completed = 0;
    const total = queue.length;

    onProgress(`⚡ [AI Gold Extractor] Enhancing ${total} HN job(s) with AI intelligence...`);

    const worker = async () => {
      while (queue.length > 0) {
        const item = queue.shift();
        try {
          const goldJob = await this.extractGoldFromJob(item, (msg) => onProgress(msg));
          results.push(goldJob);
        } catch (_) {
          results.push(item);
        }
        completed++;
        onProgress(`[AI Gold Extractor] Progress: ${completed}/${total} processed.`);
      }
    };

    const workers = [];
    const poolSize = Math.min(maxConcurrency, total);
    for (let i = 0; i < poolSize; i++) {
      workers.push(worker());
    }

    await Promise.all(workers);
    return results;
  }

  /**
   * Sync enhanced jobs back to data/hn_discovered_jobs.json and data/ats_jobs.json
   */
  syncFiles(enrichedJobs) {
    try {
      // 1. Update hn_discovered_jobs.json
      if (fs.existsSync(HN_JOBS_FILE)) {
        const raw = fs.readFileSync(HN_JOBS_FILE, 'utf8');
        const data = JSON.parse(raw);
        const map = new Map(enrichedJobs.map(j => [j.jobId, j]));
        data.jobs = (data.jobs || []).map(j => map.get(j.jobId) || j);
        data.aiEnhanced = true;
        data.lastAiEnhancedAt = new Date().toISOString();
        fs.writeFileSync(HN_JOBS_FILE, JSON.stringify(data, null, 2), 'utf8');
      }

      // 2. Update ats_jobs.json
      if (fs.existsSync(ATS_JOBS_FILE)) {
        const raw = fs.readFileSync(ATS_JOBS_FILE, 'utf8');
        const data = JSON.parse(raw);
        const map = new Map(enrichedJobs.map(j => [j.jobId, j]));
        data.jobs = (data.jobs || []).map(j => {
          const enriched = map.get(j.jobId);
          if (enriched) {
            return {
              ...j,
              company: enriched.company || j.company,
              title: enriched.title || j.title,
              applyUrl: enriched.applyUrl || j.applyUrl,
              url: enriched.applyUrl || j.url,
              contactEmail: enriched.contactEmail || j.contactEmail,
              founderName: enriched.founderName || j.founderName,
              summaryHook: enriched.summaryHook || j.summaryHook,
              techStack: enriched.techStack || j.techStack,
              directOutreachNote: enriched.directOutreachNote || j.directOutreachNote
            };
          }
          return j;
        });
        fs.writeFileSync(ATS_JOBS_FILE, JSON.stringify(data, null, 2), 'utf8');
      }
      return true;
    } catch (err) {
      console.error('[AI Gold Extractor] Sync error:', err.message);
      return false;
    }
  }
}

module.exports = new HnAiGoldExtractor();
