const masterProfile = require('./masterProfile');
const jdAnalyzer = require('./jdAnalyzer');
const aiCvOptimizer = require('./aiCvOptimizer');

class CVTailor {
  constructor() {
    this.master = masterProfile;
    this.analyzer = jdAnalyzer;
    this.aiOptimizer = aiCvOptimizer;
  }

  /**
   * Tailor the master profile to perfectly match the target job requirements
   * @param {Object} job - { title: string, company: string, description: string, location: string }
   * @returns {Object} Tailored resume data model with match analysis report
   */
  tailorProfile(job = {}) {
    const title = (job.title || '').trim();
    const company = (job.company || '').trim();
    const desc = (job.description || '').toLowerCase();

    // 1. PERFORM STRUCTURED JD ANALYSIS (Required vs Preferred & Gap Detection)
    const analysis = this.analyzer.analyze(job);

    // Deep clone master profile
    const tailored = JSON.parse(JSON.stringify(this.master));

    // Attach analysis report for downstream audit / tracker / AI model
    tailored.matchAnalysis = analysis;

    // 2. ADAPT TARGET TITLE (Match real candidate title: Forward-Deployed AI Engineer + optional focus area)
    const baseTargetTitle = this.master.personal?.targetTitle || 'Forward-Deployed AI Engineer';
    if (title) {
      const cleanTitle = title
        .replace(/\(verified job\)/i, '')
        .replace(/\(remote\)/i, '')
        .replace(/\(hybrid\)/i, '')
        .replace(/\[.*?\]/g, '')
        .trim();
      const focus = cleanTitle
        .replace(/^(junior|senior|lead|staff|principal|entry[- ]level|forward[- ]?deployed)?\s*(ai|ml|machine learning|software|automation|applied ai|solutions|customer|deployment)?\s*(engineer|developer|specialist)?\s*[-–/:]?\s*/i, '')
        .trim();
      tailored.personal.targetTitle = (focus && focus.length <= 36)
        ? `${baseTargetTitle} (${focus})`
        : baseTargetTitle;
    } else {
      tailored.personal.targetTitle = baseTargetTitle;
    }

    // 3. TARGET KEYWORDS: Prioritize verified required skills first, then preferred
    const requiredVerifiedNames = analysis.skills.required.verified.map(s => s.name);
    const preferredVerifiedNames = analysis.skills.preferred.verified.map(s => s.name);
    const targetKeywords = [...requiredVerifiedNames, ...preferredVerifiedNames];

    // Fallback if JD was unstructured or few skills extracted
    if (targetKeywords.length === 0) {
      targetKeywords.push(...this.extractJDKeywords(desc));
    }

    // 4. PROFESSIONAL SUMMARY — 3 sentences, tailored to the specific job & company
    const topOverlap = targetKeywords.slice(0, 3).join(', ');

    if (topOverlap) {
      const companyTarget = company ? `${company}` : 'the target organization';
      const roleLabel = title
        ? title.replace(/\(verified job\)/i, '').replace(/\[.*?\]/g, '').trim()
        : 'AI engineering';
      tailored.summary = (
        `Forward-Deployed AI Engineer and BS Computer Science student with 2 years of experience shipping production RAG services, LLM evaluation harnesses, and full-stack TypeScript/Python platforms aligned with ${topOverlap}. ` +
        `Built LangGraph corrective RAG pipelines, PyTorch prompt-injection defenses, and containerized Next.js + FastAPI services tailored to ${roleLabel} requirements. ` +
        `Ready to partner with teams at ${companyTarget} to deploy reliable, measurable AI systems in production.`
      );
    }

    // 5. PRIORITIZE VERIFIED SKILLS (Zero injection — strictly re-ordering)
    tailored.skills.generativeAI = this.prioritizeSkills(tailored.skills.generativeAI, targetKeywords);
    tailored.skills.frameworks = this.prioritizeSkills(tailored.skills.frameworks, targetKeywords);
    tailored.skills.mlopsAndCloud = this.prioritizeSkills(tailored.skills.mlopsAndCloud, targetKeywords);
    tailored.skills.languages = this.prioritizeSkills(tailored.skills.languages, targetKeywords);
    tailored.skills.dataScience = this.prioritizeSkills(tailored.skills.dataScience, targetKeywords);

    // 6. DYNAMIC ROLE-TARGETED PROJECT GENERATOR (Suggests projects tailored to the target job)
    tailored.projects = this.generateSuggestedProjects(job, targetKeywords);

    // 7. SKILLS-TO-BULLETS ALIGNMENT RULE: Prune specialized skills not backed by selected projects/experience
    this.pruneUnbackedSkills(tailored);

    return tailored;
  }

