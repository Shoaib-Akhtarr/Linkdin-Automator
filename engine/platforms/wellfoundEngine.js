const path = require('path');
const fs = require('fs');
const questionEngine = require('../questionEngine');
const pdfRenderer = require('../pdfRenderer');
const eligibilityEngine = require('../eligibilityEngine');
const autoLoginEngine = require('../autoLoginEngine');

class WellfoundEngine {
  constructor(browserBridge) {
    this.bridge = browserBridge;
  }

  /**
   * Verify if the user is authenticated on Wellfound
   */
  async isLoggedIn(page) {
    try {
      const currentUrl = page.url();
      if (!currentUrl.includes('wellfound.com')) {
        await page.goto('https://wellfound.com/jobs', { waitUntil: 'domcontentloaded', timeout: 25000 });
        await this.bridge.humanDelay(1500, 2500);
      }

      // Check for login cues, avatar/profile button, or authenticated nav links
      const profileAvatar = await page.$('button[aria-label*="Profile"], img[alt*="avatar"], a[href*="/profile"], a[href*="/jobs/applications"], [data-test="HeaderUserDropdown"]');
      if (profileAvatar) return true;

      const loginBtn = await page.$('a[href*="/login"], button:has-text("Log In"), a:has-text("Log in"), a[href*="/join"]');
      if (loginBtn) return false;

      // Check cookies
      const cookies = await page.context().cookies('https://wellfound.com');
      const hasSession = cookies.some(c => c.name.includes('session') || c.name.includes('remember') || c.name.includes('user') || c.name.includes('auth'));
      return hasSession;
    } catch (e) {
      return false;
    }
  }

  /**
   * Search for jobs on Wellfound matching keywords (pure JSON extraction, zero stale DOM handles)
   */
  getRoleSlug(keyword) {
    const slugMap = {
      'ai engineer': 'ai-engineer',
      'generative ai engineer': 'ai-engineer',
      'machine learning engineer': 'machine-learning-engineer',
      'llm engineer': 'ai-engineer',
      'agentic ai engineer': 'ai-engineer',
      'ai agent developer': 'ai-engineer',
      'python developer': 'python-developer',
      'python engineer': 'backend-engineer',
      'backend engineer': 'backend-engineer',
      'software engineer': 'software-engineer',
      'full stack engineer': 'full-stack-engineer',
      'data scientist': 'data-scientist',
      'nlp engineer': 'machine-learning-engineer',
      'deep learning engineer': 'machine-learning-engineer',
      'mlops engineer': 'cloud-systems-engineer',
      'ai automation engineer': 'ai-engineer'
    };
    const cleanK = (keyword || '').toLowerCase().trim();
    return slugMap[cleanK] || cleanK.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'ai-engineer';
  }

