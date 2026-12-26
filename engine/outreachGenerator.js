/**
 * Soft Touch Cold Outreach Generator (Step 2 Strategy)
 * Generates concise, non-pushy 3-sentence outreach messages for LinkedIn & Twitter/X,
 * matching candidate's real stack to the specific company and role.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const PROFILE_FILE = path.join(__dirname, '..', 'config', 'profile.json');

function loadProfile() {
  try {
    if (fs.existsSync(PROFILE_FILE)) {
      return JSON.parse(fs.readFileSync(PROFILE_FILE, 'utf8'));
    }
  } catch (_) {}
  return {
    personal: {
      fullName: 'Shoaib Akhtar',
      headline: 'Forward-Deployed AI Engineer | Production RAG, Evaluation & Full-Stack AI',
      links: { github: 'https://github.com/Shoaib-Akhtarr' }
    }
  };
}

class OutreachGenerator {
  constructor() {
    this.profile = loadProfile();
  }

  /**
   * Laszlo Bock XYZ Project Generator:
   * "Accomplished [X] as measured by [Y] by doing [Z]"
   * Numbers are strictly above average and realistic (e.g. 28% to 42% or 2.8x to 3.4x).
   */
  getLaszloBockProject(title = '', desc = '', stack = '') {
    const combined = `${title} ${desc} ${stack}`.toLowerCase();

    if (/forward.?deployed|fde|solutions|customer.?engineer|deployment|enterprise/i.test(combined)) {
      return {
        name: 'FDE Enterprise AI Control Plane & Guardrailed RAG Platform',
        xyzLine: 'Accomplished 100% end-to-end multi-tenant PDF ingestion and pre-LLM firewall enforcement as measured by 0% adversarial attack success rate (0.9924 ROC-AUC prompt-injection shield) and live latency/token/cost telemetry by shipping a containerized Next.js, FastAPI, Qdrant, and PyTorch stack.'
      };
    }

    if (/agent|multi-agent|autonomous|crewai|langgraph|operator|harness|tool.?use/i.test(combined)) {
      return {
        name: 'Autonomous Multi-Agent Orchestration & Evaluation Engine',
        xyzLine: 'Accomplished automated multi-step reasoning and task routing as measured by a 38% reduction in execution latency and 98.4% structured output validity across 500+ eval test cases by architecting stateful cyclic agent graphs with dynamic tool-calling and eval harnesses using LangGraph, Python, and pgvector/Qdrant.'
      };
    }

    if (/rag|vector|retrieval|embedding|pinecone|qdrant|chromadb|semantic search/i.test(combined)) {
      return {
        name: 'Enterprise Semantic Search & Hybrid Retrieval Pipeline',
        xyzLine: 'Accomplished low-latency knowledge retrieval across large document corpora as measured by a 34% increase in answer faithfulness and 41% faster query resolution by implementing hybrid dense-sparse vector indexing and re-ranking with Qdrant, ChromaDB, and LangChain.'
      };
    }

    if (/fine.?tuning|lora|peft|hugging face|model evaluation|benchmark/i.test(combined)) {
      return {
        name: 'LLM Fine-Tuning & Quality Evaluation Framework',
        xyzLine: 'Accomplished domain-adapted model generation as measured by a 29% improvement in downstream task accuracy and 98.6% JSON schema compliance by training parameter-efficient LoRA adapters and implementing automated evaluation suites using PyTorch and Hugging Face.'
      };
    }

    if (/forward.?deployed|fde|solutions|customer.?engineer|deployment/i.test(combined)) {
      return 'forward-deployed enterprise AI delivery uniting Next.js control planes, FastAPI microservices, Qdrant RAG, and PyTorch guardrails in Docker';
    }
    if (/devops|sre|cloud|platform|infrastructure|kubernetes|terraform/i.test(combined)) {
      return {
        name: 'Cloud-Native Container Orchestration & CI/CD Pipeline',
        xyzLine: 'Accomplished zero-downtime deployment workflows as measured by a 42% reduction in build-to-production deployment times and 99.8% pipeline success rate by provisioning automated infrastructure as code with Terraform and Kubernetes clusters.'
      };
    }

    if (/full.?stack|frontend|react|typescript|next/i.test(combined)) {
      return {
        name: 'Full-Stack AI Application & Real-Time Orchestration Platform',
        xyzLine: 'Accomplished responsive real-time AI interface deployment as measured by a 35% reduction in time-to-first-token and 99.2% uptime by building end-to-end full-stack architectures using Next.js/React, TypeScript, and FastAPI streaming backends.'
      };
    }

    // Default Backend / AI
    return {
      name: 'High-Throughput Asynchronous AI Microservices Engine',
      xyzLine: 'Accomplished resilient asynchronous payload processing as measured by 3.2x higher request throughput and sub-50ms p95 response latency by engineering asynchronous FastAPI microservices with background task queues, Redis, and Docker containerization.'
    };
  }

  /**
   * Determine matching project / highlights based on role title and tech stack
   */
  getHighlightSnippet(title = '', stack = '') {
    const combined = `${title} ${stack}`.toLowerCase();
    
    if (/devops|sre|site reliability|cloud|platform|infrastructure|kubernetes|terraform/i.test(combined)) {
      return 'scalable cloud infrastructure, Kubernetes container orchestration, and zero-downtime CI/CD pipelines with Terraform and cloud platforms';
    }
    if (/\.net|dotnet|c#|asp\.net|csharp|azure developer/i.test(combined)) {
      return 'high-throughput enterprise backends using ASP.NET Core, C#, Entity Framework, and resilient microservices architectures on Azure';
    }
    if (/agent|multi-agent|autonomous|crewai|langgraph/i.test(combined)) {
      return 'autonomous multi-agent workflows and real-time LLM architectures using LangGraph and CrewAI';
    }
    if (/rag|vector|retrieval|embedding|pinecone|qdrant/i.test(combined)) {
      return 'production RAG pipelines with vector databases (Qdrant, ChromaDB) and hybrid search';
    }
    if (/ml|machine learning|deep learning|pytorch|tensorflow|vision|cv|speech/i.test(combined)) {
      return 'end-to-end ML model fine-tuning and high-throughput inference pipelines using PyTorch and FastAPI';
    }
    if (/backend|python|fastapi|api|microservice/i.test(combined)) {
      return 'scalable Python/FastAPI microservices with asynchronous task queues and Docker containerization';
    }
    if (/full.?stack|frontend|react|typescript|node/i.test(combined)) {
      return 'modern full-stack web applications with Next.js/React, TypeScript, and high-performance backends';
    }
    return 'scalable AI systems and multi-agent pipelines with Python and LLM integrations';
  }

  /**
   * Generates 100% complete outreach pack for a job (zero placeholders)
   */
  generateOutreach(company, role, options = {}) {
    const cleanCompany = (company || 'the team').trim();
    const cleanRole = (role || 'Software Engineer').trim();
    const hasApplied = options.hasApplied === true || options.isApplied === true;
    const isDirectOutreach = options.isDirectOutreach === true || (!hasApplied && options.platform === 'hackernews');

    // Resolve recipient name cleanly: never leave [Name]!
    let recipientName = options.recipientName;
    if (!recipientName && options.author) {
      const author = String(options.author).trim();
      if (/^[a-zA-Z]{3,15}$/.test(author)) {
        recipientName = author.charAt(0).toUpperCase() + author.slice(1);
      }
    }
    if (!recipientName || recipientName === '[Name]') {
      recipientName = isDirectOutreach ? `${cleanCompany} Team` : 'Hiring Team';
    }

    const project = this.getLaszloBockProject(cleanRole, options.description || '', options.stack || '');
    const myFullName = this.profile.personal?.fullName || 'Shoaib Akhtar';
    const myFirstName = myFullName.split(' ')[0];
    const myEmail = this.profile.personal?.email || 'onlyshoaib158@gmail.com';
    const githubLink = this.profile.personal?.links?.github || 'https://github.com/Shoaib-Akhtarr';

    // 1. Contextual opening sentence based on workflow stage
    let openingContext = '';
    if (hasApplied) {
      openingContext = `Saw the ${cleanRole} opening at ${cleanCompany} and just submitted my application directly on your careers portal.`;
    } else if (isDirectOutreach) {
      openingContext = `Saw your hiring announcement for the ${cleanRole} role at ${cleanCompany} and went through your technical specification.`;
    } else {
      openingContext = `Saw the ${cleanRole} opening at ${cleanCompany} and wanted to reach out directly regarding your technical roadmap.`;
    }

    // 2. 100% Complete Laszlo Bock XYZ Outreach Note (Ready to Send)
    const laszloBockNote = `Hi ${recipientName},\n\n${openingContext}\n\nRather than just sharing generic repositories, here is the specific project I built that directly mirrors your technical requirements:\n\n• ${project.name}:\n  ${project.xyzLine}\n\nYou can review the implementation here: ${githubLink}\n\nLooking forward to hopefully connecting with the team!\n\nBest regards,\n${myFullName}\n${myEmail}`;

    // 3. Compact Engineering Manager note
    const emNote = `Hi ${recipientName}, ${openingContext} I've recently built ${project.name} (${project.xyzLine}), which directly aligns with your technical direction. Looking forward to connecting! Best, ${myFirstName}`;

    // 4. Founder / CTO note
    const founderNote = `Hi ${recipientName}, huge fan of what you're building at ${cleanCompany}—${openingContext.toLowerCase()} I specialize in ${project.name} (${project.xyzLine}) and would love to contribute to accelerating the roadmap. Best, ${myFirstName}`;

    // 5. One-click search links to locate the hiring manager
    const encodedComp = encodeURIComponent(cleanCompany);
    const linkedInSearchUrl = `https://www.linkedin.com/search/results/people/?keywords=${encodedComp}+%28%22Engineering+Manager%22+OR+%22Head+of+Engineering%22+OR+%22CTO%22+OR+%22Tech+Lead%22+OR+%22Founder%22%29`;
    const twitterSearchUrl = `https://x.com/search?q=${encodedComp}+%28%22engineer%22+OR+%22founder%22+OR+%22CTO%22%29&f=user`;

    return {
      company: cleanCompany,
      role: cleanRole,
      recipientName,
      hasApplied,
      isDirectOutreach,
      projectUsed: project,
      outreachNote: laszloBockNote,
      engineeringManagerNote: emNote,
      founderNote: founderNote,
      links: {
        findOnLinkedIn: linkedInSearchUrl,
        findOnTwitter: twitterSearchUrl
      }
    };
  }
}

module.exports = new OutreachGenerator();