  /**
   * Ensures specialized skills (e.g. NetworkX, Pandas, NumPy, PostgreSQL, LangChain)
   * are only printed if backed by the CV's summary, experience, or selected projects.
   */
  pruneUnbackedSkills(tailored) {
    if (!tailored || !tailored.skills) return tailored;
    const corpus = [
      tailored.summary || '',
      ...(tailored.experience || []).flatMap(e => [e.role || '', ...(e.bullets || [])]),
      ...(tailored.projects || []).flatMap(p => [p.name || '', ...(p.techStack || []), ...(p.bullets || [])])
    ].join(' ').toLowerCase();

    const conditionalSkills = new Set(['networkx', 'numpy', 'pandas', 'postgresql', 'langchain']);
    for (const cat of Object.keys(tailored.skills)) {
      if (!Array.isArray(tailored.skills[cat])) continue;
      tailored.skills[cat] = tailored.skills[cat].filter(skill => {
        const sLower = String(skill || '').toLowerCase();
        if (!conditionalSkills.has(sLower)) return true;
        return corpus.includes(sLower);
      });
    }
    return tailored;
  }

  /**
   * Asynchronous profile tailoring with optional AI-powered truthful rewrites
   * Falls back gracefully to deterministic tailorProfile() if AI is offline or unavailable
   */
  async tailorProfileAsync(job = {}, options = {}) {
    // 1. Get verified deterministic baseline
    const tailored = this.tailorProfile(job);

    // 2. If AI is disabled via option, return baseline
    if (options.useAI === false) {
      return tailored;
    }

    // 3. Attempt AI optimization
    try {
      const aiResult = await this.aiOptimizer.optimize(this.master, job, tailored.matchAnalysis);
      if (aiResult) {
        if (aiResult.tailoredTitle) {
          tailored.personal.targetTitle = aiResult.tailoredTitle;
        }

        // Keep verified employer role intact for background checks (only tailor summary, bullets, header, projects)

        // ── NEW: AI-tailored 3-sentence Professional Summary per job ──
        if (aiResult.tailoredSummary) {
          tailored.summary = aiResult.tailoredSummary;
        }

        // ── NEW: AI-rewritten experience bullets targeted to THIS job ──
        if (Array.isArray(aiResult.tailoredExperienceBullets) && aiResult.tailoredExperienceBullets.length > 0) {
          if (tailored.experience[0]) {
            tailored.experience[0].bullets = aiResult.tailoredExperienceBullets;
          }
        }

        if (Array.isArray(aiResult.selectedProjects) && aiResult.selectedProjects.length > 0) {
          tailored.projects = aiResult.selectedProjects;
        }
        tailored.aiEnhanced = true;
        tailored.aiProvider = aiResult.provider;
        tailored.aiModel = aiResult.model;
        console.log(`🤖 [CV Tailor] Enhanced CV with AI (${aiResult.provider}/${aiResult.model})`);
      }
    } catch (e) {
      console.warn('⚠️ [CV Tailor] AI optimization skipped:', e.message);
    }

    this.pruneUnbackedSkills(tailored);
    return tailored;
  }