  /**
   * Search for jobs on Wellfound matching keywords (pure JSON extraction, zero stale DOM handles)
   */
  async searchJobs(page, keyword, settings, logCallback = () => {}, pageNum = 1) {
    const roleSlug = this.getRoleSlug(keyword);
    const pageSuffix = pageNum > 1 ? `?page=${pageNum}` : '';

    logCallback(`🚀 Wellfound: Navigating to startup roles for "${keyword}" (/role/r/${roleSlug}${pageSuffix})...`);
    const primaryUrl = `https://wellfound.com/role/r/${roleSlug}${pageSuffix}`;

    try {
      await page.goto(primaryUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
      await this.bridge.humanDelay(2000, 3500);

      // Scroll down progressively (up to 8 passes, stopping early if no new jobs load) to go past top 25
      let prevCount = 0;
      for (let s = 0; s < 8; s++) {
        await page.evaluate(() => window.scrollBy(0, 1400));
        await this.bridge.humanDelay(800, 1400);
        const curCount = await page.evaluate(() => document.querySelectorAll('a[href*="/jobs/"]').length).catch(() => 0);
        if (s >= 3 && curCount <= prevCount) break;
        prevCount = curCount;
      }

      // Extract listings natively within page context
      let listings = await page.evaluate(() => {
        const results = [];
        const seenUrls = new Set();
        const candidateLinks = Array.from(document.querySelectorAll('a[href*="/jobs/"]'));

        for (const link of candidateLinks) {
          const href = link.getAttribute('href') || '';
          if (!/\/jobs\/\d+/i.test(href)) continue;

          const fullUrl = href.startsWith('http') ? href : `https://wellfound.com${href}`;
          if (seenUrls.has(fullUrl)) continue;

          let rawTitle = link.textContent?.trim() || '';
          if (rawTitle.length < 3) continue;

          // Strip badges, salaries, and dates from title
          const cleanTitle = rawTitle
            .split(/[\n\r]+/)[0]
            .replace(/(?:Remote only|Onsite or remote|Onsite|Hybrid|Remote\s*\(.*?\)|Everywhere).*$/i, '')
            .replace(/(?:₹|\$|€|£).*$/i, '')
            .replace(/\b(?:RECRUITER RECENTLY ACTIVE|POSTED \d+ .*? AGO|icn_repost).*$/i, '')
            .replace(/•.*$/i, '')
            .trim();

          if (cleanTitle.length < 3) continue;

          // Find company name in parent container hierarchy
          let company = 'Startup';
          let curr = link.parentElement;
          for (let i = 0; i < 8; i++) {
            if (!curr) break;
            const compEl = curr.querySelector('a[href*="/company/"], h2, h3, [data-test*="StartupName"]');
            if (compEl && compEl !== link) {
              const text = compEl.innerText?.trim();
              const imgAlt = compEl.querySelector('img')?.getAttribute('alt');
              const compHref = compEl.getAttribute('href') || '';
              if (text && text.length > 1 && !text.includes('\n')) {
                company = text.split(/Actively Hiring|\d+-\d+\s*Employees/i)[0].trim();
                break;
              } else if (imgAlt && imgAlt.length > 1) {
                company = imgAlt.replace(/\s*(?:company logo|logo)\s*$/i, '').trim();
                break;
              } else if (compHref.includes('/company/')) {
                const slug = compHref.split('/company/')[1].split('/')[0].split('?')[0];
                company = slug.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
                break;
              }
            }
            curr = curr.parentElement;
          }

          seenUrls.add(fullUrl);
          results.push({
            title: cleanTitle,
            company,
            location: 'Remote',
            url: fullUrl
          });

          if (results.length >= 100) break;
        }

        return results;
      });

      // Fallback to /remote if role page was empty
      if (!listings || listings.length === 0) {
        logCallback(`🌐 Trying Wellfound general remote tech feed (/remote)...`);
        await page.goto('https://wellfound.com/remote', { waitUntil: 'domcontentloaded', timeout: 30000 });
        await this.bridge.humanDelay(1800, 2800);
        for (let s = 0; s < 3; s++) {
          await page.evaluate(() => window.scrollBy(0, 1000));
          await this.bridge.humanDelay(800, 1200);
        }

        listings = await page.evaluate(() => {
          const results = [];
          const seenUrls = new Set();
          const candidateLinks = Array.from(document.querySelectorAll('a[href*="/jobs/"]'));
          for (const link of candidateLinks) {
            const href = link.getAttribute('href') || '';
            if (!/\/jobs\/\d+/i.test(href)) continue;
            const fullUrl = href.startsWith('http') ? href : `https://wellfound.com${href}`;
            if (seenUrls.has(fullUrl)) continue;

            const cleanTitle = (link.textContent?.trim() || '').split('\n')[0].trim();
            if (cleanTitle.length < 3) continue;

            seenUrls.add(fullUrl);
            results.push({
              title: cleanTitle,
              company: 'Wellfound Startup',
              location: 'Remote',
              url: fullUrl
            });
            if (results.length >= 100) break;
          }
          return results;
        });
      }

      logCallback(`✓ Found ${listings.length} startup listings on Wellfound.`);

      const formatted = listings.map(item => ({
        jobId: `wf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        platform: 'wellfound',
        title: item.title,
        company: item.company,
        location: item.location || 'Remote',
        workplaceType: 'remote',
        url: item.url,
        applyUrl: item.url,
        source: 'Wellfound (AngelList)',
        description: `${item.title} role at ${item.company}. Fast-paced high-growth startup environment.`
      }));

      // Cache to data/wellfound_discovered_jobs.json so portal Tab 1 displays them
      try {
        const wfCachePath = path.join(__dirname, '..', '..', 'data', 'wellfound_discovered_jobs.json');
        let existing = { lastScanTime: new Date().toISOString(), total: 0, jobs: [] };
        if (fs.existsSync(wfCachePath)) {
          try { existing = JSON.parse(fs.readFileSync(wfCachePath, 'utf8')); } catch (_) {}
        }
        const seen = new Set((existing.jobs || []).map(j => j.url));
        const merged = [...(existing.jobs || [])];
        for (const fj of formatted) {
          if (!seen.has(fj.url)) {
            merged.push(fj);
            seen.add(fj.url);
          }
        }
        fs.writeFileSync(wfCachePath, JSON.stringify({ lastScanTime: new Date().toISOString(), total: merged.length, jobs: merged }, null, 2), 'utf8');
      } catch (_) {}

      return formatted;

    } catch (err) {
      logCallback(`⚠️ Wellfound search error: ${err.message}`);
      return [];
    }
  }

  /**
   * Apply to a Wellfound job with tailored CV and personalized pitch note
   * Navigates directly to the dedicated job URL to ensure 100% fresh DOM context
   */
  async applyJob(page, job, options = {}) {
    const update = options.onStatusUpdate || (() => {});
    update(`🚀 Wellfound: Initiating application for "${job.title}" at "${job.company}"...`);

    try {
      // 1. Navigate directly to job details page for a fresh, clean execution context
      if (job.url && !page.url().includes(job.url)) {
        const navRes = await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(err => ({ status: () => 500, error: err }));
        if (navRes && typeof navRes.status === 'function') {
          const code = navRes.status();
          if (code === 404 || code === 410) {
            update(`⚠️ Wellfound portal returned HTTP ${code} (job removed by company).`);
            return { status: 'skipped', code: 'CODE_PORTAL_404', message: `Wellfound listing expired or pulled (HTTP ${code})` };
          }
        }
        await this.bridge.humanDelay(2000, 3000);
      }

      // Check if page redirected to Wellfound login/signup or presents a login gate
      const isLoginGate = page.url().includes('/login') || page.url().includes('/join') ||
        (await page.$('input[type="password"], a[href*="/login"]:has-text("Log in")').catch(() => null)) !== null &&
        !(await page.$('button[aria-label*="Profile"], [data-test="HeaderUserDropdown"]').catch(() => null));

      if (isLoginGate && !options._interactiveLoginAttempted) {
        options._interactiveLoginAttempted = true;
        update('🔐 [Wellfound] Login required before applying. Opening real Chrome window...');
        const loginRes = await autoLoginEngine.promptInteractiveLogin({
          platform: 'wellfound',
          url: 'https://wellfound.com/login',
          job,
          message: `Wellfound login required to apply for "${job.title}" at "${job.company}". Please sign in in the opened Chrome window.`,
          targetPage: page
        });
        if (loginRes && loginRes.status === 'logged_in' && job.url) {
          await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
          await this.bridge.humanDelay(2000, 3000);
        } else {
          return { status: 'skipped', message: 'Wellfound login skipped or incomplete.' };
        }
      }

      // Check if page title or DOM indicates 404 / closed role
      const pageTitle = await page.title().catch(() => '');
      if (pageTitle.includes('404') || pageTitle.includes('Not Found') || pageTitle.includes('Page Unavailable')) {
        update(`⚠️ Wellfound job is closed or not found (Title: "${pageTitle}").`);
        return { status: 'skipped', code: 'CODE_PORTAL_404', message: 'Wellfound listing expired or removed.' };
      }

      // Check if already applied on page (inspect main content area only, never top nav)
      const alreadyApplied = await page.evaluate(() => {
        const main = document.querySelector('main, [data-test="JobListingDetail"], [class*="JobDetail"], #main') || document.body;
        const candidateButtons = Array.from(main.querySelectorAll('button, [role="button"]'));
        return candidateButtons.some(b => {
          const txt = (b.textContent || '').trim().toLowerCase();
          return txt === 'applied' || txt === 'application submitted' || txt === 'application sent';
        });
      });
      if (alreadyApplied) {
        return { status: 'previously_applied', message: 'Already applied on Wellfound.' };
      }

      // 2. Extract full page description for truthful tailoring
      try {
        const fullDesc = await page.evaluate(() => {
          const descEl = document.querySelector('[data-test="JobDescription"], [class*="jobDescription"], div[class*="description_"], section');
          return descEl ? descEl.innerText.slice(0, 3000) : '';
        });
        if (fullDesc && fullDesc.length > 60) {
          job.description = fullDesc;
        }
      } catch (_) {}

      // 2b. Pre-flight Eligibility & Seniority/Domain check BEFORE generating CV or applying
      const eligibility = eligibilityEngine.evaluateEligibility(job, options.settings || {});
      if (!eligibility.eligible) {
        update(`🛡️ [Wellfound] Skipped ineligible role "${job.title}" at "${job.company}" (${eligibility.reason})`);
        return { status: 'skipped', message: `Ineligible: ${eligibility.reason}` };
      }

      // 3. Synthesize tailored ATS CV & pitch note with real job details
      let tailoredCV = null;
      try {
        update(`📄 Generating tailored ATS CV for "${job.title}" at "${job.company}"...`);
        tailoredCV = await pdfRenderer.renderTailoredCV(job);
        job.tailoredCV = tailoredCV.fileName;
        update(`✓ Synthesized tailored CV: ${tailoredCV.fileName}`);
      } catch (cvErr) {
        update(`⚠️ Tailored CV note: ${cvErr.message}`);
      }

      const pitchNote = questionEngine.generatePitchNote(job);
      job.pitchNote = pitchNote;
      update(`✍️ Synthesized tailored founder pitch note (${pitchNote.split('\n')[0]}...)`);

      // 4. Locate Apply Button on the fresh page (Tier 1 to 3)
      let applyBtn = await page.$(
        'button:has-text("Apply now"), button:has-text("Apply"), button:has-text("Quick Apply"), a:has-text("Apply"), [data-test*="ApplyButton"], [data-test="JobDetailApplyButton"]'
      );

      // TIER 3 Fallback: Accessibility (a11y) Tree lookup if DOM button is hidden/styled div
      if (!applyBtn) {
        try {
          const semanticResolver = require('../semanticResolver');
          applyBtn = await semanticResolver.resolveApplyButton(page);
          if (applyBtn) update('🌲 [Tier 3] Resolved Wellfound Apply trigger via Accessibility Tree!');
        } catch (_) {}
      }

      if (!applyBtn) {
        // TIER 2 Check: Is the application modal or note textarea already open on page?
        const alreadyOpen = (await page.$('textarea[name*="note"], textarea[placeholder*="pitch"], textarea').catch(() => null)) !== null;
        if (!alreadyOpen) {
          update('ℹ️ No active Apply button on Wellfound job (role closed or external link only).');
          return { status: 'skipped', message: 'No direct Apply button found on Wellfound listing page.' };
        }
      } else {
        await applyBtn.click({ force: true }).catch(() => {});
        await this.bridge.humanDelay(2000, 3000);
      }

      // 5. Fill Application Modal / Pitch Note
      const noteTextarea = await page.$(
        'textarea[name*="customQuestionAnswers"], textarea[name*="note"], textarea[placeholder*="note"], textarea[placeholder*="pitch"], textarea[placeholder*="message"], textarea[id*="note"], textarea'
      );
      if (noteTextarea && await noteTextarea.isVisible()) {
        update('Injecting personalized pitch note into application form...');
        try {
          await noteTextarea.click({ timeout: 2000 }).catch(() => {});
          await noteTextarea.fill(pitchNote, { timeout: 3500 });
        } catch (fillErr) {
          await page.evaluate(({ el, text }) => {
            if (el) {
              el.value = text;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
            }
          }, { el: noteTextarea, text: pitchNote }).catch(() => {});
        }
        await this.bridge.humanDelay(800, 1200);
      }

      // 6. Upload Tailored CV if resume input exists in modal
      if (tailoredCV && fs.existsSync(tailoredCV.filePath)) {
        const fileInput = await page.$('input[type="file"]');
        if (fileInput) {
          update(`📤 Uploading tailored CV: ${tailoredCV.fileName}`);
          await fileInput.setInputFiles(tailoredCV.filePath);
          await this.bridge.humanDelay(1500, 2500);
        }
      }

      // 6b. Scan & Fill Any Additional Questions in the Modal (Salary, Work Auth, Experience, URLs)
      await this.fillAdditionalQuestions(page, job, update);

      // Take snapshot for UI preview
      const screenshot = await this.bridge.takeScreenshot();
      if (screenshot && options.onScreenshot) options.onScreenshot(screenshot);

      // 7. Review check
      const isReviewMode = (options.mode === 'review' || options.settings?.execution?.mode === 'review') &&
                           options.settings?.execution?.pauseForReviewInHybridMode === true;

      if (isReviewMode) {
        update('Form filled with pitch note & tailored CV. Waiting for user review.');
        return {
          status: 'needs_review',
          message: 'Wellfound pitch prepared. Awaiting approval.',
          page
        };
      }

      // 8. Autonomous Submit with 2-Step Verification
      const sendBtn = await page.$(
        'button[data-test="JobApplicationModal--SubmitButton"], button:has-text("Send application"), button:has-text("Submit application"), button[type="submit"]:has-text("Send"), button[type="submit"]'
      );

      if (sendBtn && await sendBtn.isVisible()) {
        update('Autonomous Mode: Sending Wellfound application...');
        await sendBtn.click({ force: true }).catch(() => {});
        await this.bridge.humanDelay(2500, 4000);

        const verification = await this.verifyWellfoundSubmission(page, update);
        if (verification.verified) {
          return { status: 'applied', message: verification.message };
        }
        return { status: 'failed', message: verification.message || 'Wellfound submission could not be verified' };
      }

      // If no submit button found, verify if modal was already submitted or blocked
      const fallbackVerification = await this.verifyWellfoundSubmission(page, update);
      if (fallbackVerification.verified) {
        return { status: 'applied', message: fallbackVerification.message };
      }

      return { status: 'failed', message: 'No submit button found and Wellfound submission was not confirmed.' };

    } catch (err) {
      update(`❌ Wellfound application error: ${err.message}`);
      return { status: 'failed', message: err.message };
    }
  }

  /**
   * Fill additional custom questions in Wellfound application modal
   */
  async fillAdditionalQuestions(page, job, update) {
    try {
      const modal = await page.$('[data-test="JobApplicationModal"], [role="dialog"], div[class*="modal_"]');
      const scope = modal || page;

      // 1. Text & Number Inputs (e.g. salary, years of experience, website)
      const inputs = await scope.$('input[type="text"], input[type="number"], input:not([type])');
      for (const input of inputs) {
        if (!(await input.isVisible().catch(() => false))) continue;
        const val = (await input.inputValue().catch(() => '') || '').trim();
        if (val.length > 0) continue;

        let label = await input.getAttribute('placeholder') || '';
        if (!label) {
          label = await input.evaluate(el => {
            const container = el.closest('div, label');
            const lbl = container ? container.querySelector('label, span, p') : null;
            return lbl ? lbl.innerText.trim() : '';
          }).catch(() => '');
        }

        const isNumber = (await input.getAttribute('type')) === 'number' || /salary|compensation|years|experience|rate/i.test(label);
        const evalResult = await questionEngine.evaluateQuestionWithAI(label, isNumber ? 'number' : 'text', [], job);

        update(`[Wellfound] Answering input "${label || 'field'}" -> "${evalResult.answer}"`);
        await input.fill(String(evalResult.answer)).catch(() => {});
        await this.bridge.humanDelay(250, 450);
      }

      // 2. Dropdowns (<select>)
      const selects = await scope.$('select');
      for (const select of selects) {
        if (!(await select.isVisible().catch(() => false))) continue;
        const label = await select.evaluate(el => {
          const container = el.closest('div, label');
          const lbl = container ? container.querySelector('label, span, p') : null;
          return lbl ? lbl.innerText.trim() : '';
        }).catch(() => '') || 'Dropdown';

        const options = await select.$eval('option', opts =>
          opts.map(o => ({ value: o.value, text: o.text.trim() })).filter(t => t.text.length > 0)
        ).catch(() => []);
        if (options.length === 0) continue;

        const evalResult = await questionEngine.evaluateQuestionWithAI(label, 'select', options.map(o => o.text), job);
        const clean = String(evalResult.answer).toLowerCase().trim();
        const matched = options.find(o => o.text.toLowerCase().trim() === clean) ||
          options.find(o => o.text.toLowerCase().includes(clean)) ||
          options[0];

        if (matched) {
          await select.selectOption({ value: matched.value }).catch(() => {});
        }
        await this.bridge.humanDelay(250, 450);
      }

      // 3. Checkboxes (terms & work authorization)
      const checkboxes = await scope.$('input[type="checkbox"]');
      for (const cb of checkboxes) {
        if (!(await cb.isVisible().catch(() => false))) continue;
        const isChecked = await cb.isChecked().catch(() => false);
        if (!isChecked) {
          await cb.check({ force: true }).catch(() => {});
          await this.bridge.humanDelay(200, 400);
        }
      }
    } catch (_) {}
  }

  /**
   * Two-Step Verification for Wellfound:
   * Step 1: In-Modal Success Receipt & Error Audit
   * Step 2: Page Level "Applied" State Audit
   */
  async verifyWellfoundSubmission(page, update = () => {}) {
    update('🔍 [Wellfound] Running Two-Step Verification: Auditing submission receipts...');

    // ----------------------------------------------------
    // STEP 1: Modal Receipt & Error Check
    // ----------------------------------------------------
    let step1Passed = false;
    let step1Proof = '';

    for (let i = 0; i < 5; i++) {
      await this.bridge.humanDelay(800, 1200);

      // Check for real inline validation errors STRICTLY inside the application modal
      const errorText = await page.evaluate(() => {
        const modal = document.querySelector('[data-test="JobApplicationModal"], [role="dialog"], div[class*="modal_"]');
        if (!modal) return '';
        const els = modal.querySelectorAll(
          '[data-test*="FieldError"], [role="alert"], [aria-invalid="true"], div[class*="errorMessage"], span[class*="errorMessage"], p[class*="error"]'
        );
        for (const el of els) {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const txt = (el.innerText || '').trim();
          if (!txt || txt.length > 200) continue;
          if (/\b(required|invalid|please enter|please select|must be|cannot be blank|missing|error)\b/i.test(txt)) {
            return txt;
          }
        }
        return '';
      }).catch(() => '');
      if (errorText) {
        update(`❌ [Wellfound Verification Step 1 FAILED] Form error present: "${errorText}". Application NOT submitted.`);
        return { verified: false, status: 'failed', message: `Validation error: ${errorText}` };
      }

      // Check modal confirmation text
      const pageText = await page.evaluate(() => document.body.innerText.toLowerCase()).catch(() => '');
      if (
        pageText.includes('your application was sent') ||
        pageText.includes('application sent') ||
        pageText.includes('thanks for applying') ||
        pageText.includes('application submitted') ||
        pageText.includes('you applied')
      ) {
        step1Passed = true;
        step1Proof = 'Confirmation receipt detected in DOM';
        break;
      }

      // If modal dialog disappeared completely
      const modal = await page.$('[data-test="JobApplicationModal"], [role="dialog"]');
      const modalVisible = modal && await modal.isVisible().catch(() => false);
      if (!modalVisible) {
        step1Passed = true;
        step1Proof = 'Application modal closed cleanly';
        break;
      }
    }

    // ----------------------------------------------------
    // STEP 2: Page Level State Audit on Wellfound Listing
    // ----------------------------------------------------
    update('🔍 [Wellfound] Running Verification Step 2: Checking job page for "Applied" status badge...');
    await this.bridge.humanDelay(1500, 2500);

    let step2Passed = false;
    let step2Proof = '';

    const appliedBadgeFound = await page.evaluate(() => {
      const main = document.querySelector('main, [data-test="JobListingDetail"], [class*="JobDetail"], #main') || document.body;
      const candidateButtons = Array.from(main.querySelectorAll('button, [role="button"], span, div'));
      return candidateButtons.some(b => {
        const txt = (b.textContent || '').trim().toLowerCase();
        return txt === 'applied' || txt === 'application submitted' || txt === 'application sent';
      });
    });

    if (appliedBadgeFound) {
      step2Passed = true;
      step2Proof = 'Job page badge confirmed "Applied"';
    }

    // Check if Apply button is still sitting on the page active & clickable
    const applyButtonStillPresent = await page.$(
      'button:has-text("Apply now"), button:has-text("Quick Apply"), [data-test="JobDetailApplyButton"]'
    );
    const isApplyBtnVisible = applyButtonStillPresent && await applyButtonStillPresent.isVisible().catch(() => false);

    if (step1Passed && step2Passed) {
      update(`🎉 [Wellfound 2-Step Verification PASSED] Step 1: ${step1Proof} | Step 2: ${step2Proof}`);
      return { verified: true, status: 'applied', message: `Wellfound application verified (${step1Proof} + ${step2Proof})` };
    }

    if (step1Passed && !isApplyBtnVisible) {
      update(`✓ [Wellfound Verification PASSED] Step 1: ${step1Proof} and Apply button successfully dismissed.`);
      return { verified: true, status: 'applied', message: `Wellfound application verified (${step1Proof})` };
    }

    if (step2Passed) {
      update(`✓ [Wellfound Verification PASSED] Job page confirms: ${step2Proof}`);
      return { verified: true, status: 'applied', message: `Wellfound application verified (${step2Proof})` };
    }

    // If Apply button is STILL active on screen:
    if (isApplyBtnVisible) {
      update('❌ [Wellfound 2-Step Verification FAILED] "Apply now" button is still active on page. Submission was not recorded.');
      return {
        verified: false,
        status: 'failed',
        message: 'Apply button remained active on Wellfound; application was not accepted.'
      };
    }

    return {
      verified: false,
      status: 'unverified',
      message: 'Wellfound application closed without explicit confirmation receipt.'
    };
  }
}

module.exports = WellfoundEngine;
