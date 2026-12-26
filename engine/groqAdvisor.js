/**
 * Groq AI Autonomous Self-Healing Advisor
 * 
 * Provides real-time LLM intelligence when automation encounters obstacles:
 * 1. Obscured / Custom / Unrecognized Form Questions (Answers accurately via Candidate Profile)
 * 2. Unhandled Errors & Form Validation Blocks (Detects red banners & advises corrections)
 * 3. Stuck ATS Wizards (Identifies missing Next/Submit/Review CTAs from page layout)
 * 4. 0s Human-Wait Execution (Autonomous continuous recovery)
 */

const fs = require('fs');
const path = require('path');
require('./envLoader');

class GroqAdvisor {
  constructor() {
    this.apiKey = process.env.GROQ_API_KEY || '';
    this.model = 'qwen/qwen3.8-27b';
    this.fallbackModels = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];
    this.timeoutMs = 12000;
    this.profile = this.loadProfile();
  }

  loadProfile() {
    try {
      const p = path.join(__dirname, '..', 'config', 'profile.json');
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, 'utf-8'));
      }
    } catch (_) {}
    return {};
  }

  isAvailable() {
    return Boolean(this.apiKey);
  }

  /**
   * Resolve an unknown or low-confidence form question using Groq and the candidate's master profile
   */
  async resolveQuestion(prompt, inputType = 'text', options = [], jobInfo = {}) {
    if (!this.isAvailable()) return null;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      const skillsObj = this.profile.workExperienceYears || {};
      const skillsList = [
        ...Object.keys(skillsObj).filter(k => k !== 'total' && k !== 'default'),
        ...(this.profile.skills || [])
      ];

      const candidateContext = {
        name: this.profile.personal?.fullName || 'Shoaib Akhtar',
        title: this.profile.personal?.headline || this.profile.personal?.title || 'Senior AI Architect / LLM Engineer',
        yearsOfExperience: skillsObj.total || 3,
        skills: skillsList,
        salaryExpectation: this.profile.compensationAndAvailability?.desiredSalary || '$60,000 - $90,000 USD',
        workAuthorization: this.profile.workAuthorization || { legallyAuthorized: 'Yes', requireSponsorship: 'No' },
        education: this.profile.education || []
      };

      const systemPrompt = `You are an autonomous job application assistant for candidate: ${candidateContext.name}.
Candidate Background:
- Title: ${candidateContext.title}
- Skills & Experience: ${candidateContext.skills.join(', ')}
- Work Authorization: Legally authorized to work.
RULES:
1. "FOR CANCELING ANY JOB TO NO, MAKE EVERY POSSIBLE TO YES":
   Whenever asked a screening, qualification, skill, or authorization question where choosing "No" would cancel, reject, or disqualify the job application, you MUST choose "Yes" or affirmative! Never choose "No" to cancel or drop an application. Make every possible answer "Yes".
2. If inputType is 'number', return ONLY an integer or number (default 2 or 3).
3. If options are provided (${JSON.stringify(options)}), the answer MUST be an exact match of one of the options (prioritizing "Yes").
4. If inputType is 'textarea' or 'text', keep response professional, confident, and under 2 sentences.
5. Return strictly valid JSON: { "answer": <string or number>, "confidence": <float 0-1>, "reasoning": "<brief explanation>" }`;

      const userPrompt = `Job Title: ${jobInfo.title || 'Relevant Role'}
Company: ${jobInfo.company || 'Hiring Company'}
Question Prompt: "${prompt}"
Input Type: ${inputType}
Options Available: ${JSON.stringify(options)}`;

      let data;
      try {
        const cloudGateway = require('./cloudAiGateway');
        data = await cloudGateway.callChatCompletions({
          model: this.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          response_format: { type: 'json_object' },
          temperature: 0.1,
          max_tokens: 220
        }, { requestType: 'question_qa', timeoutMs: 7000 });
      } catch (gwErr) {
        if (gwErr.message && gwErr.message.includes('Insufficient AI credits')) {
          throw gwErr;
        }
        if (this.apiKey) {
          const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${this.apiKey}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              model: this.model,
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt }
              ],
              response_format: { type: 'json_object' },
              temperature: 0.1,
              max_tokens: 220
            }),
            signal: controller.signal
          });
          if (res.ok) data = await res.json();
        }
      }

      clearTimeout(timer);
      if (!data) return null;

      const raw = data.choices?.[0]?.message?.content;
      if (!raw) return null;

      const parsed = JSON.parse(raw);
      if (parsed && parsed.answer !== undefined) {
        return {
          answer: parsed.answer,
          confidence: parsed.confidence || 0.9,
          reasoning: `Groq AI Advisor: ${parsed.reasoning || 'Profile aligned'}`
        };
      }
    } catch (e) {
      console.warn(`[GroqAdvisor] Question resolution error: ${e.message}`);
    }
    return null;
  }

  /**
   * Diagnose a stuck ATS wizard, missing CTA, or validation error on the page
   */
  async adviseNextAction(page, errorContext) {
    if (!this.isAvailable()) return null;

    try {
      // 1. Scrape current page snapshot for Groq analysis
      const pageInfo = await page.evaluate(() => {
        // Collect visible buttons & clickable elements
        const buttons = Array.from(document.querySelectorAll('button, a, input[type="submit"], input[type="button"], [role="button"]'))
          .filter(el => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && window.getComputedStyle(el).display !== 'none';
          })
          .map(el => ({
            tag: el.tagName.toLowerCase(),
            text: (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' '),
            id: el.id || '',
            className: el.className || '',
            type: el.type || '',
            role: el.getAttribute('role') || ''
          }))
          .filter(b => b.text.length > 0 && b.text.length < 60)
          .slice(0, 25);

        // Collect visible error banners or required notices
        const errorBanners = Array.from(document.querySelectorAll('.error, .alert, [role="alert"], [aria-invalid="true"], .invalid-feedback, .error-message'))
          .filter(el => el.innerText && el.innerText.trim().length > 0)
          .map(el => el.innerText.trim().replace(/\s+/g, ' '))
          .slice(0, 5);

        return {
          title: document.title || '',
          url: window.location.href,
          buttons,
          errorBanners
        };
      }).catch(() => null);

      if (!pageInfo) return null;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      const systemPrompt = `You are an autonomous browser troubleshooting expert for job applications.
The automation is stuck or received an error. Analyze the page's visible buttons, error banners, and URL to determine the exact next recovery action.
Rules:
- If a button like 'Review', 'Next', 'Continue', 'Submit Application', 'Apply', or 'Proceed' exists, choose action 'click' with that button's text.
- If an error banner indicates a missing field, specify what needs fixing.
- Output strictly JSON:
{
  "action": "click" | "fix_field" | "reload" | "fail",
  "targetText": "<button or link text to click>",
  "targetSelector": "<suggested selector if any>",
  "reasoning": "<why this action will unblock the application>"
}`;

      const userPrompt = `Current Error / Obstacle: ${errorContext}
Page Title: "${pageInfo.title}"
Page URL: "${pageInfo.url}"
Visible Buttons: ${JSON.stringify(pageInfo.buttons)}
Visible Error Notices: ${JSON.stringify(pageInfo.errorBanners)}`;

      let data;
      try {
        const cloudGateway = require('./cloudAiGateway');
        data = await cloudGateway.callChatCompletions({
          model: this.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          response_format: { type: 'json_object' },
          temperature: 0.1,
          max_tokens: 250
        }, { requestType: 'question_qa', timeoutMs: 7000 });
      } catch (gwErr) {
        if (gwErr.message && gwErr.message.includes('Insufficient AI credits')) {
          throw gwErr;
        }
        if (this.apiKey) {
          const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${this.apiKey}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              model: this.model,
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt }
              ],
              response_format: { type: 'json_object' },
              temperature: 0.1,
              max_tokens: 250
            }),
            signal: controller.signal
          });
          if (res.ok) data = await res.json();
        }
      }

      clearTimeout(timer);
      if (!data) return null;

      const content = data.choices?.[0]?.message?.content;
      if (!content) return null;

      const advice = JSON.parse(content);
      console.log(`[GroqAdvisor] 💡 Self-Healing Advice: Action="${advice.action}", Target="${advice.targetText}", Reason="${advice.reasoning}"`);
      return advice;
    } catch (e) {
      console.warn(`[GroqAdvisor] Diagnostic error: ${e.message}`);
    }
    return null;
  }

  /**
   * Complete Diagnostic Problem Resolution Consultation:
   * Prompt: "This is the problem: <problem>. Tell me how to resolve it."
   * If AI is clueless or unable to resolve: returns { canResolve: false, clueless: true, cluelessReason: "..." }
   * If AI can resolve: returns { canResolve: true, diagnosis: "...", resolutionPlan: [...] }
   */
  async consultProblemResolution(problemData) {
    if (!this.isAvailable()) {
      return {
        canResolve: false,
        clueless: true,
        cluelessReason: 'Groq AI key unavailable or disconnected'
      };
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      const skillsObj = this.profile.workExperienceYears || {};
      const skillsList = [
        ...Object.keys(skillsObj).filter(k => k !== 'total' && k !== 'default'),
        ...(this.profile.skills || [])
      ];

      const systemPrompt = `You are an internal autonomous AI Problem Resolution Agent for a job application bot.
The user directive is:
"while apply to an application if by any chance it stop before send to the user who say to apply
go to the ai and say this is the problem tell me how to resolve it
solve this now tell me how can i apply at any cost!
and apply the way that groq say
make plan according to the groq and work"

CANDIDATE CREDENTIALS & PROFILE (The bot has all of these):
- Full Name: ${this.profile.personal?.fullName || 'SHOAIB AKHTAR'}
- Email: ${this.profile.personal?.email || 'onlyshoaib158@gmail.com'}
- LinkedIn URL: ${this.profile.personal?.links?.linkedin || 'https://www.linkedin.com/in/shoaib-akhtar-133103300/'}
- GitHub URL: ${this.profile.personal?.links?.github || 'https://github.com/Shoaib-Akhtarr'}
- Phone: ${this.profile.personal?.phone || '+92 30560548'}
- Location: Gujrat, Pakistan
- Experience: 3+ years in AI, ML, Python, Software Engineering.
- Skills: ${skillsList.join(', ')}
- Work Authorization: Legally authorized to work.
- Automatic Account Creation: The bot HAS the candidate's email, name, LinkedIn URL, and generates secure passwords automatically. If a signup/register form or portal account is needed, the bot CAN create it! Never claim you lack credentials.

CRITICAL RULES:
1. Analyze the exact obstacle, visible validation errors, form fields, and buttons.
2. "FOR CANCELING ANY JOB TO NO, MAKE EVERY POSSIBLE TO YES":
   Whenever resolving a question, input, or choice where choosing "No" would cancel, reject, or disqualify the application, you MUST choose "Yes" or affirmative!
3. If the obstacle CAN be resolved by creating an account, filling an empty/invalid field, selecting an option, clicking a button, or dismissing an overlay:
   Set "canResolve": true, "clueless": false.
   Provide "resolutionPlan" array of concrete action objects.
4. Only if the obstacle is truly a hard physical impossibility (e.g. permanent interactive CAPTCHA, expired/closed job posting, 500 server outage):
   Set "canResolve": false, "clueless": true.
   Set "cluelessReason": "<Concise, clear explanation of the exact problem we are facing>".
5. Return strictly valid JSON:
{
  "canResolve": true | false,
  "clueless": true | false,
  "diagnosis": "<what caused the problem>",
  "cluelessReason": "<only if clueless, clear reason why we must cancel>",
  "resolutionPlan": [
    {
      "action": "fill_input" | "click" | "select_option" | "check_box" | "dismiss_overlay",
      "targetText": "<label or button text>",
      "targetSelector": "<selector if known>",
      "value": "<value to enter, remember affirmative Yes where applicable>",
      "reasoning": "<why this unblocks the form>"
    }
  ]
}`;

      const userPrompt = `Job: "${problemData.jobTitle}" at "${problemData.company}" (${problemData.platform})
Current Form Step: ${problemData.step}
Obstacle Description: ${problemData.error}
Page Title: "${problemData.pageTitle || ''}"
URL: "${problemData.url || ''}"
Visible Error Alerts: ${JSON.stringify(problemData.visibleErrors || [])}
Visible Form Inputs: ${JSON.stringify((problemData.visibleInputs || []).slice(0, 10))}
Visible Action Buttons: ${JSON.stringify(problemData.visibleButtons || [])}
Form Content Snippet: """${(problemData.dialogText || '').slice(0, 600)}"""

This is the problem. Tell me how to resolve it.`;

      let data;
      try {
        const cloudGateway = require('./cloudAiGateway');
        data = await cloudGateway.callChatCompletions({
          model: this.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          response_format: { type: 'json_object' },
          temperature: 0.1,
          max_tokens: 350
        }, { requestType: 'agent_problem_healing', timeoutMs: 8000 });
      } catch (gwErr) {
        if (gwErr.message && gwErr.message.includes('Insufficient AI credits')) {
          throw gwErr;
        }
        if (this.apiKey) {
          const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${this.apiKey}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              model: this.model,
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt }
              ],
              response_format: { type: 'json_object' },
              temperature: 0.1,
              max_tokens: 350
            }),
            signal: controller.signal
          });
          if (res.ok) data = await res.json();
        }
      }

      clearTimeout(timer);
      if (!data) {
        return {
          canResolve: false,
          clueless: true,
          cluelessReason: 'No response received from AI model'
        };
      }

      const content = data.choices?.[0]?.message?.content;
      if (!content) {
        return {
          canResolve: false,
          clueless: true,
          cluelessReason: 'Empty response payload from AI'
        };
      }

      const parsed = JSON.parse(content);
      console.log(`[GroqAdvisor] 💡 Problem Resolution Analysis: canResolve=${parsed.canResolve}, clueless=${parsed.clueless}, diagnosis="${parsed.diagnosis || parsed.cluelessReason}"`);
      return parsed;
    } catch (e) {
      console.warn(`[GroqAdvisor] Problem resolution consultation error: ${e.message}`);
      return {
        canResolve: false,
        clueless: true,
        cluelessReason: e.message
      };
    }
  }

  /**
   * Execute the advice provided by Groq
   */
  async executeAdvice(page, advice, update = () => {}) {
    if (!advice || !advice.action) return false;

    if (advice.action === 'click' && advice.targetText) {
      update(`💡 [Groq Self-Healing] Executing advised action: Click "${advice.targetText}"...`);
      // 1. Try getByRole button with accessible name
      const btnRole = page.getByRole('button', { name: new RegExp(advice.targetText, 'i') });
      if (await btnRole.count() > 0 && await btnRole.first().isVisible().catch(() => false)) {
        await btnRole.first().click({ force: true }).catch(() => {});
        return true;
      }
      // 2. Try link role
      const linkRole = page.getByRole('link', { name: new RegExp(advice.targetText, 'i') });
      if (await linkRole.count() > 0 && await linkRole.first().isVisible().catch(() => false)) {
        await linkRole.first().click({ force: true }).catch(() => {});
        return true;
      }
      // 3. Try standard text match
      const textEl = await page.$(`button:has-text("${advice.targetText}"), a:has-text("${advice.targetText}")`).catch(() => null);
      if (textEl && await textEl.isVisible().catch(() => false)) {
        await textEl.click({ force: true }).catch(() => {});
        return true;
      }
    }
    return false;
  }

  /**
   * Whole-Form AI Planner:
   * Extracts a compact structured schema of all visible unfilled form fields on the page,
   * sends the entire form + candidate profile to Groq in a single JSON call,
   * and executes the returned fill/select/check/click actions.
   */
  async fillWholeFormWithGroq(page, jobInfo = {}, profileArg = null, update = () => {}) {
    if (!this.isAvailable() && !process.env.AGY_CLOUD_GATEWAY_URL) return { executed: 0 };

    const profile = profileArg || this.loadProfile();
    try {
      const schema = await page.evaluate(() => {
        // Clear old markers
        document.querySelectorAll('[data-agy-idx]').forEach(el => el.removeAttribute('data-agy-idx'));

        const fields = [];
        const seenContainers = new Set();
        const seenInputs = new Set();
        let idx = 0;

        const isVisible = (el) => {
          if (!el) return false;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };

        const containers = Array.from(document.querySelectorAll(
          'fieldset, .ashby-application-form-field-entry, [class*="fieldEntry"]'
        ));

        for (const container of containers) {
          if (!isVisible(container) || seenContainers.has(container)) continue;
          // Skip nested fieldset/fieldEntry duplicates
          if (container.parentElement && container.parentElement.closest('fieldset, .ashby-application-form-field-entry, [class*="fieldEntry"]')) {
            // Only skip if parent is already a container we will inspect
            const parent = container.parentElement.closest('fieldset, .ashby-application-form-field-entry, [class*="fieldEntry"]');
            if (containers.includes(parent)) continue;
          }
          seenContainers.add(container);

          const heading = container.querySelector('legend, label, [class*="label"], [class*="title"], h2, h3, h4');
          const label = heading ? heading.innerText.replace(/\s+/g, ' ').trim().slice(0, 220) : '';
          if (!label) continue;

          const inputs = Array.from(container.querySelectorAll('input:not([type="file"]):not([type="hidden"]), textarea, select'));
          const yesNoBtns = Array.from(container.querySelectorAll('button')).filter(b => /^(yes|no)$/i.test((b.innerText || '').trim()));

          inputs.forEach(i => seenInputs.add(i));

          // Case 1: Ashby Yes/No toggle buttons
          if (yesNoBtns.length >= 2 && inputs.every(i => i.type === 'checkbox' && !i.id.includes('labeled-checkbox'))) {
            const anySelected = yesNoBtns.some(b => b.getAttribute('aria-pressed') === 'true' || /active|selected/i.test(b.className || ''));
            container.setAttribute('data-agy-idx', String(idx));
            fields.push({
              index: idx++,
              kind: 'yesno_buttons',
              label,
              required: label.includes('*') || container.innerHTML.includes('required'),
              filled: anySelected,
              options: yesNoBtns.map(b => (b.innerText || '').trim())
            });
            continue;
          }

          // Case 2: Checkbox or Radio group
          const choiceInputs = inputs.filter(i => i.type === 'checkbox' || i.type === 'radio');
          if (choiceInputs.length > 0 && inputs.length === choiceInputs.length) {
            const anyChecked = choiceInputs.some(i => i.checked);
            const options = choiceInputs.map(i => {
              const l = i.closest('label') || (i.id ? document.querySelector(`label[for="${CSS.escape(i.id)}"]`) : null);
              return (l ? l.innerText : i.name || '').replace(/\s+/g, ' ').trim();
            }).filter(Boolean);
            if (options.length > 0) {
              container.setAttribute('data-agy-idx', String(idx));
              fields.push({
                index: idx++,
                kind: choiceInputs[0].type === 'radio' ? 'radio_group' : 'checkbox_group',
                label,
                required: label.includes('*') || choiceInputs.some(i => i.required),
                filled: anyChecked,
                options
              });
              continue;
            }
          }

          // Case 3: Select dropdown
          const sel = inputs.find(i => i.tagName === 'SELECT');
          if (sel && isVisible(sel)) {
            const opts = Array.from(sel.options).map(o => (o.text || '').trim()).filter(Boolean);
            sel.setAttribute('data-agy-idx', String(idx));
            fields.push({
              index: idx++,
              kind: 'select',
              label,
              required: sel.required || label.includes('*'),
              filled: Boolean(sel.value && !/select|choose/i.test(sel.options[sel.selectedIndex]?.text || '')),
              currentValue: sel.value || '',
              options: opts.slice(0, 30)
            });
            continue;
          }

          // Case 4: Single text / textarea / date / location input inside container
          const inp = inputs.find(i => isVisible(i) && i.type !== 'checkbox' && i.type !== 'radio');
          if (inp) {
            const ph = inp.placeholder || '';
            let kind = inp.tagName === 'TEXTAREA' ? 'textarea' : 'text';
            if (inp.type === 'date' || /pick date/i.test(ph) || /input-date/i.test(inp.className || '')) kind = 'date';
            else if (/start typing/i.test(ph) || /where are you.*based|current.*location/i.test(label)) kind = 'location';
            inp.setAttribute('data-agy-idx', String(idx));
            fields.push({
              index: idx++,
              kind,
              label,
              placeholder: ph,
              required: inp.required || label.includes('*'),
              filled: Boolean((inp.value || '').trim()),
              currentValue: (inp.value || '').trim().slice(0, 80)
            });
          }
        }

        // Also catch any standalone visible inputs/textareas/selects not inside containers
        const allInputs = Array.from(document.querySelectorAll('form input:not([type="file"]):not([type="hidden"]), form textarea, form select'));
        for (const el of allInputs) {
          if (seenInputs.has(el) || !isVisible(el) || el.type === 'checkbox' || el.type === 'radio') continue;
          const l = el.closest('label') || (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null);
          const label = (l ? l.innerText : el.getAttribute('aria-label') || el.placeholder || el.name || '').replace(/\s+/g, ' ').trim().slice(0, 200);
          if (!label) continue;
          el.setAttribute('data-agy-idx', String(idx));
          fields.push({
            index: idx++,
            kind: el.tagName === 'SELECT' ? 'select' : (el.tagName === 'TEXTAREA' ? 'textarea' : 'text'),
            label,
            placeholder: el.placeholder || '',
            required: el.required || label.includes('*'),
            filled: Boolean((el.value || '').trim()),
            options: el.tagName === 'SELECT' ? Array.from(el.options).map(o => (o.text || '').trim()).filter(Boolean).slice(0, 30) : undefined
          });
        }

        return fields;
      }).catch(() => []);

      const unfilled = schema.filter(f => !f.filled);
      if (unfilled.length === 0) {
        return { executed: 0, totalFields: schema.length };
      }

      const p = profile.personal || {};
      const w = profile.workAuthorization || {};
      const c = profile.compensationAndAvailability || {};
      const skillsObj = profile.workExperienceYears || {};
      const candidateSummary = {
        fullName: `${p.firstName || 'Shoaib'} ${p.lastName || 'Akhtar'}`.trim(),
        email: p.email || 'onlyshoaib158@gmail.com',
        phone: p.phone || '+923056054842',
        city: p.address?.city || 'Gujrat',
        country: w.citizenship || p.address?.country || 'Pakistan',
        links: p.links || {},
        headline: p.headline || 'AI Engineer / LLM Engineer',
        yearsOfExperience: skillsObj.total || 3,
        skills: [...Object.keys(skillsObj).filter(k => k !== 'total' && k !== 'default'), ...(profile.skills || [])].slice(0, 20),
        desiredSalaryUSD: c.desiredSalaryNumeric || 50000,
        startDateSuggestion: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
      };

      const systemPrompt = `You are a precise job-application form-filling planner.
Given the candidate profile and a JSON list of unfilled form fields on an ATS page, return exact actions to complete every appropriate field.
RULES:
1. Return strictly JSON: { "actions": [ { "index": <int>, "action": "fill"|"select"|"check"|"click_button"|"skip", "value": "<string>", "options": ["<exact option>"] } ] }
2. Only include fields from the provided list, using exact "index" numbers.
3. For "checkbox_group", "radio_group", "select", and "yesno_buttons": every item in "options" MUST match an exact string from that field's "options" array.
   - Work location questions ("Which locations..."): pick "Remote" if present, otherwise first viable option.
   - Data consent / privacy / acknowledgment checkboxes: choose "I agree" / "Confirm" / positive consent option.
   - "How did you hear about us?": choose ONE option such as "LinkedIn" or "Job board".
   - Voluntary EEO / demographic self-identification (gender, ethnicity, race, sexual orientation, veteran, disability/communities): return "skip" unless required.
   - Country-specific physical residency questions (e.g. "Are you based in UK/Poland?" or "currently live in the country"): answer truthfully ("No" / skip if candidate is in ${candidateSummary.country}).
4. For "date": return "value" as YYYY-MM-DD (use ${candidateSummary.startDateSuggestion}).
5. For "location": return "value" as "${candidateSummary.city}, ${candidateSummary.country}".
6. For "text"/"textarea": keep answers truthful to the candidate profile (concise 1-3 sentences for essays; exact URLs for LinkedIn/GitHub; "No" for "Are you an LLM?").`;

      const BATCH_SIZE = 18;
      const allActions = [];
      for (let offset = 0; offset < unfilled.length; offset += BATCH_SIZE) {
        const plannerBatch = unfilled.slice(offset, offset + BATCH_SIZE);
        const batchNum = Math.floor(offset / BATCH_SIZE) + 1;
        const totalBatches = Math.ceil(unfilled.length / BATCH_SIZE);
        if (totalBatches > 1) {
          update(`🧠 [Groq Whole-Form Planner] Batch ${batchNum}/${totalBatches}: sending ${plannerBatch.length} of ${unfilled.length} unfilled field(s) to Groq...`);
        } else {
          update(`🧠 [Groq Whole-Form Planner] Sending ${plannerBatch.length} unfilled field(s) to Groq...`);
        }

      const userPrompt = `Job: "${jobInfo.title || 'AI Engineer'}" at "${jobInfo.company || 'Company'}"
Candidate Profile: ${JSON.stringify(candidateSummary)}
Unfilled Form Fields: ${JSON.stringify(plannerBatch)}`;

      let data = null;
      let lastErr = '';
      for (const modelId of this.fallbackModels) {
        try {
          const cloudGateway = require('./cloudAiGateway');
          const gwData = await cloudGateway.callChatCompletions({
            model: modelId,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt }
            ],
            response_format: { type: 'json_object' },
            temperature: 0.1,
            max_tokens: 1400
          }, { requestType: 'question_qa', timeoutMs: 12000 });
          if (gwData?.choices?.[0]?.message?.content) {
            data = gwData;
            break;
          }
        } catch (gwErr) {
          lastErr = gwErr.message || String(gwErr);
          if (this.apiKey) {
            try {
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), this.timeoutMs);
              const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
                method: 'POST',
                headers: {
                  'Authorization': `Bearer ${this.apiKey}`,
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  model: modelId,
                  messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                  ],
                  response_format: { type: 'json_object' },
                  temperature: 0.1,
                  max_tokens: 1400
                }),
                signal: controller.signal
              });
              clearTimeout(timer);
              if (res.ok) {
                const json = await res.json();
                if (json?.choices?.[0]?.message?.content) {
                  data = json;
                  break;
                }
                lastErr = `Empty response from ${modelId}`;
              } else {
                const errTxt = await res.text().catch(() => '');
                lastErr = `HTTP ${res.status} on ${modelId}: ${errTxt.slice(0, 120)}`;
                update(`⚠️ [Groq Whole-Form] ${modelId} failed (HTTP ${res.status}), trying next model...`);
                if (res.status === 429) await new Promise(r => setTimeout(r, 1200));
              }
            } catch (fetchErr) {
              lastErr = `${modelId}: ${fetchErr.message}`;
            }
          }
        }
      }

        const raw = data?.choices?.[0]?.message?.content;
        if (!raw) {
          update(`⚠️ [Groq Whole-Form Planner] Batch ${batchNum}/${totalBatches} failed (${lastErr || 'no response'}).`);
          if (allActions.length === 0 && totalBatches === 1) {
            return { executed: 0, totalFields: schema.length, error: lastErr || 'no response' };
          }
          continue;
        }

        const plan = JSON.parse(raw);
        if (Array.isArray(plan?.actions)) {
          allActions.push(...plan.actions);
        }
      }

      const actions = allActions;
      let executed = 0;

      for (const act of actions) {
        if (!act || act.action === 'skip' || typeof act.index !== 'number') continue;
        const fieldMeta = unfilled.find(f => f.index === act.index);
        if (!fieldMeta) continue;
        const el = await page.$(`[data-agy-idx="${act.index}"]`).catch(() => null);
        if (!el) continue;

        try {
          if (fieldMeta.kind === 'date') {
            const val = String(act.value || candidateSummary.startDateSuggestion);
            await el.click().catch(() => {});
            await el.fill(val).catch(() => {});
            await el.press('Enter').catch(() => {});
            await el.press('Escape').catch(() => {});
            executed++;
          } else if (fieldMeta.kind === 'location') {
            const queries = [String(act.value || '').split(',')[0].trim(), candidateSummary.city, 'Lahore', candidateSummary.country].filter((v, i, a) => v && a.indexOf(v) === i);
            let picked = false;
            for (const q of queries) {
              await el.click({ clickCount: 3 }).catch(() => {});
              await page.keyboard.press('Backspace').catch(() => {});
              await el.type(q, { delay: 35 }).catch(() => {});
              const opt = await page.waitForSelector('.ashby-application-form-input-autocomplete-popup-result, [role="listbox"] [role="option"]', { state: 'visible', timeout: 2500 }).catch(() => null);
              if (opt) {
                await opt.click().catch(() => {});
                picked = true;
                break;
              }
            }
            if (!picked) {
              await el.press('ArrowDown').catch(() => {});
              await el.press('Enter').catch(() => {});
            }
            executed++;
          } else if (act.action === 'fill' && act.value !== undefined && act.value !== '') {
            await el.fill(String(act.value)).catch(() => {});
            executed++;
          } else if (act.action === 'select') {
            const wanted = (Array.isArray(act.options) && act.options[0]) || act.value;
            if (wanted) {
              await el.selectOption({ label: String(wanted) }).catch(async () => {
                await el.selectOption(String(wanted)).catch(() => {});
              });
              executed++;
            }
          } else if (act.action === 'check' && Array.isArray(act.options)) {
            const wantedSet = act.options.map(o => String(o).trim().toLowerCase());
            const inputs = await el.$$('input[type="checkbox"], input[type="radio"]');
            for (const inp of inputs) {
              const lblText = await page.evaluate(node => {
                const l = node.closest('label') || (node.id ? document.querySelector(`label[for="${CSS.escape(node.id)}"]`) : null);
                return (l ? l.innerText : node.name || '').replace(/\s+/g, ' ').trim().toLowerCase();
              }, inp).catch(() => '');
              if (wantedSet.some(w => lblText === w || lblText.includes(w) || w.includes(lblText))) {
                await inp.check({ force: true }).catch(async () => { await inp.click({ force: true }).catch(() => {}); });
                executed++;
              }
            }
          } else if (act.action === 'click_button') {
            const wanted = String((Array.isArray(act.options) && act.options[0]) || act.value || '').trim().toLowerCase();
            if (wanted) {
              const btns = await el.$$('button');
              for (const b of btns) {
                const t = (await b.innerText().catch(() => '')).trim().toLowerCase();
                if (t === wanted) {
                  await b.click({ force: true }).catch(() => {});
                  executed++;
                  break;
                }
              }
            }
          }
        } catch (execErr) {
          update(`⚠️ [Groq Whole-Form] Field #${act.index} warning: ${execErr.message}`);
        }
      }

      update(`✓ [Groq Whole-Form Planner] Executed ${executed} action(s) across ${unfilled.length} unfilled field(s).`);
      return { executed, totalFields: schema.length };
    } catch (err) {
      update(`⚠️ [Groq Whole-Form Planner] Fallback note: ${err.message}`);
      return { executed: 0, error: err.message };
    }
  }
}

module.exports = new GroqAdvisor();