  /**
   * Single Source of Truth catalog of verified GitHub repositories & scoped benchmarks
   */
  getVerifiedProjectCatalog() {
    return [
      {
        id: 'fde_platform',
        name: 'FDE Enterprise AI Control Plane (unified-enterprise-rag-platform)',
        techStack: ['Next.js', 'TypeScript', 'FastAPI', 'Qdrant', 'Docker'],
        keywords: ['full-stack', 'fullstack', 'next.js', 'react', 'typescript', 'fastapi', 'docker', 'forward deployed', 'fde', 'microservices', 'telemetry', 'backend', 'solutions', 'deployment', 'customer', 'enterprise'],
        bullets: [
          'Built a multi-tenant AI gateway uniting Next.js App Router dashboards, FastAPI SSE microservices, and Qdrant retrieval, sustaining 145 chunks/sec PDF ingestion with per-tenant cost budgets.',
          'Trained a Scikit-Learn intent router reaching 90.0% 5-fold cross-validation accuracy (0.8956 Macro-F1) to dispatch queries across temporal RAG, red-team shield, and policy QA paths.'
        ]
      },
      {
        id: 'crag_fde',
        name: 'Temporal Claim-Diff RAG Engine (corrective-rag-agent)',
        techStack: ['LangGraph', 'PyTorch', 'Qdrant', 'FastAPI', 'Python'],
        keywords: ['rag', 'langgraph', 'langchain', 'qdrant', 'nli', 'pytorch', 'agent', 'agentic', 'contradiction', 'legal', 'fde', 'forward deployed', 'applied ai', 'enterprise'],
        bullets: [
          'Engineered a LangGraph corrective RAG pipeline with a PyTorch Siamese NLI model, reaching 79.06% holdout accuracy on ContractNLI (vs. 33.33% random 3-class baseline) and 91.67% distractor grader accuracy (vs. 58.33% raw cosine).',
          'Implemented chronological amendment supersedence across Qdrant hybrid search (BM25 + dense RRF) with post-generation citation checks in 1.89s end-to-end latency.'
        ]
      },
      {
        id: 'redteam_sec',
        name: 'RAG Red-Team & Eval Harness (rag-evaluation-benchmark-harness)',
        techStack: ['PyTorch', 'SQLite', 'FastAPI', 'Pytest', 'Docker'],
        keywords: ['security', 'red-team', 'evaluation', 'eval', 'benchmark', 'guardrails', 'injection', 'ragas', 'deepeval', 'testing', 'pytorch', 'fde', 'safety'],
        bullets: [
          'Trained a PyTorch Residual MLP injection firewall achieving 0.9924 ROC-AUC (98.21% accuracy, 2.81ms mean inference) across 2,296 unseen SafeGuard and deepset test samples.',
          'Combined Hypothesis adversarial fuzzing with an immutable SQLite HMAC-SHA256 registry, blocking 6 internal attack mutation vectors (ASR reduced from 88-100% to 0% in pytest CI).'
        ]
      },
      {
        id: 'graph_rag',
        name: 'SEC 10-K Enterprise GraphRAG (enterprise-graph-rag)',
        techStack: ['PyTorch', 'NetworkX', 'Python', 'FastAPI', 'Qdrant'],
        keywords: ['graph', 'graphrag', 'knowledge graph', 'networkx', 'transe', 'multi-hop', 'financial', 'sec', 'supply chain', 'pytorch', 'retrieval'],
        bullets: [
          'Combined NetworkX community clustering with a PyTorch TransE Knowledge Graph Embedding model for multi-hop corporate supply-chain traversal across SEC 10-K disclosures.',
          'Achieved 0.8315 MRR (92.73% Hits@3, 72.73% Hits@1) on held-out relation link prediction over structured entity triples.'
        ]
      },
      {
        id: 'multi_agent_mesh',
        name: 'Multi-Agent Orchestration Mesh (enterprise-multi-agent-platform)',
        techStack: ['LangGraph', 'Qdrant', 'FastAPI', 'Docker', 'Python'],
        keywords: ['multi-agent', 'orchestration', 'supervisor', 'critic', 'langgraph', 'autonomous', 'workflow', 'memory', 'qdrant'],
        bullets: [
          'Built a cyclic LangGraph StateGraph swarm coordinating specialized Researcher, Builder, Critic, and Security Auditor agents backed by Qdrant episodic memory.',
          'Integrated a Scikit-Learn supervisor router (81.4% CV accuracy) and score-gated critic review loop inside containerized FastAPI worker services.'
        ]
      },
      {
        id: 'finqa_vision',
        name: 'FinQA Multimodal Table RAG (multimodal-document-vision-rag)',
        techStack: ['PyTorch', 'Python', 'FastAPI', 'NumPy', 'Docker'],
        keywords: ['multimodal', 'vision', 'table', 'ocr', 'finqa', 'financial', 'document', 'arithmetic', 'pytorch'],
        bullets: [
          'Built a PyTorch contrastive table projection head paired with deterministic 2D cell execution to eliminate floating-point arithmetic errors on financial table queries.',
          'Achieved top-1 table alignment across 12 FinQA benchmark tables with deterministic Python execution of year-over-year formulas.'
        ]
      }
    ];
  }

