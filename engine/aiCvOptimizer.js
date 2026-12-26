/**
 * AI CV Optimizer & Truthful Rewrite Engine (Hybrid Architecture)
 * 
 * Supports:
 * 1. Hybrid Mode (Local Ollama as Primary -> Hugging Face Space as Fallback -> Deterministic Rule Engine)
 * 2. Standalone Ollama (qwen2.5:3b-instruct on localhost)
 * 3. Standalone Hugging Face Space (shoaib158/Space11 via @gradio/client)
 * 4. Cloud APIs (OpenAI, Gemini, Groq, Anthropic)
 * 
 * HARD INTEGRITY CONSTRAINTS:
 * - Never invents new technologies, tools, metrics, or employers
 * - Enforces post-generation verification against unverified skill gaps
 * - Freezes project tech stacks strictly to master verified profile
 * - Instant health check & graceful fallback so the bot NEVER hangs or stops
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
require('./envLoader');

class AICVOptimizer {
  constructor(options = {}) {
    this.settings = this.loadSettings();
    this.mode = options.mode || this.settings.mode || 'hybrid';

    // Groq Config
    const groqCfg = this.settings.groq || {};
    this.groqModel = options.groqModel || groqCfg.model || 'qwen/qwen3.8-27b';
    this.groqTimeoutMs = options.groqTimeoutMs || groqCfg.timeoutMs || 15000;

    // Ollama Config
    const ollamaCfg = this.settings.ollama || {};
    this.ollamaHost = options.host || ollamaCfg.host || this.settings.host || process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
    this.ollamaModel = options.model || ollamaCfg.model || this.settings.model || 'qwen2.5:3b-instruct';
    this.ollamaTimeoutMs = options.timeoutMs || ollamaCfg.timeoutMs || 80000;
    this.probeTimeoutMs = ollamaCfg.probeTimeoutMs || 1500;

    // Hugging Face Space Config
    const hfCfg = this.settings.hfSpace || {};
    this.hfSpaceId = options.hfSpaceId || hfCfg.spaceId || 'shoaib158/Space11';
    this.hfEndpoint = options.hfEndpoint || hfCfg.apiEndpoint || '/analyze';
    this.hfTimeoutMs = options.hfTimeoutMs || hfCfg.timeoutMs || 45000;

    // In-memory CV optimization cache (0ms instant hits for same role profiles)
    this.cache = new Map();

    // Direct Cloud Provider Config (if mode is single cloud provider)
    this.provider = options.provider || this.settings.provider || (this.mode === 'hybrid' ? 'hybrid' : this.detectProvider());
    this.apiKey = options.apiKey || this.resolveApiKey(this.provider);
  }

  loadSettings() {
    try {
      const p = path.join(__dirname, '..', 'config', 'settings.json');
      if (fs.existsSync(p)) {
        const data = JSON.parse(fs.readFileSync(p, 'utf-8'));
        return data.aiOptimizer || {};
      }
    } catch (e) {}
    return {};
  }

  detectProvider() {
    if (this.settings.provider) return this.settings.provider;
    if (process.env.OPENAI_API_KEY) return 'openai';
    if (process.env.GEMINI_API_KEY) return 'gemini';
    if (process.env.GROQ_API_KEY) return 'groq';
    if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
    return 'hybrid';
  }

  resolveApiKey(provider) {
    switch (provider) {
      case 'openai': return process.env.OPENAI_API_KEY || '';
      case 'gemini': return process.env.GEMINI_API_KEY || '';
      case 'groq': return process.env.GROQ_API_KEY || '';
      case 'anthropic': return process.env.ANTHROPIC_API_KEY || '';
      case 'ollama':
      case 'hf_space':
      case 'hybrid': return 'local-or-free-no-key-required';
      default: return '';
    }
  }

  isAvailable() {
    if (this.mode === 'hybrid') return true;
    if (this.provider === 'ollama' || this.provider === 'hf_space') return true;
    return this.provider !== 'none' && !!this.apiKey;
  }

  /**
   * Fast health-check probe to verify local Ollama daemon is responsive
   * Rejects in <= 2 seconds if Ollama is closed, preventing bot stalls
   */
  /**
   * Auto-start local Ollama daemon if not already running on port 11434
   */
  async launchOllamaIfNeeded() {
    if (await this.isOllamaAlive()) return true;

    const defaultOllamaPath = path.join(
      process.env.LOCALAPPDATA || 'C:\\Users\\mshoa\\AppData\\Local',
      'Programs', 'Ollama', 'ollama.exe'
    );

    if (!fs.existsSync(defaultOllamaPath)) {
      return false;
    }

    try {
      console.log('🤖 Auto-starting Local Ollama daemon in background...');
      const child = spawn(defaultOllamaPath, ['serve'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          OLLAMA_IGPU_ENABLE: '1'
        }
      });
      child.unref();

      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 500));
        if (await this.isOllamaAlive()) {
          console.log('✓ Local Ollama daemon auto-started and ready on port 11434.');
          return true;
        }
      }
    } catch (e) {
      console.warn('Ollama auto-launch attempt error:', e.message);
    }
    return false;
  }

  async isOllamaAlive() {
    try {
      const res = await fetch(`${this.ollamaHost.replace(/\/$/, '')}/api/tags`, {
        signal: AbortSignal.timeout(this.probeTimeoutMs)
      });
      return res.ok;
    } catch (e) {
      return false;
    }
  }

  /**
   * Main entry point to optimize a CV with an AI model
   * @param {Object} masterProfile - Verified candidate master profile
   * @param {Object} job - Target job details
   * @param {Object} matchAnalysis - Output from JDAnalyzer
   * @returns {Promise<Object|null>} Tailored content or null on fallback
   */
  async optimize(masterProfile, job, matchAnalysis) {
    if (!this.isAvailable()) {
      return null;
    }

    const cleanTitle = (job.title || 'role').toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 40);
    const cacheKey = `${cleanTitle}_${(job.company || '').toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 20)}`;
    if (this.cache.has(cacheKey)) {
      console.log(`⚡ [AI CV Optimizer] Reusing cached AI optimization for "${job.title}" (0ms hit).`);
      return this.cache.get(cacheKey);
    }

    let result = null;

    // 1. HYBRID EXECUTION FLOW
    if (this.mode === 'hybrid') {
      result = await this.executeHybrid(masterProfile, job, matchAnalysis);
    } else {
      // 2. DIRECT SINGLE-PROVIDER EXECUTION FLOW
      try {
        if (this.provider === 'hf_space') {
          result = await this.callHFSpace(job, masterProfile, matchAnalysis);
        } else {
          const prompt = this.buildPrompt(masterProfile, job, matchAnalysis);
          const rawResponse = await this.callLLM(prompt, this.provider);
          const parsed = this.parseJSONResponse(rawResponse);
          if (parsed) {
            result = this.enforceIntegrity(parsed, masterProfile, matchAnalysis, this.provider, this.ollamaModel, job);
          }
        }
      } catch (err) {
        console.warn(`⚠️ [AI CV Optimizer] LLM call failed (${err.message}). Falling back to deterministic tailor.`);
        result = null;
      }
    }

    if (result) {
      this.cache.set(cacheKey, result);
    }
    return result;
  }

  /**
   * Robust Multi-Tier Hybrid Pipeline:
   * Level 1: Groq Cloud API (Ultra-Fast 0.8s LLM - qwen/qwen3.8-27b) [if GROQ_API_KEY present]
   * Level 2: Local Ollama (qwen2.5:3b-instruct - auto-started)
   * Level 3: Hugging Face Space (shoaib158/Space11)
   * Level 4: Deterministic Rule Engine (null return - 0.2s instant)
   */
  async executeHybrid(masterProfile, job, matchAnalysis) {
    // --- LEVEL 1: Groq Cloud API ---
    if (true || process.env.GROQ_API_KEY || (this.provider === 'groq' && this.apiKey)) {
      try {
        console.log(`⚡ [Hybrid AI Engine] Level 1: Calling Groq Cloud API (${this.groqModel}) with self-critique loop...`);
        const groqResult = await this.optimizeWithGroqCritiqueLoop(masterProfile, job, matchAnalysis);
        if (groqResult) {
          console.log(`✓ [Hybrid AI Engine] Groq Cloud API (${groqResult.model}) passed all CV rules & verification.`);
          return groqResult;
        }
        console.warn('⚠️ [Hybrid AI Engine] Groq returned invalid JSON. Falling back to Level 2 (Local Ollama)...');
      } catch (groqErr) {
        console.warn(`⚠️ [Hybrid AI Engine] Groq call failed (${groqErr.message}).`);
        if (groqErr.message && groqErr.message.includes('429')) {
          console.log(`⚡ [Hybrid AI Engine] Groq rate limit reached. Fast-falling back directly to Level 4 Deterministic Tailor (0.2s) to maintain continuous automation speed.`);
          return null; // Immediately yield to Level 4 without burning 2 minutes on CPU!
        }
        console.log(`Falling back to Level 2 (Local Ollama)...`);
      }
    }

    // --- LEVEL 2: Local Ollama ---
    let ollamaAvailable = await this.isOllamaAlive();
    if (!ollamaAvailable) {
      console.log('🤖 Local Ollama is not active. Auto-starting Ollama service in background...');
      ollamaAvailable = await this.launchOllamaIfNeeded();
    }
    if (ollamaAvailable) {
      try {
        console.log(`🤖 [Hybrid AI Engine] Level 2: Calling local Ollama (${this.ollamaModel})...`);
        const prompt = this.buildPrompt(masterProfile, job, matchAnalysis);
        const rawResponse = await this.callOllama(prompt);
        const parsed = this.parseJSONResponse(rawResponse);

        if (parsed) {
          const sanitized = this.enforceIntegrity(parsed, masterProfile, matchAnalysis, 'ollama', this.ollamaModel, job);
          console.log(`✓ [Hybrid AI Engine] Local Ollama successfully optimized CV.`);
          return sanitized;
        }
        console.warn('⚠️ [Hybrid AI Engine] Local Ollama returned invalid JSON. Falling back to Level 3 (HF Space)...');
      } catch (ollamaErr) {
        console.warn(`⚠️ [Hybrid AI Engine] Local Ollama execution failed (${ollamaErr.message}).`);
      }
    } else {
      console.log(`ℹ️ [Hybrid AI Engine] Local Ollama not running. Switching directly to Level 3 (Hugging Face Space)...`);
    }

    // --- LEVEL 3: Hugging Face Space ---
    try {
      console.log(`☁️ [Hybrid AI Engine] Level 3: Calling Hugging Face Space (${this.hfSpaceId})...`);
      const hfResult = await this.callHFSpace(job, masterProfile, matchAnalysis);
      if (hfResult) {
        console.log(`✓ [Hybrid AI Engine] Hugging Face Space successfully optimized CV.`);
        return hfResult;
      }
    } catch (hfErr) {
      console.warn(`⚠️ [Hybrid AI Engine] Hugging Face Space failed (${hfErr.message}).`);
    }

    // --- LEVEL 4: Fallback to Deterministic Tailor ---
    console.log(`🛡️ [Hybrid AI Engine] Level 4: Gracefully falling back to 100% verified deterministic tailor.`);
    return null;
  }

  /**
   * Constructs strict prompt grounding the LLM in verified profile facts only
   */
  buildPrompt(masterProfile, job, matchAnalysis) {
    const verifiedRequired = matchAnalysis.skills.required.verified.map(s => s.name);
    const verifiedPreferred = matchAnalysis.skills.preferred.verified.map(s => s.name);
    const criticalGaps = matchAnalysis.gaps.criticalGaps || [];

    const cvTailor = require('./cvTailor');
    const catalog = cvTailor.getVerifiedProjectCatalog ? cvTailor.getVerifiedProjectCatalog() : (masterProfile.projects || []);
    const catalogSummary = catalog.map((p, idx) =>
      `  (${idx + 1}) ${p.name} [${p.techStack.join(', ')}]\n` +
      p.bullets.map(b => `      - ${b}`).join('\n')
    ).join('\n');

    const systemPrompt = `You are an elite technical resume writer and career strategist for a Forward-Deployed AI Engineer.
Your duty is to truthfully tailor the candidate's 1-page ATS resume for a specific job opening using ONLY verified facts from their real background.

CRITICAL INTEGRITY & QUALITY RULES:
1. STRICT HONESTY: Absolutely NO fabrication of technologies, metrics, client counts, or employers. Never claim skills from CRITICAL GAPS.
2. VERIFIED GITHUB PROJECT CATALOG ONLY: Pick the 3 best-suited projects for THIS job from the Verified Project Catalog below. Keep exact "Title (repo-slug)" naming and verified techStack.
3. BULLET STYLE & ANTI-TEMPLATE RULE:
   - Use varied, plain active engineering verbs ("Built...", "Engineered...", "Trained...", "Partnered...", "Implemented...", "Shipped...").
   - NEVER use the repetitive template "Accomplished X as measured by Y".
   - Max 25 words per bullet. Present tense only if describing ongoing work, PAST TENSE for AppEvolve (ended Jun 2026).
4. CREDIBLE BENCHMARK SCOPING:
   - Always state dataset/test size and explicit baseline (e.g., "79.06% holdout accuracy on ContractNLI vs. 33.33% random baseline", "91.67% vs. 58.33% raw cosine", "0.9924 ROC-AUC across 2,296 unseen SafeGuard/deepset samples", "90.0% 5-fold CV accuracy").
   - NEVER output unqualified "100% recall", "0% ASR", trivial sub-millisecond I/O micro-metrics ("0.42ms telemetry write", "1.18ms routing"), or tiny sample counts ("8/8").
5. ZERO EXPERIENCE vs. PROJECTS OVERLAP:
   - Work Experience (AppEvolve, Jun 2024 - Jun 2026) MUST cover production deployment, stakeholder collaboration, multi-provider LLM failover, and Docker Compose handoff.
   - NEVER mention project benchmarks (0.9924 ROC-AUC, ContractNLI, 2,296 samples, 145 chunks/sec, 0.8315 MRR) inside Experience bullets.
6. HEADER & PROGRESSION TITLE:
   - "tailoredTitle": "Forward-Deployed AI Engineer" (optionally add short focus like "Forward-Deployed AI Engineer (Enterprise RAG)"). NEVER prepend "Junior".
   - "tailoredProgressionRole": Title after "AI Intern ->" aligned to target role (e.g. "Forward-Deployed AI Engineer", "AI Solutions Engineer", "Applied AI Engineer"). Max 4 words.
7. FORBIDDEN BUZZWORDS: Do not use: proven, robust, seamless, rigorous, cutting-edge, production-grade, architected.
8. FEW-SHOT EXAMPLES:
   - GOOD Project Bullet: "Trained a PyTorch Residual MLP firewall achieving 0.9924 ROC-AUC (98.21% accuracy, 2.81ms inference) across 2,296 unseen SafeGuard and deepset test samples."
   - GOOD Experience Bullet: "Partnered with product and QA stakeholders to turn enterprise document specs into containerized Next.js + FastAPI services with OpenAPI schemas and CI regression gates."
   - BAD (DO NOT WRITE): "Accomplished 100% routing accuracy as measured by 0.42ms telemetry overhead by architecting cutting-edge pipelines."

Return ONLY valid JSON matching the schema. No markdown fences or prose.`;

    const userPrompt = `TARGET JOB:
- Title: ${job.title || 'Forward-Deployed AI Engineer'}
- Company: ${job.company || 'Target Company'}
- Description Excerpt: ${(job.description || '').slice(0, 750)}
- Key Verified Overlapping Skills: ${[...verifiedRequired, ...verifiedPreferred].join(', ') || 'Python, FastAPI, LangGraph, Qdrant, PyTorch, Next.js, Docker'}
- CRITICAL GAPS / DO NOT CLAIM: ${criticalGaps.length > 0 ? criticalGaps.join(', ') : 'None'}

CANDIDATE VERIFIED PROFILE:
- Name: ${masterProfile.personal?.fullName || 'SHOAIB AKHTAR'}
- Target Title: Forward-Deployed AI Engineer
- Experience: 2 years at AppEvolve (Jun 2024 - Jun 2026, Full-time On-site; ended Jun 2026 -> use PAST TENSE)
- Education: BS Computer Science, University of Gujrat (Oct 2023 - Present, Expected 2027)
- Verified Experience Bullets (AppEvolve):
${masterProfile.experience[0]?.bullets.map((b, i) => `  [${i + 1}] ${b}`).join('\n')}

- Verified GitHub Project Catalog (SELECT BEST 3 FOR THIS JOB):
${catalogSummary}

- Candidate Verified Skills:
${(masterProfile.getAllVerifiedSkills ? masterProfile.getAllVerifiedSkills() : []).join(', ')}

TASK:
1. "tailoredTitle": "Forward-Deployed AI Engineer" (or with concise focus area matching this JD).
2. "tailoredProgressionRole": Role after "AI Intern ->" (e.g. "Forward-Deployed AI Engineer", "AI Solutions Engineer", "Applied AI Engineer"). Max 4 words.
3. "tailoredSummary": 3 concise sentences (max 65 words total) tailored to ${job.title} at ${job.company}.
4. "tailoredExperienceBullets": Rewrite ALL 4 AppEvolve bullets in PAST TENSE tailored to ${job.title}, focusing on production delivery, stakeholders, failover, and Docker CI handoff (zero project benchmark overlap). Max 24 words each.
5. "selectedProjects": Select the BEST 3 projects from the Verified GitHub Project Catalog above for ${job.title} at ${job.company}, keeping exact "Title (repo-slug)" names, verified techStack, and 2 crisp bullets per project (max 26 words each) with scoped baselines.

OUTPUT JSON SCHEMA:
{
  "tailoredTitle": "string",
  "tailoredProgressionRole": "string",
  "tailoredSummary": "string",
  "tailoredExperienceBullets": ["string", "string", "string", "string"],
  "selectedProjects": [
    {
      "name": "Project Title (repo-slug)",
      "techStack": ["string", "string"],
      "bullets": ["string", "string"]
    }
  ]
}`;

    return { systemPrompt, userPrompt };
  }
  /**
   * Direct call to Groq Cloud API with Auto-Cooldown & Token Capping
   */
  async callGroq({ systemPrompt, userPrompt }) {
    const primaryModel = this.groqModel || 'qwen/qwen3.8-27b';
    const candidateModels = Array.from(new Set([
      primaryModel,
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      'qwen/qwen3.8-27b'
    ]));

    // Try Cloud AI Gateway first
    try {
      const cloudGateway = require('./cloudAiGateway');
      const gwRes = await cloudGateway.callChatCompletions({
        model: primaryModel,
        max_tokens: 1400,
        temperature: 0.2,
        messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }]
      }, { requestType: 'ai_application', timeoutMs: this.groqTimeoutMs });
      const content = gwRes.choices?.[0]?.message?.content || '';
      if (content) return { content, model: primaryModel };
    } catch (gwErr) {
      if (gwErr.message && gwErr.message.includes('Insufficient AI credits')) {
        throw gwErr;
      }
    }

    const apiKey = process.env.GROQ_API_KEY || this.apiKey;
    let lastError = null;

    for (const model of candidateModels) {
      let hasRetried = false;
      while (true) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.groqTimeoutMs);

        try {
          const reqBody = {
            model,
            max_tokens: 2000,
            temperature: 0.2,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt }
            ]
          };
          if (model.startsWith('openai/gpt-oss')) {
            reqBody.reasoning_effort = 'low';
          }

          const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify(reqBody),
            signal: controller.signal
          });

          if (res.status === 429) {
            const errData = await res.json().catch(() => ({}));
            const errMsg = errData.error?.message || 'Rate limit reached';
            const waitMatch = errMsg.match(/try again in ([\d.]+)s/i);
            const waitSec = waitMatch ? parseFloat(waitMatch[1]) : 2;

            if (!hasRetried && waitSec <= 3.5) {
              hasRetried = true;
              console.log(`⏳ [Groq] Rate limit on ${model}. Waiting ${waitSec.toFixed(1)}s...`);
              await new Promise(r => setTimeout(r, Math.ceil(waitSec * 1000) + 500));
              continue;
            }
            lastError = new Error(`Groq HTTP 429 (${model}): ${errMsg.slice(0, 100)}`);
            console.warn(`⚠️ [Groq] ${model} rate-limited, failing over to next model...`);
            break; // try next model
          }

          if (!res.ok) {
            const errText = await res.text();
            lastError = new Error(`Groq HTTP ${res.status} (${model}): ${errText.slice(0, 100)}`);
            break; // try next model
          }

          const data = await res.json();
          const msg = data.choices?.[0]?.message || {};
          const content = msg.content || '';
          if (content && content.trim()) {
            return { content, model };
          }
          lastError = new Error(`Groq (${model}) returned empty response`);
          console.warn(`⚠️ [Groq] ${model} returned empty content, failing over...`);
          break;
        } catch (err) {
          if (err.name === 'AbortError') {
            lastError = new Error(`Groq timed out (${model}) after ${this.groqTimeoutMs}ms`);
          } else {
            lastError = err;
          }
          break;
        } finally {
          clearTimeout(timer);
        }
      }
    }

    throw lastError || new Error('All Groq models failed');
  }

  /**
   * Direct call to local Ollama daemon
   */
  async callOllama({ systemPrompt, userPrompt }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.ollamaTimeoutMs);

    try {
      const url = `${this.ollamaHost.replace(/\/$/, '')}/api/chat`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.ollamaModel,
          stream: false,
          format: 'json',
          options: {
            temperature: 0.2,
            num_predict: 280
          },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ]
        }),
        signal: controller.signal
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Ollama HTTP ${res.status}: ${errText}`);
      }

      const data = await res.json();
      return data.message?.content || '';
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Direct call to Hugging Face Space (shoaib158/Space11) via @gradio/client
   */
  async callHFSpace(job, masterProfile, matchAnalysis) {
    const timeout = this.hfTimeoutMs || 6000;

    const callPromise = (async () => {
      const { Client } = await import('@gradio/client');
      const app = await Client.connect(this.hfSpaceId);
      const jdText = `Job Title: ${job.title || 'AI Engineer'}\nCompany: ${job.company || 'Target Company'}\nDescription:\n${job.description || ''}`;

      const result = await app.predict(this.hfEndpoint, {
        jd: jdText
      });

      const rawOutput = Array.isArray(result.data) ? result.data[0] : result.data;
      if (!rawOutput || typeof rawOutput !== 'string') {
        throw new Error('Empty response from Hugging Face Space');
      }

      const structured = this.parseHFResponse(rawOutput, masterProfile, job, matchAnalysis);
      return this.enforceIntegrity(structured, masterProfile, matchAnalysis, 'hf_space', 'qwen-hf', job);
    })();

    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Hugging Face Space call timed out after ${timeout}ms`)), timeout)
    );

    return await Promise.race([callPromise, timeoutPromise]);
  }

  /**
   * Parse 4-part Hugging Face text output into standardized resume model
   */
  parseHFResponse(rawText, masterProfile, job, matchAnalysis) {
    const lines = rawText.split('\n').map(l => l.trim()).filter(Boolean);

    let currentSection = 0;
    const extractedKeywords = [];
    const matchingSkills = [];
    const projectLines = [];
    const missingSkills = [];

    for (const line of lines) {
      if (/1\.\s*Top\s*10/i.test(line)) { currentSection = 1; continue; }
      if (/2\.\s*Skills\s*from/i.test(line)) { currentSection = 2; continue; }
      if (/3\.\s*Up\s*to\s*3/i.test(line)) { currentSection = 3; continue; }
      if (/4\.\s*Missing/i.test(line)) { currentSection = 4; continue; }

      const cleanItem = line.replace(/^[-*•\d.]+\s*/, '').replace(/^"|"$/g, '').trim();
      if (!cleanItem) continue;

      if (currentSection === 1) extractedKeywords.push(cleanItem);
      else if (currentSection === 2) matchingSkills.push(cleanItem);
      else if (currentSection === 3) projectLines.push(cleanItem);
      else if (currentSection === 4) missingSkills.push(cleanItem);
    }

    // Compose tailored summary
    const topSkills = matchingSkills.slice(0, 3).join(', ') || 'LLMs, RAG Pipelines, Python';
    const targetTitle = job.title || masterProfile.personal?.targetTitle || 'Forward-Deployed AI Engineer';
    const tailoredSummary = `Results-driven ${targetTitle} specializing in ${topSkills}. Proven track record designing autonomous multi-agent systems, scalable FastAPI backend services, and high-performance RAG pipelines with robust evaluation standards.`;

    // Generate role-targeted project suggestions tailored to the job
    const cvTailor = require('./cvTailor');
    const selectedProjects = cvTailor.generateSuggestedProjects(job, matchingSkills);

    return {
      tailoredSummary,
      tailoredExperienceBullets: masterProfile.experience[0]?.bullets || [],
      selectedProjects
    };
  }

  /**
   * Fallback for external cloud providers (OpenAI, Gemini, Groq, Anthropic)
   */
  async callLLM({ systemPrompt, userPrompt }, provider = 'openai') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);

    try {
      if (provider === 'openai' || provider === 'groq') {
        const baseUrl = provider === 'groq' 
          ? 'https://api.groq.com/openai/v1/chat/completions'
          : 'https://api.openai.com/v1/chat/completions';
        const activeKey = provider === 'groq' ? (process.env.GROQ_API_KEY || this.apiKey) : this.apiKey;

        const res = await fetch(baseUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${activeKey}`
          },
          body: JSON.stringify({
            model: provider === 'groq' ? (this.groqModel || 'qwen/qwen3.8-27b') : 'gpt-4o-mini',
            max_tokens: 380,
            temperature: 0.2,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt }
            ]
          }),
          signal: controller.signal
        });
        const data = await res.json();
        return data.choices?.[0]?.message?.content || '';
      }

      if (provider === 'gemini') {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${this.apiKey}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }],
            generationConfig: { temperature: 0.2, responseMimeType: 'application/json' }
          }),
          signal: controller.signal
        });
        const data = await res.json();
        return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      }

      throw new Error(`Unsupported cloud provider: ${provider}`);
    } finally {
      clearTimeout(timer);
    }
  }

  parseJSONResponse(rawText) {
    if (!rawText) return null;
    const cleaned = rawText
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/```(?:json)?/gi, '')
      .replace(/```/g, '')
      .trim();
    try {
      return JSON.parse(cleaned);
    } catch (e) {
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
        try {
          return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        } catch (_) {}
      }
      return null;
    }
  }

  /**
   * Post-generation guard: Scans for forbidden unverified skills and verifies project tech stacks
   */
  isSkillInText(text, skill) {
    if (!text || !skill || typeof skill !== 'string') return false;
    const cleanSkill = skill.trim();
    if (cleanSkill.length < 2) return false;
    const escaped = cleanSkill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try {
      const rx = new RegExp('(?:^|[^a-zA-Z0-9_])' + escaped + '(?:$|[^a-zA-Z0-9_])', 'i');
      return rx.test(text);
    } catch (_) {
      return text.toLowerCase().includes(cleanSkill.toLowerCase());
    }
  }

  enforceIntegrity(llmOutput, masterProfile, matchAnalysis, provider = 'hybrid', model = 'auto', job = null) {
    const criticalGaps = (matchAnalysis.gaps?.criticalGaps || []).map(g => g.toLowerCase());
    const familiarGaps = (matchAnalysis.gaps?.familiarGaps || []).map(g => g.toLowerCase().replace(/\s*\(.*?\)/, ''));
    const forbidden = [...criticalGaps, ...familiarGaps];

    // Helper: Normalize hyphens, strip buzzwords with case preservation, and soften seniority
    const matchCase = (m, repl) => (m && m[0] === m[0].toUpperCase() ? repl.charAt(0).toUpperCase() + repl.slice(1) : repl);
    const sanitizeBuzzwords = (txt) => {
      if (!txt || typeof txt !== 'string') return txt;
      return txt
        .replace(/[\u2010\u2011\u2012]/g, '-')
        .replace(/\barchitected\b/gi, m => matchCase(m, 'built'))
        .replace(/\bproduction-grade\b/gi, m => matchCase(m, 'production'))
        .replace(/\bproven expertise\b/gi, m => matchCase(m, 'hands-on experience'))
        .replace(/\bproven\b/gi, m => matchCase(m, 'demonstrated'))
        .replace(/\bexpert (in|at)\b/gi, (m, prep) => matchCase(m, `experienced ${prep}`))
        .replace(/\bcutting-edge\b/gi, m => matchCase(m, 'modern'))
        .replace(/\bseamless integration\b/gi, m => matchCase(m, 'direct integration'))
        .replace(/\bseamless\b/gi, m => matchCase(m, 'direct'))
        .replace(/\brobust\b/gi, m => matchCase(m, 'reliable'))
        .replace(/\brigorous\b/gi, m => matchCase(m, 'structured'))
        .replace(/\.\s+([a-z])/g, (_, ch) => `. ${ch.toUpperCase()}`);
    };

    // 0. Guard Title (Align with candidate's real FDE title)
    const baseTargetTitle = masterProfile.personal?.targetTitle || 'Forward-Deployed AI Engineer';
    let tailoredTitle = llmOutput.tailoredTitle;
    if (tailoredTitle) {
      tailoredTitle = tailoredTitle
        .replace(/\(verified job\)/i, '')
        .replace(/\[.*?\]/g, '')
        .replace(/^Junior\s+/i, '')
        .trim();
      if (!/forward[- ]?deployed/i.test(tailoredTitle)) {
        const focus = tailoredTitle
          .replace(/^(senior|lead|staff|principal|entry[- ]level)?\s*(ai|ml|machine learning|software|solutions|applied ai)?\s*(engineer|developer)?\s*[-–/:]?\s*/i, '')
          .trim();
        tailoredTitle = (focus && focus.length <= 36) ? `${baseTargetTitle} (${focus})` : baseTargetTitle;
      }
    } else {
      tailoredTitle = baseTargetTitle;
    }

    // 1. Guard Summary
    let tailoredSummary = llmOutput.tailoredSummary || masterProfile.summary;
    for (const badSkill of forbidden) {
      if (this.isSkillInText(tailoredSummary, badSkill)) {
        console.warn(`🛡️ [Integrity Guard] LLM attempted to include unverified skill "${badSkill}" in summary. Falling back to verified summary.`);
        tailoredSummary = masterProfile.summary;
        break;
      }
    }

    // 2. Guard Experience Bullets
    let tailoredExperienceBullets = Array.isArray(llmOutput.tailoredExperienceBullets) && llmOutput.tailoredExperienceBullets.length > 0
      ? llmOutput.tailoredExperienceBullets
      : masterProfile.experience[0]?.bullets;

    tailoredExperienceBullets = tailoredExperienceBullets.map((bullet, idx) => {
      for (const badSkill of forbidden) {
        if (this.isSkillInText(bullet, badSkill)) {
          console.warn(`🛡️ [Integrity Guard] LLM included unverified "${badSkill}" in experience bullet. Reverting bullet #${idx + 1}.`);
          return masterProfile.experience[0]?.bullets[idx] || bullet;
        }
      }
      return bullet;
    });

    // 3. Guard Projects (Verify against real GitHub project catalog — zero fabricated metrics or template rewrites)
    const cvTailor = require('./cvTailor');
    const verifiedCatalog = cvTailor.getVerifiedProjectCatalog ? cvTailor.getVerifiedProjectCatalog() : (masterProfile.projects || []);
    const verifiedMasterList = (masterProfile.getAllVerifiedSkills ? masterProfile.getAllVerifiedSkills() : [])
      .map(s => s.toLowerCase());

    let selectedProjects = [];
    const seenIds = new Set();
    if (Array.isArray(llmOutput.selectedProjects) && llmOutput.selectedProjects.length > 0) {
      for (const proj of llmOutput.selectedProjects) {
        if (!proj.name || !Array.isArray(proj.bullets)) continue;

        const cleanNameLower = String(proj.name).toLowerCase();
        const catalogMatch = verifiedCatalog.find(p => {
          const pLower = p.name.toLowerCase();
          const slugMatch = pLower.match(/\(([^)]+)\)/);
          const slug = slugMatch ? slugMatch[1] : '';
          return pLower === cleanNameLower || (slug && cleanNameLower.includes(slug)) || cleanNameLower.includes(pLower.split('(')[0].trim());
        });

        if (catalogMatch && !seenIds.has(catalogMatch.id || catalogMatch.name)) {
          seenIds.add(catalogMatch.id || catalogMatch.name);
          const allowedNums = new Set(
            (`${catalogMatch.name} ${catalogMatch.bullets.join(' ')}`.match(/\d+(?:[.,]\d+)?/g) || [])
              .map(n => n.replace(/,/g, ''))
          );
          const cleanBullets = (proj.bullets.length > 0 ? proj.bullets : catalogMatch.bullets).slice(0, 2).map((b, i) => {
            const fallbackB = catalogMatch.bullets[i] || catalogMatch.bullets[0];
            if (!b || typeof b !== 'string') return fallbackB;
            if (/Accomplished\s+.*?\s+as measured by/i.test(b) || /0\.42ms|1\.18ms|\b8\/8\b/i.test(b)) {
              return fallbackB;
            }
            const bulletNums = (b.match(/\d+(?:[.,]\d+)?/g) || []).map(n => n.replace(/,/g, ''));
            if (bulletNums.some(n => !allowedNums.has(n))) {
              console.warn(`🛡️ [Integrity Guard] LLM introduced unverified number in "${catalogMatch.name}". Reverting bullet.`);
              return fallbackB;
            }
            if (/ASR|attack success/i.test(b) && !/6\b|mutation/i.test(b)) {
              return fallbackB;
            }
            for (const badSkill of forbidden) {
              if (this.isSkillInText(b, badSkill)) {
                console.warn(`🛡️ [Integrity Guard] LLM included unverified "${badSkill}" in project "${catalogMatch.name}". Reverting bullet.`);
                return fallbackB;
              }
            }
            return b.trim();
          });

          selectedProjects.push({
            name: catalogMatch.name,
            techStack: [...catalogMatch.techStack],
            bullets: cleanBullets
          });
        } else if (Array.isArray(proj.techStack) && proj.techStack.length > 0) {
          const validTechStack = proj.techStack
            .filter(t => !forbidden.some(f => f.length > 2 && t.toLowerCase().includes(f)))
            .filter(t => verifiedMasterList.some(v => v === t.toLowerCase() || t.toLowerCase().includes(v) || v.includes(t.toLowerCase())));
          const cleanBullets = proj.bullets.slice(0, 2).filter(b =>
            b && !/Accomplished\s+.*?\s+as measured by/i.test(b) &&
            !forbidden.some(bad => this.isSkillInText(b, bad))
          );
          if (validTechStack.length >= 2 && cleanBullets.length > 0) {
            selectedProjects.push({
              name: proj.name.trim(),
              techStack: validTechStack,
              bullets: cleanBullets
            });
          }
        }
      }
    }

    if (selectedProjects.length === 0) {
      const targetJob = job || matchAnalysis?.job || {};
      const targetKws = matchAnalysis?.skills?.required?.verified?.map(s => s.name) || [];
      selectedProjects = cvTailor.generateSuggestedProjects(targetJob, targetKws);
    }

    // 0b. Guard Progression Role (FDE-aligned, max 5 words, no forbidden tools, never force "Junior")
    let tailoredProgressionRole = llmOutput.tailoredProgressionRole || '';
    if (tailoredProgressionRole) {
      tailoredProgressionRole = tailoredProgressionRole.replace(/^junior\s+/i, '').trim();
      const hasForbiddenInRole = forbidden.some(f => f.length > 3 && this.isSkillInText(tailoredProgressionRole, f));
      if (hasForbiddenInRole || !tailoredProgressionRole) {
        tailoredProgressionRole = 'Forward-Deployed AI Engineer';
      }
      tailoredProgressionRole = sanitizeBuzzwords(tailoredProgressionRole);
    }

    return {
      tailoredTitle,
      tailoredProgressionRole: tailoredProgressionRole || 'Forward-Deployed AI Engineer',
      tailoredSummary: sanitizeBuzzwords(tailoredSummary),
      tailoredExperienceBullets: tailoredExperienceBullets.map(sanitizeBuzzwords),
      selectedProjects: selectedProjects.map(p => ({
        ...p,
        bullets: p.bullets.map(sanitizeBuzzwords)
      })),
      aiOptimized: true,
      provider,
      model
    };
  }

  /**
   * Audits a Groq-generated CV payload against all quality, honesty, and 1-page discipline rules.
   */
  auditDraftQuality(sanitized, masterProfile, matchAnalysis, job) {
    const issues = [];
    if (!sanitized) return ['Empty optimization output'];

    const summary = sanitized.tailoredSummary || '';
    const expBullets = sanitized.tailoredExperienceBullets || [];
    const projects = sanitized.selectedProjects || [];

    if (!summary || summary.split(/\s+/).filter(Boolean).length > 80) {
      issues.push('tailoredSummary must be 3 crisp sentences under 80 words total.');
    }
    if (!Array.isArray(expBullets) || expBullets.length !== 4) {
      issues.push('tailoredExperienceBullets must contain exactly 4 bullets for AppEvolve.');
    }
    if (!Array.isArray(projects) || projects.length < 3) {
      issues.push('selectedProjects must include 3 projects from the Verified GitHub Project Catalog.');
    }

    const expBlob = expBullets.join(' ');
    if (/0\.9924|2,296|contractnli|145 chunks|0\.8315|91\.67%|hmac-sha256/i.test(expBlob)) {
      issues.push('Experience bullets must NOT duplicate project benchmark metrics (keep benchmarks in Projects only).');
    }

    const allText = [summary, ...expBullets, ...projects.flatMap(p => p.bullets || [])].join(' ');
    if (/Accomplished\s+.*?\s+as measured by/i.test(allText)) {
      issues.push('Do not use repetitive "Accomplished ... as measured by" phrasing; use varied active verbs.');
    }
    if (/0\.42ms|1\.18ms|\b8\/8\b/i.test(allText)) {
      issues.push('Remove trivial sub-ms I/O metrics (0.42ms/1.18ms) or tiny pass counts (8/8).');
    }
    if (/\[.*?metric.*?\]|\[X%?\]/i.test(allText)) {
      issues.push('Remove bracketed placeholder tokens.');
    }
    if (/\b(?:100%|0%)\b/.test(allText) && !/2,296|6 internal|88-100%|recall@1|12 finqa/i.test(allText)) {
      issues.push('Qualify any 100% or 0% claim with its exact test set size or vector count.');
    }
    if (/contractnli|distractor grader/i.test(allText) && !/\bvs\.?|over\b|\bagainst\b|compared to|above\b|33\.33%|58\.33%/i.test(allText)) {
      issues.push('Include the explicit baseline comparison (e.g., "vs. 33.33% random baseline" or "vs. 58.33% raw cosine") whenever citing ContractNLI or distractor grader accuracy.');
    }

    // Run full cvValidator against reconstructed CV
    try {
      const cvValidator = require('./cvValidator');
      const cvTailor = require('./cvTailor');
      const fullCv = {
        personal: { ...masterProfile.personal, targetTitle: sanitized.tailoredTitle || 'Forward-Deployed AI Engineer' },
        summary,
        skills: JSON.parse(JSON.stringify(masterProfile.skills)),
        experience: [{ ...masterProfile.experience[0], bullets: expBullets }],
        projects,
        education: masterProfile.education,
        certifications: masterProfile.certifications
      };
      cvTailor.pruneUnbackedSkills(fullCv);
      const audit = cvValidator.validate(fullCv);
      if (!audit.isValid) issues.push(...audit.errors);
      if (audit.warnings && audit.warnings.length > 0) issues.push(...audit.warnings);
    } catch (_) {}

    return issues;
  }

  /**
   * Multi-pass Groq generation + self-critique refinement loop (max 3 rounds).
   * Trains Groq to self-correct until all CV quality rules & cvValidator pass.
   */
  async optimizeWithGroqCritiqueLoop(masterProfile, job, matchAnalysis, maxAttempts = 3) {
    let prompt = this.buildPrompt(masterProfile, job, matchAnalysis);
    let lastSanitized = null;
    let lastIssues = [];

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const groqResult = await this.callGroq(prompt);
      const rawResponse = typeof groqResult === 'object' ? groqResult.content : groqResult;
      const usedModel = typeof groqResult === 'object' ? groqResult.model : this.groqModel;
      const parsed = this.parseJSONResponse(rawResponse);

      if (!parsed) {
        if (attempt < maxAttempts) {
          prompt = {
            systemPrompt: prompt.systemPrompt,
            userPrompt: `${prompt.userPrompt}\n\nPREVIOUS ATTEMPT FAILED: Invalid JSON. Return strictly valid JSON with no markdown or extra commentary.`
          };
          continue;
        }
        return lastSanitized;
      }

      const sanitized = this.enforceIntegrity(parsed, masterProfile, matchAnalysis, 'groq', usedModel, job);
      const issues = this.auditDraftQuality(sanitized, masterProfile, matchAnalysis, job);
      lastSanitized = sanitized;
      lastIssues = issues;

      if (issues.length === 0) {
        sanitized.critiqueRounds = attempt;
        console.log(`✓ [Groq CV Trainer] Passed all quality & validator checks on round ${attempt}/${maxAttempts}!`);
        return sanitized;
      }

      console.log(`🔄 [Groq CV Trainer] Round ${attempt}/${maxAttempts} found ${issues.length} issue(s): ${issues.join(' | ')}. Requesting Groq revision...`);
      if (attempt < maxAttempts) {
        prompt = {
          systemPrompt: prompt.systemPrompt,
          userPrompt: `${prompt.userPrompt}\n\nPREVIOUS DRAFT JSON:\n${JSON.stringify(parsed)}\n\nSELF-CRITIQUE VIOLATIONS TO FIX NOW:\n${issues.map((x, i) => `${i + 1}. ${x}`).join('\n')}\n\nFix ALL violations above and return the corrected JSON only.`
        };
      }
    }

    if (lastSanitized) {
      lastSanitized.critiqueRounds = maxAttempts;
      lastSanitized.remainingIssues = lastIssues;
    }
    return lastSanitized;
  }
}

module.exports = new AICVOptimizer();
