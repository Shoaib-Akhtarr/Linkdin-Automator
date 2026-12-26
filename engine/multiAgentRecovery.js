/**
 * Autonomous Multi-Agent Failure Recovery & Healing Swarm
 * 
 * Implements a 6-Agent cooperative architecture for "Apply At Any Cost":
 * 1. Sentinel / Diagnostic Agent: Intercepts failure & captures full DOM/context story.
 * 2. Memory Agent: Checks agentMemory for previously learned solutions (0ms, 0-token replay).
 * 3. Strategic Planner Agent (Groq): Analyzes the full story & devises a recovery plan to apply at all costs.
 * 4. Execution Agent: Defensively executes the plan in Playwright/Chrome.
 * 5. Verification & Learning Agent: Confirms resolution & permanently saves successful fixes to agentMemory.
 * 6. Outreach Pivot Agent: If genuinely no form exists (spec/Notion/email only), pivots to Laszlo Bock outreach.
 */

'use strict';

const agentMemory = require('./agentMemory');
const outreachGenerator = require('./outreachGenerator');
const cloudAiGateway = require('./cloudAiGateway');
require('./envLoader');

class MultiAgentRecovery {
  constructor() {
    this.groqModel = 'qwen/qwen3.8-27b';
    this.maxExecutionSteps = 5;
  }

  log(onUpdate, msg, level = 'info') {
    const text = `[MultiAgentRecovery] ${msg}`;
    if (typeof onUpdate === 'function') onUpdate(text);
    console.log(`[MultiAgentRecovery] [${level.toUpperCase()}] ${msg}`);
  }

  /**
   * Helper: Extracts domain from any URL
   */
  getDomain(url = '') {
    try {
      const parsed = new URL(url);
      return parsed.hostname.replace(/^www\./, '');
    } catch (_) {
      return 'generic';
    }
  }

  /**
   * Agent 1: Sentinel / Diagnostic Agent
   * Gathers rich DOM diagnostics, visible errors, and button layout for Groq
   */
  async scrapePageStory(page) {
    if (!page || page.isClosed()) {
      return {
        url: '',
        title: '',
        dialogText: 'Page closed or unreachable',
        visibleErrors: ['Page is closed or unreachable'],
        visibleInputs: [],
        visibleButtons: []
      };
    }

    try {
      const data = await page.evaluate(() => {
        const root = document.querySelector('dialog[open], [role="dialog"], [data-testid="dialog"], main, article') || document.body;
        const text = (root ? root.innerText : '') || '';
        const cleanText = text.slice(0, 1500).replace(/\s+/g, ' ').trim();

        // Error alerts
        const errSelectors = ['.error', '.is-invalid', '[role="alert"]', '.alert-danger', 'span.error', '.field-error', '[data-qa*="error"]'];
        const errNodes = Array.from(document.querySelectorAll(errSelectors.join(', ')));
        const visibleErrors = errNodes
          .filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && (el.innerText || '').trim().length > 0;
          })
          .map(el => (el.innerText || '').trim().replace(/\s+/g, ' '))
          .slice(0, 6);

        // Buttons
        const btnNodes = Array.from(document.querySelectorAll('button, a[role="button"], input[type="submit"], [data-qa*="button"], [data-testid*="button"]'));
        const visibleButtons = btnNodes
          .filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          })
          .map(el => ({
            text: (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' '),
            disabled: el.disabled || el.getAttribute('aria-disabled') === 'true',
            id: el.id || '',
            tag: el.tagName.toLowerCase()
          }))
          .filter(b => b.text.length > 0 && b.text.length < 50)
          .slice(0, 15);