  /**
   * Dynamically generate tailored project suggestions based on target role, company, and JD requirements.
   */
  generateSuggestedProjects(job = {}, targetKeywords = []) {
    const title = (job.title || '').toLowerCase();
    const desc = (job.description || '').toLowerCase();
    const combined = `${title} ${desc} ${(targetKeywords || []).join(' ')}`.toLowerCase();

    const archetypes = this.getVerifiedProjectCatalog();

    // Score archetypes against target role & JD
    const scored = archetypes.map(arch => {
      let score = 0;
      for (const kw of arch.keywords) {
        if (title.includes(kw)) score += 6;
        if (combined.includes(kw)) score += 1;
      }
      return { arch, score };
    });

    // Sort descending by score
    scored.sort((a, b) => b.score - a.score);

    // Pick top 3 distinct projects
    return scored.slice(0, 3).map(item => ({
      name: item.arch.name,
      techStack: [...item.arch.techStack],
      bullets: [...item.arch.bullets]
    }));
  }

  /**
   * Extract key frameworks, libraries, and tools mentioned in the JD
   */
  extractJDKeywords(desc) {
    if (!desc) return [];
    const candidates = [
      'LangChain', 'LangGraph', 'CrewAI', 'AutoGen', 'LlamaIndex',
      'RAG', 'vLLM', 'Ollama', 'DSPy', 'DeepEval', 'Ragas',
      'FastAPI', 'Flask', 'Docker', 'Kubernetes', 'CI/CD',
      'PyTorch', 'TensorFlow', 'Scikit-Learn', 'XGBoost',
      'Qdrant', 'ChromaDB', 'FAISS', 'Pinecone', 'Weaviate',
      'Cohere', 'OpenAI', 'Anthropic', 'Hugging Face',
      'AWS', 'Azure', 'GCP', 'PostgreSQL', 'MongoDB', 'Redis',
      'MLflow', 'Airflow', 'Kafka'
    ];

    const matched = [];
    for (const kw of candidates) {
      const regex = new RegExp(`\\b${kw.replace('+', '\\+')}\\b`, 'i');
      if (regex.test(desc)) {
        matched.push(kw);
      }
    }
    return matched;
  }

  /**
   * Prioritize skills matching target keywords to the front
   */
  prioritizeSkills(skillList, targetKeywords) {
    const list = [...skillList];
    return list.sort((a, b) => {
      const aMatches = targetKeywords.some(k => a.toLowerCase().includes(k.toLowerCase()));
      const bMatches = targetKeywords.some(k => b.toLowerCase().includes(k.toLowerCase()));
      if (aMatches && !bMatches) return -1;
      if (!aMatches && bMatches) return 1;
      return 0;
    });
  }

