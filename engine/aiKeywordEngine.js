const fs = require('fs');
const path = require('path');
require('./envLoader');

const SETTINGS_FILE = path.join(__dirname, '..', 'config', 'settings.json');
const PROFILE_FILE = path.join(__dirname, '..', 'config', 'profile.json');
const DATA_PROFILE_FILE = path.join(__dirname, '..', 'data', 'profile.json');
const RESUME_TXT_FILE = path.join(__dirname, '..', 'assets', 'resume.txt');
const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';

class AiKeywordEngine {
  /**
   * Load full candidate context from CV text and profile files
   */
  getCandidateContext() {
    let profile = {};
    let dataProfile = {};
    let resumeText = '';

    if (fs.existsSync(PROFILE_FILE)) {
      try { profile = JSON.parse(fs.readFileSync(PROFILE_FILE, 'utf8')); } catch (_) {}
    }
    if (fs.existsSync(DATA_PROFILE_FILE)) {
      try { dataProfile = JSON.parse(fs.readFileSync(DATA_PROFILE_FILE, 'utf8')); } catch (_) {}
    }
    if (fs.existsSync(RESUME_TXT_FILE)) {
      try { resumeText = fs.readFileSync(RESUME_TXT_FILE, 'utf8'); } catch (_) {}
    }

    const fullName = profile.personal?.fullName || dataProfile.personal?.fullName || 'Candidate';
    const headline = profile.personal?.headline || dataProfile.personal?.targetTitle || profile.summary || 'Software Engineer';
    const totalYears = profile.workExperienceYears?.total || 2;
    const skills = Object.keys(profile.workExperienceYears || {}).filter(k => k !== 'total' && k !== 'default');

    let seniorityTier = 'Junior / Entry-Level (0-2 years)';
    if (totalYears >= 5) seniorityTier = 'Senior / Lead (5+ years)';
    else if (totalYears > 2) seniorityTier = 'Mid-Level (3-4 years)';

    return {
      fullName,
      headline,
      totalYears,
      seniorityTier,
      skills,
      summary: profile.summary || dataProfile.summary || '',
      resumeText: resumeText.slice(0, 2500)
    };
  }

  /**
   * Send candidate profile to AI to generate exact search keywords & job titles
   */
  async generateKeywordsFromProfile() {
    const candidate = this.getCandidateContext();
    console.log(`[AiKeywordEngine] Analyzing candidate profile for ${candidate.fullName} (${candidate.totalYears} yrs, ${candidate.headline})...`);

    const prompt = `You are an elite technical recruiter and AI talent scout.
Analyze the candidate's actual profile, resume, skills, and experience level below.
Extract and generate exactly 10 to 14 precise, realistic job search titles and keywords for this candidate to search for across job boards (LinkedIn, Greenhouse, Ashby, Y Combinator, Wellfound, Remote Boards).

=== CANDIDATE PROFILE ===
Name: ${candidate.fullName}
Headline / Specialty: ${candidate.headline}
Experience Level: ${candidate.totalYears} years (${candidate.seniorityTier})
Key Skills: ${candidate.skills.slice(0, 20).join(', ')}
Candidate Summary:
${candidate.summary}

=== CANDIDATE RESUME EXCERPT ===
${candidate.resumeText.slice(0, 1500)}

=== STRICT RULES ===
1. MUST match candidate's actual technical discipline (do not guess other domains).
2. SENIORITY RULE:
   - If candidate is Junior (<= 2 years), all titles MUST be Junior, Entry-Level, Associate, New Grad, or general mid software/AI titles. NEVER include Senior, Staff, Principal, Lead, or Architect.
   - If candidate is Senior (>= 5 years), titles MUST reflect Senior, Lead, or Staff. NEVER include Intern or Junior.
3. Titles must be realistic search queries used on LinkedIn, Greenhouse, and Ashby (e.g. "AI Engineer", "Python Developer", "Machine Learning Engineer").

Return ONLY a valid JSON array of strings. Do NOT include markdown code fences or any other text.
Example format:
["Title 1", "Title 2", "Title 3", ...]`;

    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
      console.warn('[AiKeywordEngine] GROQ_API_KEY not found, using profile fallback');
      const fallback = this.fallbackKeywords(candidate);
      this.saveKeywordsToSettings(fallback);
      return fallback;
    }

    try {
      const res = await fetch(GROQ_API_URL, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'qwen/qwen3.8-27b',
          messages: [
            { role: 'system', content: 'You are an expert technical talent advisor. Output valid JSON array only.' },
            { role: 'user', content: prompt }
          ],
          temperature: 0.15,
          max_tokens: 400
        })
      });

      if (!res.ok) {
        throw new Error(`Groq HTTP ${res.status}`);
      }

      const data = await res.json();
      const content = data.choices?.[0]?.message?.content || '';
      const cleanJson = content.replace(/```json/gi, '').replace(/```/g, '').trim();
      const titles = JSON.parse(cleanJson);

      if (Array.isArray(titles) && titles.length >= 5) {
        console.log(`[AiKeywordEngine] ✓ AI successfully generated ${titles.length} keywords from profile:`, titles);
        // Save to settings.json
        this.saveKeywordsToSettings(titles);
        return titles;
      }
    } catch (err) {
      console.warn('[AiKeywordEngine] Groq query warning:', err.message);
    }

    const fallback = this.fallbackKeywords(candidate);
    this.saveKeywordsToSettings(fallback);
    return fallback;
  }

  saveKeywordsToSettings(keywords) {
    if (!Array.isArray(keywords) || keywords.length === 0) return;
    try {
      let settings = {};
      if (fs.existsSync(SETTINGS_FILE)) {
        settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      }
      if (!settings.search) settings.search = {};
      settings.search.keywords = keywords;
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf8');
      console.log(`[AiKeywordEngine] ✓ Saved ${keywords.length} AI keywords to settings.json!`);
    } catch (e) {
      console.warn('[AiKeywordEngine] Failed to save keywords to settings:', e.message);
    }
  }

  getActiveKeywords() {
    try {
      if (fs.existsSync(SETTINGS_FILE)) {
        const settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
        if (Array.isArray(settings.search?.keywords) && settings.search.keywords.length > 0) {
          return settings.search.keywords;
        }
      }
    } catch (_) {}
    return this.fallbackKeywords(this.getCandidateContext());
  }

  fallbackKeywords(candidate) {
    const list = [];
    const headline = (candidate.headline || '').toLowerCase();
    const isJunior = candidate.totalYears <= 2;

    if (headline.includes('forward') || headline.includes('fde')) {
      list.push(
        'Forward Deployed Engineer',
        'Forward Deployed AI Engineer',
        'Forward Deployed Software Engineer',
        'AI Solutions Engineer',
        'Applied AI Engineer',
        'Solutions Engineer',
        'Customer Engineer AI',
        'AI Deployment Engineer',
        'Full Stack AI Engineer',
        'AI/ML Engineer'
      );
    } else if (headline.includes('ai') || headline.includes('machine learning')) {
      list.push('Forward Deployed AI Engineer', 'AI Engineer', 'Machine Learning Engineer', 'Python Developer', 'LLM Engineer');
      if (isJunior) {
        list.push('Junior AI Engineer', 'AI Solutions Engineer', 'Applied AI Engineer', 'Software Engineer - New Grad');
      } else {
        list.push('Senior AI Engineer', 'Senior Machine Learning Engineer', 'Lead AI Engineer');
      }
    } else {
      list.push('Software Engineer', 'Backend Engineer', 'Full Stack Engineer', 'Python Developer');
    }
    return list;
  }
}

module.exports = new AiKeywordEngine();