        // Inputs
        const inputNodes = Array.from(document.querySelectorAll('input, select, textarea'));
        const visibleInputs = inputNodes
          .filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          })
          .map(el => {
            let label = el.getAttribute('aria-label') || el.placeholder || el.name || '';
            if (el.id) {
              const l = document.querySelector(`label[for="${el.id}"]`);
              if (l) label = l.innerText.trim();
            }
            return {
              id: el.id || '',
              name: el.name || '',
              type: (el.type || el.tagName.toLowerCase()).toLowerCase(),
              label: (label || '').slice(0, 60),
              required: el.required || el.getAttribute('aria-required') === 'true'
            };
          })
          .slice(0, 15);

        return {
          dialogText: cleanText,
          visibleErrors,
          visibleButtons,
          visibleInputs
        };
      });

      return {
        url: page.url() || '',
        title: await page.title().catch(() => ''),
        ...data
      };
    } catch (e) {
      return {
        url: page.url() || '',
        title: '',
        dialogText: 'Failed to extract full DOM state',
        visibleErrors: [e.message],
        visibleButtons: [],
        visibleInputs: []
      };
    }
  }

  /**
   * Agent 3: Strategic Planner Agent (Groq)
   * Explains the full story to Groq and requests an actionable resolution plan
   */
  async consultGroqStrategicPlan(story, jobInfo, error) {
    const systemPrompt = `You are the Lead Autonomous Operations AI for an automated career and job application engine.
MISSION DIRECTIVE: The user instructed: "Apply at any cost! In case of any failure, tell AI the whole story, make a plan, and apply the way AI says."
Your goal is to inspect why the application flow stopped and formulate a concrete, defensive step-by-step DOM / browser action plan to achieve application submission.

STRATEGIES TO EMPLOY:
1. "CLICK_BUTTON": Click hidden / unclicked application CTAs (e.g. "Apply for this job", "Apply Now", "Submit Application", "Guest Apply", "Apply without account").
2. "DISMISS_OVERLAY": Dismiss or remove cookie consents, modal backdrops, or floating banners obscuring the form.
3. "INPUT_FILL": Fill unmapped mandatory questions with affirmative responses ("Yes" for qualifications/authorization).
4. "NAVIGATE_ALTERNATIVE_URL": If the current URL is a discussion thread, blog, or marketing homepage, specify the direct career portal link if visible in DOM text.
5. "OUTREACH_REQUIRED": If and ONLY IF the page is a static document (e.g. raw Notion spec, YouTube video, Twitter post) with NO interactive web application form in existence, report that direct outreach to the founder/team is required.

OUTPUT JSON SCHEMA:
{
  "canApply": boolean,
  "strategy": "One clear sentence describing the recovery strategy",
  "plan": [
    {
      "action": "click" | "fill" | "navigate" | "wait" | "dismiss_overlay",
      "selector": "CSS selector or text selector (e.g. button:has-text('Apply'))",
      "value": "string value if action is fill or navigate",
      "description": "Brief explanation of what this step achieves"
    }
  ],
  "isDirectOutreachRequired": boolean,
  "outreachAdvice": "string advice if outreach is needed",
  "reason": "Detailed explanation of why this plan was chosen"
}`;

    const userPrompt = `FULL STORY & DIAGNOSTIC CONTEXT:
- Target Job: "${jobInfo.title || 'Role'}" at "${jobInfo.company || 'Company'}"
- Platform: ${jobInfo.platform || 'remote_ats'}
- Target Application URL: ${jobInfo.applyUrl || jobInfo.url || 'None'}
- Intercepted Error / Obstacle: "${error}"
- Live Browser Page URL: ${story.url}
- Live Page Title: "${story.title}"
- Visible Error Alerts: ${JSON.stringify(story.visibleErrors)}
- Visible Action Buttons: ${JSON.stringify(story.visibleButtons.map(b => b.text))}
- Visible Form Inputs: ${JSON.stringify(story.visibleInputs.map(i => ({ label: i.label, type: i.type, required: i.required })))}
- Page Text Excerpt: "${story.dialogText.slice(0, 900)}"

Formulate the exact step-by-step plan to apply at any cost! Return ONLY valid JSON matching the schema.`;

    try {
      const data = await cloudAiGateway.callChatCompletions({
        model: this.groqModel,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        response_format: { type: 'json_object' },
        temperature: 0.1,
        max_tokens: 450
      }, { requestType: 'question_qa', timeoutMs: 12000 });

      const content = data.choices?.[0]?.message?.content;
      if (!content) return null;
      return JSON.parse(content);
    } catch (err) {
      console.warn(`[MultiAgentRecovery] Groq planner call warning: ${err.message}`);
      return null;
    }
  }

  /**
   * Agent 4: Execution Agent
   * Defensively executes the planned action steps in Playwright
   */
  async executePlan(page, plan = [], onUpdate = () => {}) {
    if (!Array.isArray(plan) || plan.length === 0) return false;

    let executedAtLeastOne = false;
    for (let i = 0; i < Math.min(plan.length, this.maxExecutionSteps); i++) {
      const step = plan[i];
      const action = (step.action || '').toLowerCase();
      this.log(onUpdate, `[Execution Agent] Step ${i + 1}/${plan.length}: ${step.description || action} (${step.selector || step.value || ''})`);

      try {
        if (action === 'click') {
          if (!step.selector) continue;
          const el = await page.$(step.selector).catch(() => null);
          if (el) {
            await el.scrollIntoViewIfNeeded().catch(() => {});
            await el.click({ timeout: 5000, force: true }).catch(() => {});
            executedAtLeastOne = true;
          }
        } else if (action === 'fill') {
          if (!step.selector) continue;
          const el = await page.$(step.selector).catch(() => null);
          if (el) {
            await el.fill(step.value || 'Yes').catch(() => {});
            executedAtLeastOne = true;
          }
        } else if (action === 'navigate') {
          if (step.value && step.value.startsWith('http')) {
            await page.goto(step.value, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
            executedAtLeastOne = true;
          }
        } else if (action === 'wait') {
          const delay = parseInt(step.value || '2000', 10) || 2000;
          await new Promise(r => setTimeout(r, Math.min(delay, 5000)));
          executedAtLeastOne = true;
        } else if (action === 'dismiss_overlay') {
          await page.evaluate(() => {
            document.querySelectorAll('.modal-backdrop, .overlay, #onetrust-banner-sdk, .cookie-banner').forEach(el => el.remove());
          }).catch(() => {});
          executedAtLeastOne = true;
        }
        // Small settle delay between actions
        await new Promise(r => setTimeout(r, 1200));
      } catch (stepErr) {
        this.log(onUpdate, `[Execution Agent] Step note: ${stepErr.message}`, 'warn');
      }
    }

    return executedAtLeastOne;
  }

  /**
   * Master Entrypoint: Multi-Agent Recovery Pipeline
   */
  async attemptRecovery({ page, jobInfo = {}, error, onUpdate = () => {} }) {
    const errorText = error && error.message ? error.message : String(error || 'Application blocked');
    const domain = this.getDomain(jobInfo.applyUrl || jobInfo.url || (page ? page.url() : ''));
    this.log(onUpdate, `🚨 [Sentinel Agent] Intercepted application failure on ${domain}: "${errorText}"`, 'warn');

    // ── Agent 2: Memory Agent Check ───────────────────────────────────────
    const knownFix = agentMemory.getKnownSolution(domain, errorText);
    if (knownFix && Array.isArray(knownFix.plan)) {
      this.log(onUpdate, `🧠 [Memory Agent] Recalled verified fix for ${domain}! Executing cached recovery plan...`);
      const executed = await this.executePlan(page, knownFix.plan, onUpdate);
      if (executed) {
        await new Promise(r => setTimeout(r, 2000));
        const postCheck = await this.scrapePageStory(page);
        if (postCheck.visibleErrors.length === 0) {
          this.log(onUpdate, `✓ [Memory Agent] Success! Verified fix replayed and obstacle resolved.`);
          agentMemory.recordSuccess(domain, errorText, knownFix.plan, knownFix.strategy);
          return { resolved: true, status: 'recovered', message: 'Recovered via Agent Memory' };
        }
      }
    }

    // ── Agent 1: Sentinel Scrapes Full Page Story ──────────────────────────
    this.log(onUpdate, `🔍 [Sentinel Agent] Gathering full context story for Strategic Planner...`);
    const story = await this.scrapePageStory(page);

    // ── Agent 3: Strategic Planner Agent (Groq Consultation) ─────────────
    this.log(onUpdate, `🤖 [Planner Agent] Presenting full story to Groq: "Apply at any cost! Make a plan."`);
    const aiStrategy = await this.consultGroqStrategicPlan(story, jobInfo, errorText);

    if (!aiStrategy) {
      this.log(onUpdate, `⚠️ [Planner Agent] Groq advisor unreachable or returned unformatted plan.`, 'warn');
      return { resolved: false, status: 'failed', message: errorText };
    }

    // If Groq diagnosed that this role has NO form and requires direct outreach:
    if (aiStrategy.isDirectOutreachRequired || aiStrategy.canApply === false) {
      this.log(onUpdate, `ℹ️ [Planner Agent] Diagnosed direct outreach role: "${aiStrategy.reason || 'Document/spec page'}"`);
      const outreachPack = outreachGenerator.generateOutreach(jobInfo.company, jobInfo.title, {
        description: jobInfo.description,
        isDirectOutreach: true,
        author: jobInfo.author
      });
      return {
        resolved: false,
        status: 'outreach_only',
        message: aiStrategy.reason || 'Direct founder outreach required (no form exists)',
        outreachNote: outreachPack.outreachNote
      };
    }

    // ── Agent 4: Execution Agent Executes Recovery Plan ────────────────────
    const plan = aiStrategy.plan || [];
    this.log(onUpdate, `💡 [Planner Agent] Strategy: "${aiStrategy.strategy}". Executing ${plan.length} recovery actions...`);
    const executed = await this.executePlan(page, plan, onUpdate);

    // ── Agent 5: Verification & Learning Agent ─────────────────────────────
    await new Promise(r => setTimeout(r, 2500));
    const verifyStory = await this.scrapePageStory(page);
    const hasActiveErrors = verifyStory.visibleErrors.length > 0;
    const hasNextOrSubmit = verifyStory.visibleButtons.some(b => !b.disabled && /submit|apply|next|continue|review/i.test(b.text));

    if (executed && (!hasActiveErrors || hasNextOrSubmit)) {
      this.log(onUpdate, `✓ [Learning Agent] Application unblocked! Learning fix and persisting into Agent Memory.`);
      agentMemory.recordSuccess(domain, errorText, plan, aiStrategy.strategy);
      return {
        resolved: true,
        status: 'recovered',
        message: `Resolved via Multi-Agent Recovery: ${aiStrategy.strategy}`,
        plan
      };
    }

    // If recovery actions failed, downgrade memory pattern
    agentMemory.recordFailure(domain, errorText);
    this.log(onUpdate, `❌ [Learning Agent] Recovery actions could not unblock form.`, 'warn');

    return {
      resolved: false,
      status: 'failed',
      message: aiStrategy.reason || errorText
    };
  }
}

module.exports = new MultiAgentRecovery();