  /**
   * Generate clean, standard single-column ATS semantic HTML
   * Designed specifically to achieve 95%+ parse accuracy on Workday, Taleo, Greenhouse, and LinkedIn ATS.
   */
  generateATSHTML(tailoredData) {
    const p = tailoredData.personal;

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${escapeHTML(p.fullName)} - ${escapeHTML(p.targetTitle)} Resume</title>
  <style>
    @page {
      size: A4;
      margin: 9mm 12mm 9mm 12mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    body {
      font-family: Arial, Helvetica, "Segoe UI", sans-serif;
      font-size: 9.4pt;
      line-height: 1.3;
      color: #111111;
      background: #ffffff;
      -webkit-font-smoothing: antialiased;
    }
    .header {
      text-align: center;
      margin-bottom: 9px;
      padding-bottom: 5px;
      border-bottom: 1.5px solid #1e293b;
    }
    .name {
      font-size: 17pt;
      font-weight: 700;
      letter-spacing: 0.5px;
      text-transform: uppercase;
      color: #0f172a;
      margin-bottom: 2px;
    }
    .target-title {
      font-size: 10.5pt;
      font-weight: 600;
      color: #2563eb;
      margin-bottom: 3px;
    }
    .contact-line {
      font-size: 8pt;
      color: #475569;
    }
    .contact-line a {
      color: #2563eb;
      text-decoration: none;
      white-space: nowrap;
    }
    .section {
      margin-top: 7px;
      margin-bottom: 6px;
    }
    .section-title {
      font-size: 10pt;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: #0f172a;
      border-bottom: 1px solid #cbd5e1;
      padding-bottom: 1.5px;
      margin-bottom: 4px;
    }
    .summary-text {
      font-size: 8.8pt;
      line-height: 1.35;
      color: #334155;
      text-align: justify;
    }
    .skills-grid {
      display: table;
      width: 100%;
      font-size: 8.4pt;
    }
    .skills-row {
      display: table-row;
      line-height: 1.35;
    }
    .skills-label {
      display: table-cell;
      font-weight: 700;
      color: #1e293b;
      width: 23%;
      padding-bottom: 2px;
    }
    .skills-value {
      display: table-cell;
      color: #334155;
      width: 77%;
      padding-bottom: 2px;
    }
    .job-item, .project-item {
      margin-bottom: 6px;
    }
    .job-header {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      margin-bottom: 1.5px;
    }
    .job-title-company {
      font-size: 9.3pt;
      font-weight: 700;
      color: #0f172a;
    }
    .role-from {
      font-size: 8.7pt;
      font-weight: 600;
      color: #64748b;
    }
    .role-arrow {
      font-size: 8.7pt;
      color: #2563eb;
      font-weight: 700;
      margin: 0 3px;
    }
    .role-to {
      font-size: 9.3pt;
      font-weight: 700;
      color: #0f172a;
    }
    .job-company {
      color: #2563eb;
      font-weight: 600;
    }
    .job-date-loc {
      font-size: 8.2pt;
      font-weight: 500;
      color: #64748b;
      white-space: nowrap;
      margin-left: 8px;
    }
    ul.bullet-list {
      list-style-type: disc;
      margin-left: 15px;
      margin-top: 1.5px;
    }
    ul.bullet-list li {
      font-size: 8.5pt;
      line-height: 1.3;
      color: #334155;
      margin-bottom: 2px;
      text-align: justify;
    }
    .tech-badge {
      font-weight: 600;
      color: #0f172a;
    }
    .edu-item, .cert-item {
      display: flex;
      justify-content: space-between;
      margin-bottom: 3px;
    }
    .cert-list {
      margin-top: 3px;
    }
    .cert-item-text {
      font-size: 8.4pt;
      color: #334155;
      margin-bottom: 1.5px;
    }
  </style>
</head>
<body>

  <!-- Header -->
  <div class="header">
    <div class="name">${escapeHTML(p.fullName)}</div>
    <div class="target-title">${escapeHTML(p.targetTitle)}</div>
    <div class="contact-line">
      ${escapeHTML(p.location)} &nbsp;|&nbsp; 
      ${escapeHTML(p.phone)} &nbsp;|&nbsp; 
      ${escapeHTML(p.email)} &nbsp;|&nbsp; 
      <a href="https://${escapeHTML(p.linkedin)}">${escapeHTML(p.linkedin)}</a> &nbsp;|&nbsp; 
      <a href="https://${escapeHTML(p.github)}">${escapeHTML(p.github)}</a>
    </div>
  </div>

  <!-- Professional Summary -->
  <div class="section">
    <div class="section-title">Professional Summary</div>
    <div class="summary-text">${escapeHTML(tailoredData.summary)}</div>
  </div>

  <!-- Technical Skills -->
  <div class="section">
    <div class="section-title">Technical Skills</div>
    <div class="skills-grid">
      <div class="skills-row">
        <div class="skills-label">Languages:</div>
        <div class="skills-value">${escapeHTML(tailoredData.skills.languages.join(', '))}</div>
      </div>
      <div class="skills-row">
        <div class="skills-label">Generative AI &amp; LLMs:</div>
        <div class="skills-value">${escapeHTML(tailoredData.skills.generativeAI.join(', '))}</div>
      </div>
      <div class="skills-row">
        <div class="skills-label">Frameworks &amp; APIs:</div>
        <div class="skills-value">${escapeHTML(tailoredData.skills.frameworks.join(', '))}</div>
      </div>
      <div class="skills-row">
        <div class="skills-label">MLOps &amp; Cloud:</div>
        <div class="skills-value">${escapeHTML(tailoredData.skills.mlopsAndCloud.join(', '))}</div>
      </div>
      <div class="skills-row">
        <div class="skills-label">Testing &amp; Evaluation:</div>
        <div class="skills-value">${escapeHTML(tailoredData.skills.dataScience.join(', '))}</div>
      </div>
    </div>
  </div>

  <!-- Professional Experience -->
  <div class="section">
    <div class="section-title">Work Experience</div>
    ${tailoredData.experience.map(exp => {
      // Render the role with styled arrow if it contains a progression (→ or ->)
      const roleHasArrow = (exp.role || '').match(/\s*(?:→|->)\s*/);
      let roleHTML;
      if (roleHasArrow) {
        const parts = (exp.role || '').split(/\s*(?:→|->)\s*/);
        const from = escapeHTML((parts[0] || '').trim());
        const to = escapeHTML((parts.slice(1).join(' -> ') || '').trim());
        roleHTML = `<span class="role-from">${from}</span><span class="role-arrow">&#8594;</span><span class="role-to">${to}</span>`;
      } else {
        roleHTML = `<span>${escapeHTML(exp.role)}</span>`;
      }
      return `
      <div class="job-item">
        <div class="job-header">
          <div class="job-title-company">
            ${roleHTML} &nbsp;—&nbsp; <span class="job-company">${escapeHTML(exp.company)}</span>
          </div>
          <div class="job-date-loc">${escapeHTML(exp.period)} &nbsp;|&nbsp; ${escapeHTML(exp.location)}</div>
        </div>
        <ul class="bullet-list">
          ${exp.bullets.map(b => `<li>${escapeHTML(b)}</li>`).join('')}
        </ul>
      </div>
    `;
    }).join('')}
  </div>

  <!-- Key AI Projects -->
  <div class="section">
    <div class="section-title">Key Forward-Deployed AI Projects</div>
    ${tailoredData.projects.map(proj => `
      <div class="project-item">
        <div class="job-header">
          <div class="job-title-company">
            <span>${escapeHTML(proj.name)}</span>
          </div>
          <div class="job-date-loc tech-badge">${escapeHTML(proj.techStack.join(' \u2022 '))}</div>
        </div>
        <ul class="bullet-list">
          ${proj.bullets.map(b => `<li>${escapeHTML(b)}</li>`).join('')}
        </ul>
      </div>
    `).join('')}
  </div>

  <!-- Education & Certifications (Compact Bottom) -->
  <div class="section">
    <div class="section-title">Education &amp; Certifications</div>
    ${tailoredData.education.map(edu => `
      <div class="edu-item">
        <div class="job-title-company">
          <span>${escapeHTML(edu.degree)}</span> &nbsp;—&nbsp; <span class="job-company">${escapeHTML(edu.institution)}</span>
        </div>
        <div class="job-date-loc">${escapeHTML(edu.period)}</div>
      </div>
    `).join('')}
    <div class="cert-list">
      ${tailoredData.certifications.map(cert => `
        <div class="cert-item-text">
          <strong>${escapeHTML(cert.name)}</strong> &nbsp;—&nbsp; ${escapeHTML(cert.issuer)}${cert.date ? ` (${escapeHTML(cert.date)})` : ''}: ${escapeHTML(cert.description)}
        </div>
      `).join('')}
    </div>
  </div>

</body>
</html>`;
  }
}

function escapeHTML(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

module.exports = new CVTailor();
