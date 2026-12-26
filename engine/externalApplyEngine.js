const path = require('path');
const fs = require('fs');
const questionEngine = require('./questionEngine');
const pdfRenderer = require('./pdfRenderer');
const eligibilityEngine = require('./eligibilityEngine');
const vaultManager = require('./vaultManager');
const tracker = require('./tracker');
const semanticResolver = require('./semanticResolver');
const groqAdvisor = require('./groqAdvisor');
const internalAgentSystem = require('./internalAgentSystem');
const autoLoginEngine = require('./autoLoginEngine');

class ExternalApplyEngine {
  constructor(browserBridge) {
    this.bridge = browserBridge;
    this.authToggleCount = 0;
  }

  /**
   * Helper logger
   */
  log(updateCb, msg) {
    if (typeof updateCb === 'function') updateCb(msg);
    console.log(`[ExternalApply] ${msg}`);
  }

  /**
   * Safe Ledger Recorder with Dry-Run Interceptor:
   * Suppresses writing APPLIED, COOLDOWN, or HOLD outcomes to applications.json during dry-run inspections.
   */
  recordOutcome(jobInfo, status, metadata = {}, options = {}) {
    const isDryRun = options.dryRun === true || options.settings?.execution?.dryRun === true || process.argv.includes('--dry-run');
    if (isDryRun) {
      this.log(null, `🧪 [DRY-RUN] Suppressed recording outcome "${status}" to applications.json ledger.`);
      return { dryRun: true, status, metadata };
    }
    return tracker.recordOutcome(jobInfo, status, metadata);
  }

  /**
   * Normalize ATS links to point directly to application form
   */
  normalizeAtsUrl(url) {
    if (!url || typeof url !== 'string') return url;
    let clean = url.trim();
    if (clean.includes('jobs.ashbyhq.com') && !clean.includes('/application')) {
      clean = `${clean.replace(/\/+$/, '')}/application`;
    } else if (clean.includes('jobs.lever.co') && !clean.includes('/apply')) {
      clean = `${clean.replace(/\/+$/, '')}/apply`;
    } else if (clean.includes('boards.greenhouse.io') && !clean.includes('#app')) {
      clean = clean.replace(/#.*$/, '') + '#app';
    }
    return clean;
  }

  /**
   * Global Interceptor: Auto-dismiss Cookie and GDPR overlays
   */
  async dismissCookieOverlays(page) {
    if (!page || page.isClosed()) return;
    try {
      const dismissSelectors = [
        '#onetrust-accept-btn-handler',
        'button:has-text("Accept All Cookies")',
        'button:has-text("Accept All")',
        'button:has-text("Accept all")',
        'button:has-text("I Agree")',
        'button:has-text("Got it")',
        'button:has-text("Allow all")',
        'button:has-text("Allow All")',
        'a:has-text("Accept All Cookies")',
        '.cookie-consent-accept',
        '[aria-label="Accept cookies"]'
      ];
      for (const sel of dismissSelectors) {
        const btn = await page.$(sel).catch(() => null);
        if (btn && await btn.isVisible().catch(() => false)) {
          await btn.click({ timeout: 1500 }).catch(() => {});
          await this.bridge.humanDelay(200, 400);
          break;
        }
      }
    } catch (_) {}
  }

  /**
   * Universal Check: Detect interactive/blocking CAPTCHA challenge in DOM
   */
  async isInteractiveCaptchaVisible(page) {
    if (!page || page.isClosed()) return false;
    try {
      const blockingSelectors = [
        'iframe[src*="recaptcha/api2/bframe"]',
        'iframe[src*="recaptcha/enterprise/bframe"]',
        'iframe[src*="challenges.cloudflare.com"]',
        'iframe[src*="hcaptcha.com/box"]',
        'iframe[title*="recaptcha challenge"]',
        'iframe[title*="hCaptcha security challenge"]',
        'div.cf-turnstile-wrapper:has(iframe)',
        'div.g-recaptcha[data-size!="invisible"]',
        'div:has-text("Please verify you are a human")',
        'div:has-text("Press & Hold")'
      ];
      for (const sel of blockingSelectors) {
        const el = await page.$(sel).catch(() => null);
        if (el && await el.isVisible().catch(() => false)) {
          return true;
        }
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  /**
   * Universal Check: Are application form fields (Name, Email, Resume Upload) directly open?
   * Used by Greenhouse, Lever, Ashby, BambooHR
   */
  async areFormFieldsDirectlyOpen(page) {
    if (!page || page.isClosed()) return false;
    try {
      const currentUrl = (page.url() || '').toLowerCase();
      // Job aggregators and board listing pages are NEVER application forms
      if (currentUrl.includes('remoteok.com') || currentUrl.includes('jobicy.com') || 
          currentUrl.includes('weworkremotely.com') || currentUrl.includes('remotive.com') ||
          currentUrl.includes('linkedin.com/jobs')) {
        return false;
      }

      const hasFileInput = (await page.$('div[data-automation-id="file-upload-drop-zone"] input[type="file"], input[type="file"]').catch(() => null)) !== null;
      const hasNameInput = (await page.$('input[name="name" i], input[data-automation-id*="firstName"], input[name*="name" i], input[id*="name" i], input[placeholder*="name" i]').catch(() => null)) !== null;
      const hasEmailInput = (await page.$('input[data-automation-id="email"], input[type="email"], input[name*="email" i], input[id*="email" i]').catch(() => null)) !== null;
      const hasWorkdayWizard = (await page.$('[data-automation-id="bottom-navigation-next-button"], [data-automation-id="bottom-navigation-submit-button"]').catch(() => null)) !== null;
      const hasSubmitBtn = (await page.$('button[type="submit"], input[type="submit"], button:has-text("Submit application"), button:has-text("Submit Application")').catch(() => null)) !== null;

      // Google Forms, Typeform, or custom form detection
      const isGoogleForm = currentUrl.includes('docs.google.com/forms') || currentUrl.includes('forms.gle');
      const isTypeform = currentUrl.includes('typeform.com') || currentUrl.includes('tally.so');
      const hasFormElements = (await page.$('form input[type="text"], form textarea, div[role="listitem"] input, div[role="form"]').catch(() => null)) !== null;

      const domDetected = (hasFileInput && (hasNameInput || hasEmailInput)) || 
                          (hasNameInput && hasEmailInput && hasSubmitBtn) ||
                          ((isGoogleForm || isTypeform) && hasFormElements) ||
                          hasWorkdayWizard;
      if (domDetected) return true;

      // HYBRID SEMANTIC RESOLVER FALLBACK:
      // If DOM declares no form fields, query Accessibility Tree for semantic form inputs
      const semanticDetected = await semanticResolver.areFormFieldsSemanticallyOpen(page);
      if (semanticDetected) {
        this.log(null, '🌲 DOM found no standard form fields, but Accessibility Tree confirmed interactive form inputs!');
        return true;
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  /**
   * Main Entrypoint: Stage 1 to 4 Pipeline
   */
  async handleExternalApply(linkedInPage, jobInfo, options = {}) {
    const update = (msg) => this.log(options.onStatusUpdate, msg);
    this.authToggleCount = 0;

    // ==========================================
    // STAGE 1: ENTRY AND ROUTING
    // ==========================================
    update(`🌐 [Stage 1] Pre-Flight Ledger Audit for: "${jobInfo.title}" at "${jobInfo.company}"...`);
    const isExplicitUserAction = options.force === true || options.clearance === true || options.manualApproval === true;
    const preFlight = tracker.evaluatePreFlightClass(jobInfo);

    if (preFlight.action === 'SKIP') {
      if (preFlight.class === 'COMPANY_DAILY_CAP') {
        update(`🛡️ Golden Rule: Already applied to "${jobInfo.company}" today. Skipping.`);
        return { status: 'skipped', code: 'CODE_GOLDEN_RULE_COMPANY_ONCE_PER_DAY', reason: 'Golden Rule: max 1 application per company per day' };
      }
      if (preFlight.class === 'DONE' && !options.force) {
        update(`⏭️ Pre-flight: Already applied within 90d. Skipping.`);
        return { status: 'skipped', code: 'CODE_PREFLIGHT_ALREADY_APPLIED', reason: 'Already applied' };
      }
      if (preFlight.class === 'HOLD') {
        if (isExplicitUserAction) {
          update(`🔓 Pre-flight: Candidate clearance granted for "${jobInfo.title}". Bypassing prior HOLD (${preFlight.reason}).`);
        } else {
          update(`⏸️ Pre-flight: Job on HOLD (${preFlight.reason}). Awaiting candidate clearance.`);
          return { status: 'skipped', code: 'CODE_PREFLIGHT_HOLD_PENDING_USER', reason: preFlight.reason };
        }
      } else if (preFlight.class === 'COOLDOWN') {
        if (isExplicitUserAction) {
          update(`🔓 Pre-flight: Candidate clearance granted for "${jobInfo.title}". Bypassing COOLDOWN.`);
        } else {
          update(`⏳ Pre-flight: Job in COOLDOWN (${preFlight.daysLeft || 7}d remaining, attempts: ${preFlight.attemptsCount}). Skipping.`);
          return { status: 'skipped', code: 'CODE_PREFLIGHT_COOLDOWN', reason: preFlight.reason };
        }
      }
    }

    const context = linkedInPage.context();
    let externalPage = null;

    try {
      // Check if page is already on external career portal (e.g. via direct ATS apply)
      const currentUrl = linkedInPage.url();
      if (!currentUrl.includes('linkedin.com')) {
        externalPage = linkedInPage;
      } else {
        // 1. Locate and click external apply button on LinkedIn
        const applyBtn = await this.findApplyButton(linkedInPage);
        if (!applyBtn) {
          // Check if post description contains direct email or alternate apply URL (Pillar 1)
          const desc = jobInfo.description || '';
          const emailMatch = desc.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
          if (emailMatch) {
            update(`✉️ LinkedIn page has no Apply button, but detected hiring contact: ${emailMatch[0]}. Transitioning to Founder Outreach.`);
            jobInfo.contactEmail = emailMatch[0];
            this.recordOutcome(jobInfo, 'outreach_only', { code: 'CODE_DIRECT_EMAIL_AVAILABLE', message: `Direct email required: ${emailMatch[0]}` }, options);
            return {
              status: 'outreach_only',
              code: 'CODE_DIRECT_EMAIL_AVAILABLE',
              message: `This role accepts applications directly via hiring email (${emailMatch[0]}) rather than an on-site button. Ready-to-send Laszlo Bock outreach note has been generated.`
            };
          }
          this.recordOutcome(jobInfo, 'FAILED_PORTAL_UNREACHABLE', { code: 'CODE_NO_APPLY_BUTTON', message: 'No apply button on LinkedIn' }, options);
          return { status: 'failed', code: 'CODE_NO_APPLY_BUTTON', message: 'No external Apply button found on LinkedIn.' };
        }

        const directHref = await applyBtn.getAttribute('href').catch(() => null);

        // Extract real destination ATS URL if LinkedIn uses tracking redirect (e.g. jobs-tracker/?stage=clicked_apply&url=...)
        let extractedDestUrl = null;
        if (directHref) {
          if (directHref.includes('url=')) {
            const m = directHref.match(/[?&]url=([^&]+)/);
            if (m) extractedDestUrl = decodeURIComponent(m[1]);
          } else if (directHref.startsWith('http') && !directHref.includes('linkedin.com')) {
            extractedDestUrl = directHref;
          }
        }

        if (extractedDestUrl) {
          update(`Opening direct company ATS portal: ${extractedDestUrl.slice(0, 65)}...`);
          const newPagePromise = context.waitForEvent('page', { timeout: 10000 }).catch(() => null);
          await linkedInPage.evaluate(u => window.open(u, '_blank'), extractedDestUrl).catch(() => {});
          externalPage = await newPagePromise;

          if (!externalPage) {
            externalPage = await Promise.race([
              context.newPage(),
              new Promise((_, rej) => setTimeout(() => rej(new Error('newPage timeout')), 6000))
            ]).catch(() => null);
            if (externalPage) {
              await externalPage.goto(extractedDestUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
            }
          }
        } else {
          const newPagePromise = context.waitForEvent('page', { timeout: 10000 }).catch(() => null);
          await applyBtn.click({ force: true }).catch(() => {});
          await this.bridge.humanDelay(1500, 2500);
          await this.handleLinkedInRedirectModal(linkedInPage, update);

          externalPage = await newPagePromise;
          if (!externalPage && directHref && !directHref.startsWith('#')) {
            update(`Opening direct career URL in new tab...`);
            externalPage = await Promise.race([
              context.newPage(),
              new Promise((_, rej) => setTimeout(() => rej(new Error('newPage timeout')), 6000))
            ]).catch(() => null);
            if (externalPage) {
              await externalPage.goto(directHref, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
            }
          }
        }

        // If main tab was accidentally navigated to LinkedIn redirect tracker, return it immediately
        if (linkedInPage.url().includes('jobs-tracker')) {
          await linkedInPage.goBack().catch(() => {});
        }

        if (!externalPage) {
          this.recordOutcome(jobInfo, 'FAILED_PORTAL_UNREACHABLE', { code: 'CODE_PORTAL_UNREACHABLE', message: 'Could not capture external career tab' }, options);
          return { status: 'failed', code: 'CODE_PORTAL_UNREACHABLE', message: 'Could not capture external career tab.' };
        }
      }

      await externalPage.waitForLoadState('domcontentloaded', { timeout: 25000 }).catch(() => {});
      await this.bridge.humanDelay(1500, 2500);
      await this.dismissCookieOverlays(externalPage);

      const targetUrl = externalPage.url();
      if (!jobInfo.url || /ashbyhq\.com|greenhouse\.io|lever\.co|workable\.com|smartrecruiters\.com|bamboohr\.com/i.test(targetUrl)) {
        jobInfo.url = targetUrl;
      }
      update(`✓ External career page loaded: ${targetUrl.slice(0, 80)}...`);

      // 1. Direct Open ATS Dynamic Loading (Ashby, Greenhouse, Lever, Workable, SmartRecruiters, BambooHR)
      const isOpenAts = /ashbyhq\.com|greenhouse\.io|lever\.co|workable\.com|smartrecruiters\.com|bamboohr\.com/i.test(targetUrl);
      if (isOpenAts) {
        update('⏳ Direct Open ATS detected. Waiting for React application container to mount...');
        await externalPage.waitForSelector(
          'input[type="file"], input[type="email"], input[name*="name" i], [data-ashby], .application-form, form',
          { timeout: 12000 }
        ).catch(() => {});
        await this.bridge.humanDelay(1500, 2500);
      }

      // Check if Job Description page with internal "Apply" button
      let isDirectForm = await this.areFormFieldsDirectlyOpen(externalPage);
      if (!isDirectForm) {
        // TIER 1: Check embedded frames & shadow DOMs for ATS widgets
        try {
          const frames = externalPage.frames();
          for (const frame of frames) {
            const rawFrameUrl = frame.url() || '';
            const frameUrl = rawFrameUrl.toLowerCase();
            if (/greenhouse\.io|ashbyhq\.com|lever\.co|typeform\.com|workable\.com|bamboohr\.com/i.test(frameUrl)) {
              update(`🎯 [Tier 1 Frame Detector] Discovered embedded ATS widget iframe: ${frameUrl.slice(0, 60)}...`);
              const frameHasInputs = (await frame.$('input[type="file"], input[name*="name" i], input[type="email"]').catch(() => null)) !== null;
              if (frameHasInputs) {
                update('⚡ [Tier 1] Embedded iframe form fields active! Navigating directly to ATS embed...');
                if (/^https?:\/\//i.test(rawFrameUrl)) {
                  await externalPage.goto(rawFrameUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
                  await this.bridge.humanDelay(1500, 2500);
                }
                isDirectForm = await this.areFormFieldsDirectlyOpen(externalPage);
                if (!isDirectForm) isDirectForm = true;
                break;
              }
            }
          }
        } catch (_) {}

        // TIER 2 & 3: Standard CTA Click & Semantic Accessibility Resolver (only if Tier 1 didn't resolve a form)
        if (!isDirectForm) {
          const internalApplyBtn = await externalPage.$(
            'a[data-automation-id="adventureButton"], button[data-automation-id="adventureButton"], a:has-text("Apply for this job"), a:has-text("Apply Now"), button:has-text("Apply for this job"), button:has-text("Apply Now"), a:has-text("Apply"), button:has-text("Apply")'
          ).catch(() => null);

          if (internalApplyBtn && await internalApplyBtn.isVisible().catch(() => false)) {
            update('Clicking internal career page "Apply Now" button...');
            await internalApplyBtn.click({ force: true }).catch(() => {});
            await this.bridge.humanDelay(2000, 3500);
            await this.dismissCookieOverlays(externalPage);

            // Workday sub-options check: "Autofill with Resume" or "Apply Manually"
            const wdAutofill = await externalPage.$('a[data-automation-id="autofillWithResume"], [data-automation-id="applyWithResume"], a:has-text("Autofill with Resume")').catch(() => null);
            const wdManual = await externalPage.$('a[data-automation-id="applyManually"], a:has-text("Apply Manually")').catch(() => null);
            if (wdAutofill && await wdAutofill.isVisible().catch(() => false)) {
              update('Selecting Workday "Autofill with Resume"...');
              await wdAutofill.click({ force: true }).catch(() => {});
              await this.bridge.humanDelay(2000, 3500);
            } else if (wdManual && await wdManual.isVisible().catch(() => false)) {
              update('Selecting Workday "Apply Manually"...');
              await wdManual.click({ force: true }).catch(() => {});
              await this.bridge.humanDelay(2000, 3500);
            }
          } else {
            // If no standard button was visible, invoke Accessibility Tree (Tier 3)
            const semanticBtn = await semanticResolver.resolveApplyButton(externalPage).catch(() => null);
            if (semanticBtn) {
              update('🌲 [Tier 3] Triggered application via Accessibility Tree semantic control!');
              await semanticBtn.click({ force: true }).catch(() => {});
              await this.bridge.humanDelay(2000, 3500);
            }
          }
        }
      }

      // Check if reachable
      const pageTitle = await externalPage.title().catch(() => '');
      if (pageTitle.includes('404') || pageTitle.includes('Not Found') || pageTitle.includes('Page Unavailable') || pageTitle.includes('Error')) {
        // Fallback: If 404/Not Found, check if description has direct hiring email or recruiter note
        const desc = jobInfo.description || '';
        const emailMatch = desc.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
        if (emailMatch) {
          update(`✉️ Portal returned 404, but direct contact was found in listing: ${emailMatch[0]}. Switching to Founder Outreach.`);
          jobInfo.contactEmail = emailMatch[0];
          this.recordOutcome(jobInfo, 'outreach_only', { code: 'CODE_PORTAL_404_EMAIL_FALLBACK', message: `Portal 404, direct email available: ${emailMatch[0]}` }, options);
          return {
            status: 'outreach_only',
            code: 'CODE_PORTAL_404_EMAIL_FALLBACK',
            message: `Portal returned 404 (listing expired), but direct hiring email is available (${emailMatch[0]}). Laszlo Bock outreach note is ready.`
          };
        }
        this.recordOutcome(jobInfo, 'FAILED_PORTAL_UNREACHABLE', { code: 'CODE_PORTAL_UNREACHABLE', message: 'Portal returned 404' }, options);
        return { status: 'failed', code: 'CODE_PORTAL_UNREACHABLE', message: 'Portal returned 404.' };
      }

      // Interactive CAPTCHA check on Landing
      if (await this.isInteractiveCaptchaVisible(externalPage)) {
        update('🛑 Interactive CAPTCHA Challenge detected on landing. Recording cooldown exit.');
        this.recordOutcome(jobInfo, 'BLOCKED_CAPTCHA', { stage: 'landing', code: 'CODE_CAPTCHA_INTERACTIVE_BLOCK' }, options);
        return { status: 'blocked', code: 'CODE_CAPTCHA_INTERACTIVE_BLOCK', stage: 'landing' };
      }

      // FAST PATH: Direct Open ATS (Greenhouse, Lever, Ashby)
      if (await this.areFormFieldsDirectlyOpen(externalPage)) {
        update('⚡ Direct Open ATS detected (Greenhouse/Lever/Ashby). Bypassing auth straight to Stage 3!');
        return await this.executeStage3And4(externalPage, jobInfo, update, options);
      }

      // Check Guest Apply
      const guestBtn = await externalPage.$(
        'button:has-text("Apply as Guest"), a:has-text("Apply as Guest"), button:has-text("Apply without Account"), a:has-text("Apply without Account"), button:has-text("Quick Apply")'
      ).catch(() => null);

      if (guestBtn && await guestBtn.isVisible().catch(() => false)) {
        update('✓ "Apply as Guest" option available. Clicking guest apply...');
        await guestBtn.click({ force: true }).catch(() => {});
        await this.bridge.humanDelay(2000, 3500);
        await this.dismissCookieOverlays(externalPage);

        const guestFormLoaded = await this.areFormFieldsDirectlyOpen(externalPage);
        if (!guestFormLoaded) {
          this.recordOutcome(jobInfo, 'FAILED_GUEST_APPLY_LOAD', { code: 'CODE_GUEST_APPLY_FAILED', message: 'Guest form failed to load' }, options);
          return { status: 'failed', code: 'CODE_GUEST_APPLY_FAILED', message: 'Guest form failed to load.' };
        }
        return await this.executeStage3And4(externalPage, jobInfo, update, options);
      }

      // If Open ATS domain, it NEVER has an authentication gate. If form not open, check if job is closed
      if (isOpenAts) {
        const isClosedText = await externalPage.evaluate(() => {
          const t = (document.body?.innerText || '').toLowerCase();
          return t.includes('no longer accepting applications') || t.includes('position is closed') || t.includes('job has expired') || t.includes('job is closed');
        }).catch(() => false);
        if (isClosedText) {
          update('ℹ️ Direct Open ATS role is no longer accepting applications (job closed).');
          this.recordOutcome(jobInfo, 'FAILED_PORTAL_UNREACHABLE', { code: 'CODE_JOB_CLOSED', message: 'Job posting closed' }, options);
          return { status: 'skipped', code: 'CODE_JOB_CLOSED', message: 'Job posting closed' };
        }
        // Try clicking any "Apply for this job" or "Apply Now" CTA button to reveal/mount the form
        const applyCta = await externalPage.$(
          'a:has-text("Apply for this job"), button:has-text("Apply for this job"), a:has-text("Apply Now"), button:has-text("Apply Now"), [data-qa="apply-button"], [data-testid="apply-button"]'
        ).catch(() => null);
        if (applyCta && await applyCta.isVisible().catch(() => false)) {
          update('✓ Clicking "Apply" CTA to mount application form...');
          await applyCta.click({ force: true }).catch(() => {});
          await this.bridge.humanDelay(2500, 4000);
          if (await this.areFormFieldsDirectlyOpen(externalPage)) {
            return await this.executeStage3And4(externalPage, jobInfo, update, options);
          }
        }

        // Try waiting one more time for slow SPA render
        update('⏳ Re-checking dynamic ATS form mount...');
        await this.bridge.humanDelay(3000, 5000);
        if (await this.areFormFieldsDirectlyOpen(externalPage)) {
          return await this.executeStage3And4(externalPage, jobInfo, update, options);
        }
        update('❌ Direct Open ATS form fields could not be resolved.');
        this.recordOutcome(jobInfo, 'FAILED_PORTAL_UNREACHABLE', { code: 'CODE_ATS_FORM_NOT_RENDERED', message: 'Form failed to render' }, options);
        return { status: 'failed', code: 'CODE_ATS_FORM_NOT_RENDERED' };
      }

      // Check if real authentication gate exists (Password input or Login/SSO buttons)
      const hasAuthGate = (await externalPage.$('input[type="password"], [data-automation-id="signInSubmitButton"], button:has-text("Sign In"), a:has-text("Sign In"), button:has-text("Log In"), a:has-text("Log In"), button:has-text("Continue with Google"), button:has-text("Continue with LinkedIn"), button:has-text("Sign Up"), a:has-text("Sign Up")').catch(() => null)) !== null;

      if (!hasAuthGate) {
        update('🕷️ [Local Site Deep-Crawler] Scanning page for embedded ATS portals, application CTAs, or careers paths...');
        const localSiteCrawler = require('./localSiteCrawler');
        const crawlRes = await localSiteCrawler.resolvePortalOrForm(externalPage, jobInfo, update);
        if (crawlRes && crawlRes.resolved) {
          if (crawlRes.navigated) {
            update(`🚀 [Deep Crawler] Navigated to application portal: ${externalPage.url()}`);
            await this.bridge.humanDelay(2000, 3500);
            await this.dismissCookieOverlays(externalPage);
          }
          if (await this.areFormFieldsDirectlyOpen(externalPage)) {
            update('✓ [Deep Crawler] Application form fields resolved! Transitioning to Stage 3...');
            return await this.executeStage3And4(externalPage, jobInfo, update, options);
          }
          // Re-check for Auth Gate after crawling navigation
          const postCrawlAuthGate = (await externalPage.$('input[type="password"], [data-automation-id="signInSubmitButton"], button:has-text("Sign In"), a:has-text("Sign In"), button:has-text("Log In"), a:has-text("Log In"), button:has-text("Continue with Google"), button:has-text("Continue with LinkedIn"), button:has-text("Sign Up"), a:has-text("Sign Up")').catch(() => null)) !== null;
          if (postCrawlAuthGate) {
            update('🔐 [Deep Crawler] Application portal gated by authentication / signup. Entering Stage 2 Auth...');
            const authResult = await this.executeStage2Auth(externalPage, jobInfo, update, options);
            if (authResult?.status === 'auth_challenge_required' || authResult?.status === 'waiting_user_auth') {
              return authResult;
            }
            if (await this.areFormFieldsDirectlyOpen(externalPage)) {
              return await this.executeStage3And4(externalPage, jobInfo, update, options);
            }
          }
        } else if (crawlRes && crawlRes.isOutreachOnly && crawlRes.email) {
          update(`✉️ [Deep Crawler] Local page specifies direct founder outreach: ${crawlRes.email}`);
          return { status: 'outreach_only', message: `Founder email: ${crawlRes.email}` };
        }

        update('🤖 Triggering Multi-Agent Recovery Swarm: Asking Groq to inspect page and plan how to apply at all costs...');
        const multiAgentRecovery = require('./multiAgentRecovery');
        const recoveryResult = await multiAgentRecovery.attemptRecovery({
          page: externalPage,
          jobInfo,
          error: 'No open application form or authentication gate detected on career portal',
          onUpdate: update
        });

        if (recoveryResult && recoveryResult.resolved) {
          update('✓ Multi-Agent Recovery succeeded in unblocking page! Checking form fields...');
          if (await this.areFormFieldsDirectlyOpen(externalPage)) {
            return await this.executeStage3And4(externalPage, jobInfo, update, options);
          }
        } else if (recoveryResult && recoveryResult.status === 'outreach_only') {
          return { status: 'outreach_only', message: recoveryResult.message };
        }

        update('❌ No open application form or authentication gate detected on career portal.');
        this.recordOutcome(jobInfo, 'FAILED_PORTAL_UNREACHABLE', { code: 'CODE_NO_FORM_OR_AUTH_GATE', message: 'No open application form or authentication gate detected on career portal' }, options);
        return { status: 'failed', code: 'CODE_NO_FORM_OR_AUTH_GATE', message: 'No open application form or authentication gate detected on career portal' };
      }

      // ==========================================
      // STAGE 2: AUTH AND 2FA
      // ==========================================
      update('🔐 [Stage 2] Authentication Gate Encountered. Classifying auth modalities...');
      const authResult = await this.executeStage2Auth(externalPage, jobInfo, update, options);
      if (authResult.status !== 'authenticated') {
        return authResult;
      }

      // Once Auth + 2FA cleared, execute Stage 3 and 4
      return await this.executeStage3And4(externalPage, jobInfo, update, options);

    } catch (err) {
      update(`❌ External Apply Pipeline Exception: ${err.message}`);
      const multiAgentRecovery = require('./multiAgentRecovery');
      const recoveryResult = await multiAgentRecovery.attemptRecovery({
        page: externalPage,
        jobInfo,
        error: err.message,
        onUpdate: update
      }).catch(() => null);

      if (recoveryResult && recoveryResult.resolved) {
        return await this.executeStage3And4(externalPage, jobInfo, update, options);
      } else if (recoveryResult && recoveryResult.status === 'outreach_only') {
        return { status: 'outreach_only', message: recoveryResult.message };
      }

      this.recordOutcome(jobInfo, 'FAILED_PORTAL_UNREACHABLE', { code: 'CODE_PIPELINE_EXCEPTION', message: err.message }, options);
      return { status: 'failed', code: 'CODE_PIPELINE_EXCEPTION', message: err.message };
    }
  }

  /**
   * Stage 2: Authentication, Vault 2PC, Social OAuth & 2FA
   */
  async promptInteractiveAuthRecovery(page, jobInfo, update, options, reasonText) {
    if (options._interactiveLoginAttempted || options.allowInteractiveLogin === false) {
      return false;
    }
    options._interactiveLoginAttempted = true;
    const currentUrl = (page && !page.isClosed() && page.url() && page.url() !== 'about:blank')
      ? page.url()
      : (jobInfo.url || '');
    const domain = vaultManager.getTenantKey(currentUrl);
    const msg = reasonText || `Login required on ${domain} while applying to "${jobInfo.title || 'role'}" at "${jobInfo.company || 'company'}". Please log in inside the opened real Chrome window — your credentials will be saved automatically.`;

    update(`🔐 [Interactive Login] ${msg}`);
    const loginRes = await autoLoginEngine.promptInteractiveLogin({
      platform: jobInfo.platform || 'external',
      url: currentUrl,
      job: jobInfo,
      message: msg,
      targetPage: page
    });

    if (loginRes && loginRes.status === 'logged_in') {
      update('✓ Login confirmed & credentials saved! Resuming application...');
      try {
        const resumeUrl = jobInfo.url || currentUrl;
        if (resumeUrl && page && !page.isClosed()) {
          await page.goto(resumeUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
          await this.bridge.humanDelay(1500, 2500);
          await this.dismissCookieOverlays(page);
        }
      } catch (_) {}
      return true;
    }

    return false;
  }

  /**
   * Stage 2: Authentication & 2FA Gatekeeper Pipeline
   */
  async executeStage2Auth(page, jobInfo, update, options) {
    const targetUrl = (page.url() && page.url() !== 'about:blank') ? page.url() : (jobInfo.url || '');
    const tenantOrigin = vaultManager.getTenantKey(targetUrl);

    // 1. Check for Enterprise SSO / SAML only
    const isSSOOnly = (await page.$('a:has-text("Company Single Sign-On"), button:has-text("Sign in with SSO"), a:has-text("Sign in with SSO")').catch(() => null)) !== null &&
                      (await page.$('input[type="password"]').catch(() => null)) === null;
    if (isSSOOnly) {
      const recovered = await this.promptInteractiveAuthRecovery(
        page,
        jobInfo,
        update,
        options,
        `Enterprise SSO login required on ${tenantOrigin} for "${jobInfo.title}" at "${jobInfo.company}". Please sign in using the opened Chrome window.`
      );
      if (recovered && await this.areFormFieldsDirectlyOpen(page)) {
        return { status: 'authenticated' };
      }
      if (!recovered) {
        update('🏢 Enterprise SSO/SAML-only portal detected. Queued for candidate manual login.');
        this.recordOutcome(jobInfo, 'BLOCKED_SSO_ONLY', { code: 'CODE_AUTH_SSO_SAML_ONLY' }, options);
        return { status: 'blocked', code: 'CODE_AUTH_SSO_SAML_ONLY', tenant: tenantOrigin };
      }
    }

    // 2. Check for Social OAuth (LinkedIn / Google)
    const oauthBtn = await page.$(
      'button:has-text("Apply with LinkedIn"), a:has-text("Apply with LinkedIn"), button:has-text("Sign in with LinkedIn"), button:has-text("Sign in with Google")'
    ).catch(() => null);

    if (oauthBtn && await oauthBtn.isVisible().catch(() => false)) {
      update('🔗 Social OAuth detected. Attempting 1-click active session handshake...');
      const popupPromise = page.context().waitForEvent('page', { timeout: 10000 }).catch(() => null);
      await oauthBtn.click({ force: true }).catch(() => {});
      const oauthPopup = await popupPromise;
      if (oauthPopup) {
        await this.bridge.humanDelay(3000, 5000);
        await oauthPopup.close().catch(() => {});
      }
      await this.bridge.humanDelay(2000, 3500);

      const hasPasswordForm = (await page.$('input[type="password"]').catch(() => null)) !== null;
      const isAuthCleared = !(await page.$('button:has-text("Sign in with LinkedIn"), button:has-text("Log In")').catch(() => null));
      if (!isAuthCleared && !hasPasswordForm) {
        const recovered = await this.promptInteractiveAuthRecovery(
          page,
          jobInfo,
          update,
          options,
          `Login required on ${tenantOrigin} for "${jobInfo.title}" at "${jobInfo.company}". Please sign in using the opened Chrome window.`
        );
        if (recovered && await this.areFormFieldsDirectlyOpen(page)) {
          return { status: 'authenticated' };
        }
        if (!recovered) {
          this.recordOutcome(jobInfo, 'FAILED_OAUTH_NO_FALLBACK', { code: 'CODE_OAUTH_FAILED_NO_FALLBACK' }, options);
          return { status: 'failed', code: 'CODE_OAUTH_FAILED_NO_FALLBACK' };
        }
      }
    }

    // 3. Vault Credentials Query for Tenant
    const creds = vaultManager.getCredentials(targetUrl);
    const hasPasswordForm = (await page.$('input[type="password"]').catch(() => null)) !== null;

    if (creds && creds.status === 'ACTIVE_CREDENTIAL' && hasPasswordForm) {
      update(`🔑 Found active encrypted credentials for tenant "${tenantOrigin}". Decrypting and signing in...`);
      await this.safeType(page, 'input[data-automation-id="email"], input[type="email"], input[name*="user" i], input[name*="email" i]', creds.email);
      await this.safeType(page, 'input[data-automation-id="password"], input[type="password"]', creds.password);

      const signInBtn = await page.$('button[data-automation-id="signInSubmitButton"], button[type="submit"], input[type="submit"], button:has-text("Sign In"), button:has-text("Log In")');
      if (signInBtn) await signInBtn.click({ force: true }).catch(() => {});
      await this.bridge.humanDelay(3000, 4500);

      // Post Sign-in CAPTCHA
      if (await this.isInteractiveCaptchaVisible(page)) {
        const recovered = await this.promptInteractiveAuthRecovery(
          page,
          jobInfo,
          update,
          options,
          `Login verification required on ${tenantOrigin}. Please log in inside the opened Chrome window.`
        );
        if (recovered && await this.areFormFieldsDirectlyOpen(page)) {
          return { status: 'authenticated' };
        }
        if (!recovered) {
          this.recordOutcome(jobInfo, 'BLOCKED_CAPTCHA', { stage: 'signin', code: 'CODE_CAPTCHA_SIGNIN_BLOCK' }, options);
          return { status: 'blocked', code: 'CODE_CAPTCHA_SIGNIN_BLOCK', stage: 'signin' };
        }
      }

      // Check if sign-in failed
      const hasBadCredsError = (await page.$('div:has-text("Invalid user name or password"), div:has-text("Account locked"), div:has-text("Incorrect email or password")').catch(() => null)) !== null;
      if (hasBadCredsError) {
        const recovered = await this.promptInteractiveAuthRecovery(
          page,
          jobInfo,
          update,
          options,
          `Saved credentials were rejected on ${tenantOrigin}. Please log in inside the opened Chrome window to update saved credentials.`
        );
        if (recovered && await this.areFormFieldsDirectlyOpen(page)) {
          return { status: 'authenticated' };
        }
        if (!recovered) {
          this.recordOutcome(jobInfo, 'FAILED_CREDENTIALS_REJECTED', { code: 'CODE_VAULT_CREDENTIALS_REJECTED' }, options);
          return { status: 'failed', code: 'CODE_VAULT_CREDENTIALS_REJECTED' };
        }
      }
    } else if (hasPasswordForm) {
      const createAccTab = await page.$('a[data-automation-id="createAccountLink"], a:has-text("Create Account"), button:has-text("Create Account"), a:has-text("Register"), button:has-text("Register"), a:has-text("Sign up"), button:has-text("Sign up"), a:has-text("Sign Up"), button:has-text("Sign Up")');
      const isPureSignInPage = !createAccTab && !(await page.$('button:has-text("Create Account"), button:has-text("Register"), button:has-text("Sign Up")').catch(() => null));

      if (isPureSignInPage) {
        const recovered = await this.promptInteractiveAuthRecovery(
          page,
          jobInfo,
          update,
          options,
          `Login required on ${tenantOrigin} for "${jobInfo.title}" at "${jobInfo.company}". Please sign in using the opened Chrome window — your credentials will be saved.`
        );
        if (recovered && await this.areFormFieldsDirectlyOpen(page)) {
          return { status: 'authenticated' };
        }
        if (!recovered) {
          this.recordOutcome(jobInfo, 'FAILED_CREDENTIALS_REJECTED', { code: 'CODE_USER_LOGIN_REQUIRED' }, options);
          return { status: 'needs_user_login', code: 'CODE_USER_LOGIN_REQUIRED' };
        }
      } else {
        // Registration with Two-Phase Commit (2PC)
        const candidateEmail = this.getCandidateEmail();
        const compliantPassword = vaultManager.generateCompliantPassword();

        update(`📝 No credentials in vault for "${tenantOrigin}". Phase 1 (2PC): Writing PENDING credentials to encrypted vault...`);
        vaultManager.savePendingCredentials(targetUrl, { email: candidateEmail, password: compliantPassword });

        if (createAccTab) {
          await createAccTab.click().catch(() => {});
          await this.bridge.humanDelay(1500, 2500);
        }

        // 1. Fill First Name & Last Name & Full Name if present
        await this.safeType(page, 'input[data-automation-id*="firstName"], input[name*="first" i], input[id*="first" i], input[placeholder*="first" i]', 'SHOAIB');
        await this.safeType(page, 'input[data-automation-id*="lastName"], input[name*="last" i], input[id*="last" i], input[placeholder*="last" i]', 'AKHTAR');
        
        // 2. Fill Username / YC ID if present
        await this.safeType(page, 'input[id="ycid-input"], input[name="username" i], input[name*="user" i]', 'shoaib_akhtar_ai');

        // 3. Fill Email
        await this.safeType(page, 'input[data-automation-id="email"], input[type="email"], input[name*="email" i]', candidateEmail);
        
        // 4. Fill Password & Confirm Password
        const pwds = await page.$$('input[type="password"]');
        for (const pInput of pwds) {
          await pInput.fill(compliantPassword).catch(() => {});
          await this.bridge.humanDelay(150, 250);
        }

        // 5. Accept terms checkboxes
        const termsCheck = await page.$('input[data-automation-id="createAccountCheckbox"], input[type="checkbox"]');
        if (termsCheck && !(await termsCheck.isChecked().catch(() => true))) {
          await termsCheck.check().catch(() => {});
        }

        // 6. Submit Registration
        const regSubmit = await page.$('button[data-automation-id="createAccountSubmitButton"], button[type="submit"], input[type="submit"], button:has-text("Create Account"), button:has-text("Register"), button:has-text("Sign up"), button:has-text("Sign Up")');
        if (regSubmit) await regSubmit.click({ force: true }).catch(() => {});
        await this.bridge.humanDelay(3000, 5000);

        // Post Register CAPTCHA
        if (await this.isInteractiveCaptchaVisible(page)) {
          const recovered = await this.promptInteractiveAuthRecovery(
            page,
            jobInfo,
            update,
            options,
            `Please complete login/verification on ${tenantOrigin} in the opened Chrome window.`
          );
          if (recovered && await this.areFormFieldsDirectlyOpen(page)) {
            return { status: 'authenticated' };
          }
          if (!recovered) {
            this.recordOutcome(jobInfo, 'BLOCKED_CAPTCHA', { stage: 'register', code: 'CODE_CAPTCHA_REGISTER_BLOCK' }, options);
            return { status: 'blocked', code: 'CODE_CAPTCHA_REGISTER_BLOCK', stage: 'register' };
          }
        }

        // Check if registration succeeded or email already registered
        const emailExists = (await page.$('div:has-text("already exists"), div:has-text("already registered"), div:has-text("account with this email")').catch(() => null)) !== null;
        if (emailExists) {
          update('⚠️ Email already registered on portal. Attempting Master Password Sign-In...');
          const masterPwd = this.getMasterPassword();
          let signedInWithMaster = false;
          if (masterPwd) {
            const loginTab = await page.$('a:has-text("Sign In"), button:has-text("Sign In"), a:has-text("Log In")');
            if (loginTab) await loginTab.click().catch(() => {});
            await this.bridge.humanDelay(1500, 2500);

            await this.safeType(page, 'input[type="email"], input[name*="email" i]', candidateEmail);
            await this.safeType(page, 'input[type="password"]', masterPwd);
            const sBtn = await page.$('button[type="submit"], input[type="submit"], button:has-text("Sign In")');
            if (sBtn) await sBtn.click({ force: true }).catch(() => {});
            await this.bridge.humanDelay(3000, 4500);

            const masterSuccess = !(await this.isInteractiveCaptchaVisible(page)) &&
              (await page.$('div:has-text("Invalid user name or password")').catch(() => null)) === null;
            if (masterSuccess) {
              update('✓ Master password authenticated successfully. Phase 2 (2PC): Committing credentials to vault.');
              vaultManager.savePendingCredentials(targetUrl, { email: candidateEmail, password: masterPwd });
              vaultManager.commitCredentials(targetUrl);
              signedInWithMaster = true;
            }
          }
          if (!signedInWithMaster) {
            const recovered = await this.promptInteractiveAuthRecovery(
              page,
              jobInfo,
              update,
              options,
              `Account exists on ${tenantOrigin}. Please log in inside the opened Chrome window — your credentials will be saved.`
            );
            if (recovered && await this.areFormFieldsDirectlyOpen(page)) {
              return { status: 'authenticated' };
            }
            if (!recovered) {
              this.recordOutcome(jobInfo, 'FAILED_REG_POLICY', { code: 'CODE_ACCOUNT_EXISTS_NO_CREDENTIALS' }, options);
              return { status: 'failed', code: 'CODE_ACCOUNT_EXISTS_NO_CREDENTIALS' };
            }
          }
        } else {
          update('✓ Registration submitted. Phase 2 (2PC): Committing credentials to vault.');
          vaultManager.commitCredentials(targetUrl);
        }

        // Check Post-Reg Activation Barrier
        const activationRequired = (await page.$('div:has-text("activate your account"), div:has-text("verify your email"), div:has-text("verification link sent")').catch(() => null)) !== null;
        if (activationRequired) {
          update('📧 Email activation barrier active. Queued for candidate verification.');
          this.recordOutcome(jobInfo, 'BLOCKED_ACTIVATION_PENDING', { code: 'CODE_EMAIL_ACTIVATION_REQUIRED' }, options);
          return { status: 'blocked', code: 'CODE_EMAIL_ACTIVATION_REQUIRED' };
        }
      }
    }

    // 4. Handle 2FA Screen if Present
    const has2FAScreen = (await page.$('input[name*="otp" i], input[name*="code" i], input[id*="otp" i], div:has-text("Enter verification code"), div:has-text("Two-Factor Authentication")').catch(() => null)) !== null;
    if (has2FAScreen) {
      update('🛡️ 2FA Challenge detected on screen. Resolving 2FA modality...');
      const twoFaResult = await this.resolve2FA(page, targetUrl, update);
      if (twoFaResult.status !== 'verified') {
        const recovered = await this.promptInteractiveAuthRecovery(
          page,
          jobInfo,
          update,
          options,
          `2FA / Login required on ${tenantOrigin}. Please finish signing in inside the opened Chrome window.`
        );
        if (recovered && await this.areFormFieldsDirectlyOpen(page)) {
          return { status: 'authenticated' };
        }
        if (!recovered) {
          this.recordOutcome(jobInfo, twoFaResult.code, { code: twoFaResult.code, message: twoFaResult.message }, options);
          return twoFaResult;
        }
      }
    }

    // 5. Post-Auth Landing: Ensure application form is reachable
    const formReachable = await this.areFormFieldsDirectlyOpen(page);
    if (!formReachable) {
      update('Locating application form post-authentication...');
      const returnBtn = await page.$('a:has-text("Apply for this Job"), button:has-text("Apply for this Job"), a:has-text("Complete Application"), a:has-text("Start Application")');
      if (returnBtn && await returnBtn.isVisible().catch(() => false)) {
        await returnBtn.click({ force: true }).catch(() => {});
        await this.bridge.humanDelay(2000, 3500);
      }
      if (!await this.areFormFieldsDirectlyOpen(page)) {
        // AI Self-Healing: Call Groq Advisor to diagnose next action if post-auth form is not directly reachable
        try {
          if (groqAdvisor.isAvailable()) {
            update('🤖 Asking Groq AI Advisor to diagnose post-auth landing...');
            const advice = await groqAdvisor.adviseNextAction(page, 'Application form not found post-authentication');
            if (advice && advice.action === 'click') {
              const executed = await groqAdvisor.executeAdvice(page, advice, update);
              if (executed) {
                await this.bridge.humanDelay(2500, 4000);
              }
            }
          }
        } catch (_) {}
      }
      if (!await this.areFormFieldsDirectlyOpen(page)) {
        const stillLooksLikeLogin = (await page.$('input[type="password"], button:has-text("Sign In"), button:has-text("Log In")').catch(() => null)) !== null ||
          /login|signin|sign-in|auth/i.test(page.url() || '');
        if (stillLooksLikeLogin) {
          const recovered = await this.promptInteractiveAuthRecovery(
            page,
            jobInfo,
            update,
            options,
            `Please sign in on ${tenantOrigin} in the opened Chrome window to continue applying to "${jobInfo.title}".`
          );
          if (recovered && await this.areFormFieldsDirectlyOpen(page)) {
            return { status: 'authenticated' };
          }
        }
        this.recordOutcome(jobInfo, 'FAILED_POST_AUTH_FORM_LOST', { code: 'CODE_POST_AUTH_FORM_NOT_FOUND' }, options);
        return { status: 'failed', code: 'CODE_POST_AUTH_FORM_NOT_FOUND' };
      }
    }

    return { status: 'authenticated' };
  }

  /**
   * Resolve 2FA modality: TOTP, SMS/Email OTP, or Push/Magic Link
   */
  async resolve2FA(page, url, update) {
    const isTotp = (await page.$('div:has-text("Authenticator app"), div:has-text("TOTP")').catch(() => null)) !== null;
    const isPush = (await page.$('div:has-text("Approve the notification"), div:has-text("Check your mobile device")').catch(() => null)) !== null;

    if (isTotp) {
      const creds = vaultManager.getCredentials(url);
      if (creds && creds.totpSecret) {
        const token = vaultManager.generateTOTP(creds.totpSecret);
        if (token) {
          update(`✓ Computed RFC-6238 TOTP (${token}). Auto-injecting...`);
          await this.safeType(page, 'input[name*="code" i], input[name*="otp" i]', token);
          const verifyBtn = await page.$('button:has-text("Verify"), button:has-text("Submit"), input[type="submit"]');
          if (verifyBtn) await verifyBtn.click().catch(() => {});
          await this.bridge.humanDelay(2000, 3500);
          return { status: 'verified' };
        }
      }
    }

    if (isPush) {
      update('📱 Push approval triggered. Waiting for device approval (max 120s)...');
      const start = Date.now();
      while (Date.now() - start < 120000) {
        await this.bridge.humanDelay(2500, 3500);
        const spinnerDetached = !(await page.$('div.spinner, div[aria-label="Loading"]').catch(() => null));
        if (spinnerDetached && await this.areFormFieldsDirectlyOpen(page)) {
          return { status: 'verified' };
        }
      }
      return { status: 'failed', code: 'TIMEOUT_2FA', message: 'Push approval timed out after 120s' };
    }

    // Default: Alert user for 6-digit OTP code (120s window)
    update('🔔 ALERT: 2FA Verification code requested. Enter code in open Chrome tab (120s window)...');
    const start = Date.now();
    while (Date.now() - start < 120000) {
      await this.bridge.humanDelay(2000, 3000);
      const isCleared = !(await page.$('input[name*="otp" i], input[name*="code" i]').catch(() => null));
      if (isCleared || await this.areFormFieldsDirectlyOpen(page)) {
        return { status: 'verified' };
      }
    }
    return { status: 'failed', code: 'TIMEOUT_2FA', message: 'User OTP entry timed out after 120s' };
  }

  /**
   * Stage 3 & 4: Upload Resume First -> Multi-Step Wizard Engine -> Final Submit & Audit
   */
  async executeStage3And4(page, jobInfo, update, options) {
    // ==========================================
    // STAGE 3: UPLOAD AND WIZARD
    // ==========================================
    update('📄 [Stage 3] Synthesizing job-tailored ATS CV vector PDF...');
    let tailoredCV = null;
    try {
      tailoredCV = await pdfRenderer.renderTailoredCV(jobInfo);
      jobInfo.tailoredCV = tailoredCV.fileName;
      update(`✓ Tailored CV ready: ${tailoredCV.fileName} (${Math.round(tailoredCV.fileSize / 1024)} KB)`);
    } catch (e) {
      update(`⚠️ CV generator note: ${e.message}`);
    }

    // Upload Resume FIRST (prefer #_systemfield_resume sequentially so we don't hit the top Autofill parser that overwrites fields mid-fill)
    if (tailoredCV && fs.existsSync(tailoredCV.filePath)) {
      const fileInput = (await page.$('input#_systemfield_resume[type="file"]').catch(() => null))
        || (await page.$('div[data-automation-id="file-upload-drop-zone"] input[type="file"]').catch(() => null))
        || (await page.$('input[type="file"]').catch(() => null));
      if (fileInput) {
        update('📤 Uploading tailored CV FIRST to trigger ATS parser...');
        let ashbyUploadDone = false;
        const isAshby = (page.url() || '').includes('ashbyhq.com');
        const uploadRespHandler = async (res) => {
          if (res.url().includes('op=ApiSetFormValueToFile')) {
            ashbyUploadDone = true;
          }
        };
        if (isAshby) page.on('response', uploadRespHandler);
        try {
          await fileInput.setInputFiles(tailoredCV.filePath);
          update('⏳ Waiting for ATS upload confirmation and DOM to settle (max 15s)...');
          if (isAshby) {
            const startWait = Date.now();
            while (!ashbyUploadDone && Date.now() - startWait < 12000) {
              const hasReplace = await page.evaluate((id) => {
                const el = document.querySelector(id);
                const entry = el ? el.closest('.ashby-application-form-field-entry') : null;
                return Boolean(entry && /replace/i.test(entry.innerText || ''));
              }, '#_systemfield_resume').catch(() => false);
              if (hasReplace) {
                ashbyUploadDone = true;
                break;
              }
              await new Promise(r => setTimeout(r, 400));
            }
            if (!ashbyUploadDone) {
              update('⚠️ Ashby resume upload confirmation timed out after 12s.');
            }
          } else {
            await this.bridge.humanDelay(3500, 5500);
          }
        } catch (uploadErr) {
          update(`⚠️ CV upload failed: ${uploadErr.message}`);
        } finally {
          if (isAshby) page.off('response', uploadRespHandler);
        }
        await this.bridge.humanDelay(500, 1200);
      }
    }

    // Initialize Wizard Engine ONCE
    let stepCounter = 0;
    let healAttempts = 0;

    while (true) {
      // 1. Session Liveness Check
      const isLoginRedirect = (await page.$('input[type="password"]:not([style*="display: none"])').catch(() => null)) !== null &&
                              !(await this.areFormFieldsDirectlyOpen(page));
      if (isLoginRedirect) {
        this.recordOutcome(jobInfo, 'FAILED_SESSION_EXPIRED', { code: 'CODE_WIZARD_SESSION_EXPIRED' }, options);
        return { status: 'failed', code: 'CODE_WIZARD_SESSION_EXPIRED' };
      }

      // 2. Step Circuit Breaker (< 12)
      if (stepCounter >= 12) {
        this.recordOutcome(jobInfo, 'FAILED_WIZARD_CYCLIC_LOOP', { code: 'CODE_WIZARD_CYCLIC_OVERFLOW' }, options);
        return { status: 'failed', code: 'CODE_WIZARD_CYCLIC_OVERFLOW' };
      }

      update(`📝 [Wizard Step ${stepCounter + 1}] Scanning visible fields & mapping data...`);
      await this.dismissCookieOverlays(page);

      // 3. Tier 1 Deterministic Fields (Zero AI Guessing)
      await this.applyTier1Deterministic(page, jobInfo);

      // Check for Mandatory Tier 1 Unmapped
      const mandatoryMissing = await this.checkMandatoryTier1Missing(page);
      if (mandatoryMissing) {
        update(`🛑 Mandatory legal/regulatory field missing in profile.json (${mandatoryMissing}). Aborting safely.`);
        this.recordOutcome(jobInfo, 'FAILED_MISSING_LEGAL_CONFIG', { code: 'CODE_MANDATORY_LEGAL_FIELD_UNMAPPED', notes: mandatoryMissing }, options);
        return { status: 'blocked', code: 'CODE_MANDATORY_LEGAL_FIELD_UNMAPPED', missingField: mandatoryMissing };
      }

      // 4. Whole-Form AI Planner (send full unfilled form schema to Groq in 1 call) + Tier 2 fallback
      if (groqAdvisor.isAvailable() || process.env.AGY_CLOUD_GATEWAY_URL) {
        await groqAdvisor.fillWholeFormWithGroq(page, jobInfo, this.getProfile(), update);
      }
      await this.applyTier2Generative(page, jobInfo, update);

      // 5. Evaluate Primary Action Button (Pick the VISIBLE button on the active wizard page)
      const allSubmitBtns = await page.$$(
        'button[data-automation-id="bottom-navigation-submit-button"], input#submit_app, button#submit_app, input[type="submit"][value*="Submit" i], input[type="submit"][value*="Apply" i], button:has-text("Submit Application"), button:has-text("Complete Application"), button:has-text("Submit application"), button[type="submit"]:has-text("Submit")'
      ).catch(() => []);
      let submitBtn = null;
      for (const btn of allSubmitBtns) {
        if (await btn.isVisible().catch(() => false)) {
          submitBtn = btn;
          break;
        }
      }

      const allNextBtns = await page.$$(
        'button[data-automation-id="bottom-navigation-next-button"], button:has-text("Next"), button:has-text("Save & Continue"), button:has-text("Continue"), button:has-text("Save and Continue"), input[value="Next"]'
      ).catch(() => []);
      let nextBtn = null;
      for (const btn of allNextBtns) {
        if (await btn.isVisible().catch(() => false)) {
          nextBtn = btn;
          break;
        }
      }

      if (!submitBtn && !nextBtn) {
        // HYBRID SEMANTIC RESOLVER FALLBACK:
        // When standard DOM queries fail on custom components, query Accessibility Tree
        this.log(update, '🌲 Standard DOM found no Next or Submit button. Calling Accessibility Tree (a11y)...');
        nextBtn = await semanticResolver.resolveActionButton(page, 'next');
        submitBtn = await semanticResolver.resolveActionButton(page, 'submit');
      }

      // GROQ AI ADVISOR FALLBACK:
      // If neither DOM nor a11y tree found the button, ask Groq to inspect the page layout (max 2 attempts per wizard)
      if (!submitBtn && !nextBtn) {
        try {
          if (groqAdvisor.isAvailable() && healAttempts < 2) {
            healAttempts++;
            this.log(update, `🤖 Standard DOM and a11y tree found no Next/Submit button. Asking Groq AI Advisor (Attempt ${healAttempts}/2)...`);
            const advice = await groqAdvisor.adviseNextAction(page, 'No Next or Submit button found on wizard step');
            if (advice && advice.action === 'click') {
              const executed = await groqAdvisor.executeAdvice(page, advice, update);
              if (executed) {
                await this.bridge.humanDelay(2000, 3500);
                stepCounter++;
                continue;
              }
            }
          }
        } catch (_) {}
      }

      if (submitBtn && !nextBtn) {
        // Reached Submit page -> Transition to Stage 4
        update('🎯 Final submit button reached. Transitioning to Stage 4 Submit & Verify...');
        break;
      }

      if (nextBtn) {
        update(`Clicking "Next / Continue" (Step ${stepCounter + 1})...`);
        await nextBtn.click({ force: true }).catch(() => {});
        await this.bridge.humanDelay(2000, 3500);

        // Step Transition CAPTCHA
        if (await this.isInteractiveCaptchaVisible(page)) {
          this.recordOutcome(jobInfo, 'BLOCKED_CAPTCHA', { stage: 'step', code: 'CODE_CAPTCHA_STEP_BLOCK' }, options);
          return { status: 'blocked', code: 'CODE_CAPTCHA_STEP_BLOCK', stage: 'step' };
        }

        // Audit Step Validation Errors
        const hasValidationErrors = (await page.$('.error, .is-invalid, [aria-invalid="true"], .field-error, [class*="error-message"], [class*="form-error"], [class*="alert-danger"], .alert-error').catch(() => null)) !== null;
        if (!hasValidationErrors) {
          // Clean Transition: advance step counter and reset heal counter
          stepCounter++;
          healAttempts = 0;
          continue;
        } else {
          // Validation Error Present: Invoke Internal Agent System
          update(`⚠️ Form highlighted validation error (Step ${stepCounter + 1}). Invoking Internal Agent System to diagnose and resolve...`);
          const healing = await internalAgentSystem.handleObstacle({
            page,
            dialog: null,
            jobInfo,
            error: new Error('Validation error highlighted on form step'),
            step: stepCounter + 1,
            platform: 'Universal ATS',
            onUpdate: update,
            orchestrator: options.orchestrator
          });

          if (healing.resolved) {
            stepCounter++;
            continue;
          } else {
            this.recordOutcome(jobInfo, 'CANCELED_AI_CLUELESS', { code: 'CODE_STEP_VALIDATION_CANCELED', message: healing.clientMessage }, options);
            return { status: 'canceled', clientMessage: healing.clientMessage, message: healing.clientMessage };
          }
        }
      }

      // Neither Next nor Submit button found: Invoke Internal Agent System
      update('❌ No recognizable Next or Submit button found on active step. Invoking Internal Agent System...');
      const healing = await internalAgentSystem.handleObstacle({
        page,
        dialog: null,
        jobInfo,
        error: new Error('No recognizable Next or Submit button found on ATS wizard step'),
        step: stepCounter + 1,
        platform: 'Universal ATS',
        onUpdate: update,
        orchestrator: options.orchestrator
      });

      if (healing.resolved) {
        stepCounter++;
        continue;
      } else {
        this.recordOutcome(jobInfo, 'CANCELED_AI_CLUELESS', { code: 'CODE_WIZARD_NO_BUTTON_CANCELED', message: healing.clientMessage }, options);
        return { status: 'canceled', clientMessage: healing.clientMessage, message: healing.clientMessage };
      }
    }

    // ==========================================
    // STAGE 4: SUBMIT AND VERIFY
    // ==========================================
    update('🚀 [Stage 4] Preparing Final Submission & Verification...');
    const execMode = options.mode || options.settings?.execution?.mode || 'autonomous';
    // User requested: "No wait for any human - do everything by it self"
    // So isReviewMode is disabled unless explicitly requested via review mode
    const isReviewMode = execMode === 'review';

    if (isReviewMode) {
      update('🔔 [Review Mode] Application complete. Pausing for candidate review...');
      await this.bridge.humanDelay(5000, 8000);
    }

    // Dry-Run Interceptor: Stop before final submit click
    const isDryRun = options.dryRun === true || options.settings?.execution?.dryRun === true || process.argv.includes('--dry-run');
    if (isDryRun) {
      update('🧪 [DRY-RUN] Pre-submit dry-run gate reached. Stopping execution before final submit click.');
      update(`✓ Form is fully filled with tailored CV (${tailoredCV?.fileName || 'standard'}) and ready for inspection.`);
      return { status: 'dry_run_complete', code: 'DRY_RUN_STOPPED_BEFORE_SUBMIT', page, tailoredCV: tailoredCV?.fileName };
    }

    // Pre-Submit CAPTCHA Audit
    if (await this.isInteractiveCaptchaVisible(page)) {
      this.recordOutcome(jobInfo, 'BLOCKED_CAPTCHA', { stage: 'submit', code: 'CODE_CAPTCHA_SUBMIT_BLOCK' }, options);
      return { status: 'blocked', code: 'CODE_CAPTCHA_SUBMIT_BLOCK', stage: 'submit' };
    }

    const finalSubmitBtns = await page.$$(
      'button[data-automation-id="bottom-navigation-submit-button"], button:has-text("Submit Application"), input[type="submit"], button:has-text("Complete Application"), button:has-text("Submit"), button:has-text("Send Application")'
    ).catch(() => []);
    let finalSubmitBtn = null;
    for (const btn of finalSubmitBtns) {
      if (await btn.isVisible().catch(() => false)) {
        finalSubmitBtn = btn;
        break;
      }
    }

    if (!finalSubmitBtn) {
      this.log(update, '🌲 DOM found no final submit button. Invoking Semantic Resolver...');
      finalSubmitBtn = await semanticResolver.resolveActionButton(page, 'submit');
    }

    if (finalSubmitBtn && await finalSubmitBtn.isVisible().catch(() => false)) {
      if (await finalSubmitBtn.isDisabled().catch(() => false)) {
        await this.bridge.humanDelay(2000, 3000);
      }
      if (await finalSubmitBtn.isDisabled().catch(() => false)) {
        update('⚠️ Final submit button is disabled; refusing to force-click an incomplete form.');
        this.recordOutcome(jobInfo, 'UNVERIFIED_MANUAL_CHECK', {
          code: 'CODE_SUBMIT_BUTTON_DISABLED',
          cvUsed: tailoredCV?.fileName,
          notes: 'Submit button remained disabled before final click'
        }, options);
        return { status: 'unverified', code: 'UNVERIFIED_MANUAL_CHECK', reason: 'Submit button remained disabled', tailoredCV: tailoredCV?.fileName };
      }

      await finalSubmitBtn.scrollIntoViewIfNeeded().catch(() => {});
      const submitNetInfo = { status: null, errorMessage: null, spamOrCaptcha: false, rawOp: null, summary: null };
      const submitRespHandler = async (res) => {
        try {
          const url = res.url() || '';
          if (res.request().method() !== 'POST') return;
          if (!/SubmitApplication|submit_application|api\/non-user-graphql|greenhouse\.io|lever\.co|applications?(\/|\?|$)/i.test(url)) return;
          if (/ApiCreateFileUploadHandle|ApiSetFormValueToFile|ApiJobPosting|ApiOrganization/i.test(url)) return;
          submitNetInfo.status = res.status();
          submitNetInfo.rawOp = url.slice(0, 120);
          const ct = res.headers()['content-type'] || '';
          if (ct.includes('json')) {
            const body = await res.json().catch(() => null);
            const typName = body?.data?.submitApplicationFormAction?.applicationFormResult?.__typename || '';
            if (typName === 'FormSubmitSuccess') {
              submitNetInfo.apiConfirmedSuccess = true;
            }
            const gqlErr = body?.errors?.[0]?.message || body?.data?.submitApplicationForm?.errors?.[0]?.message || body?.data?.submitApplication?.errors?.[0]?.message || body?.error || null;
            if (gqlErr) {
              submitNetInfo.errorMessage = String(gqlErr).slice(0, 200);
              if (/spam|captcha|recaptcha|bot|verify/i.test(submitNetInfo.errorMessage)) {
                submitNetInfo.spamOrCaptcha = true;
              }
            }
            const bodyStr = JSON.stringify(body || {}).slice(0, 250);
            submitNetInfo.summary = `HTTP ${res.status()} ${url.split('?').pop() || ''} -> ${gqlErr || bodyStr}`;
          } else {
            submitNetInfo.summary = `HTTP ${res.status()} ${url.split('?').pop() || ''}`;
          }
        } catch (_) {}
      };
      page.on('response', submitRespHandler);
      try {
        update('Dispatched Final "Submit Application" click...');
        await finalSubmitBtn.click().catch(err => update(`⚠️ Submit click warning: ${err.message}`));
        update('Waiting for submission response and DOM confirmation receipt...');
        await this.bridge.humanDelay(4000, 7000);

        if (await this.isInteractiveCaptchaVisible(page)) {
          this.recordOutcome(jobInfo, 'BLOCKED_CAPTCHA', { stage: 'submit', code: 'CODE_CAPTCHA_POST_SUBMIT_BLOCK' }, options);
          return { status: 'blocked', code: 'CODE_CAPTCHA_POST_SUBMIT_BLOCK', stage: 'submit', reason: 'Interactive CAPTCHA displayed after submit' };
        }

        // Run Two-Step Verification for External ATS
        const verification = await this.verifyExternalSubmission(page, update, submitNetInfo);

        if (verification.confirmed) {
          update('🎉 APPLIED_CONFIRMED! Valid proof receipt detected in DOM via 2-Step Verification.');
          this.recordOutcome(jobInfo, 'APPLIED_CONFIRMED', {
            code: 'CODE_APPLICATION_CONFIRMED',
            cvUsed: tailoredCV?.fileName,
            notes: `Verified via 2-step verification (${verification.type})`
          }, options);
          return { status: 'applied', code: 'APPLIED_CONFIRMED', tailoredCV: tailoredCV?.fileName };
        } else if (verification.captchaBlocked) {
          update(`🛡️ Submission blocked by anti-bot/CAPTCHA: ${verification.reason}`);
          this.recordOutcome(jobInfo, 'BLOCKED_CAPTCHA', {
            stage: 'submit',
            code: 'CODE_CAPTCHA_SUBMIT_REJECTED',
            cvUsed: tailoredCV?.fileName,
            notes: verification.reason
          }, options);
          return { status: 'blocked', code: 'BLOCKED_CAPTCHA', reason: verification.reason, tailoredCV: tailoredCV?.fileName };
        } else {
          update(`⚠️ Unconfirmed / Verification failed: ${verification.reason}. Recording UNVERIFIED_MANUAL_CHECK.`);
          this.recordOutcome(jobInfo, 'UNVERIFIED_MANUAL_CHECK', {
            code: 'CODE_SUBMISSION_UNVERIFIED_STATE',
            cvUsed: tailoredCV?.fileName,
            notes: `Submit dispatched, verification failed: ${verification.reason}`
          }, options);
          return { status: 'unverified', code: 'UNVERIFIED_MANUAL_CHECK', reason: verification.reason, tailoredCV: tailoredCV?.fileName };
        }
      } finally {
        page.off('response', submitRespHandler);
      }
    }

    this.recordOutcome(jobInfo, 'FAILED_WIZARD_NO_BUTTON', { code: 'CODE_SUBMIT_BUTTON_NOT_FOUND' }, options);
    return { status: 'failed', code: 'CODE_SUBMIT_BUTTON_NOT_FOUND' };
  }

  /**
   * Tier 1 Deterministic Fields: Legal, Auth, EEO, Salary, Experience
   */
  async applyTier1Deterministic(page, jobInfo) {
    const profile = this.getProfile();
    const p = profile.personal || {};
    const w = profile.workAuthorization || {};
    const c = profile.compensationAndAvailability || {};

    // Standard Contact Fields (Support full name single input like Ashby, Greenhouse, Lever and split first/last)
    const fullName = `${p.firstName || 'Shoaib'} ${p.lastName || 'Akhtar'}`.trim();
    await this.safeType(page, 'input[name="name" i], input[id="name" i], input[id="_systemfield_name"], input[name="_systemfield_name"], input[placeholder*="full name" i], input[autocomplete="name"]', fullName);
    await this.safeType(page, 'input[name*="first_name" i], input[id*="first_name" i]', p.firstName || 'Shoaib');
    await this.safeType(page, 'input[name*="last_name" i], input[id*="last_name" i]', p.lastName || 'Akhtar');
    await this.safeType(page, 'input[type="email"], input[name*="email" i], input[id*="email" i], input[id="_systemfield_email"], input[name="_systemfield_email"]', p.email || 'onlyshoaib158@gmail.com');
    await this.safeType(page, 'input[type="tel"], input[name*="phone" i], input[id*="phone" i]', p.phone || '+923056054842');
    await this.safeType(page, 'input[name*="linkedin" i], input[id*="linkedin" i], input[aria-label*="linkedin" i]', p.links?.linkedin || 'https://www.linkedin.com/in/shoaib-akhtar-133103300/');
    await this.safeType(page, 'input[name*="github" i], input[id*="github" i], input[aria-label*="github" i]', p.links?.github || 'https://github.com/Shoaib-Akhtarr');
    await this.safeType(page, 'input[name*="twitter" i], input[id*="twitter" i], input[aria-label*="twitter" i], input[aria-label*="x profile" i]', p.links?.twitter || 'https://x.com');
    await this.safeType(page, 'input[name*="city" i], input[id*="city" i]', p.address?.city || 'Gujrat');

    // Ashby & Modern ATS Location / Country / Residence Fields
    const country = w.citizenship || p.address?.country || 'Pakistan';
    await this.safeType(page, 'input[aria-label*="passport country" i], input[placeholder*="passport" i]', country);
    await this.safeType(page, 'input[aria-label*="country of residence" i], input[placeholder*="residence" i]', country);

    // Salary Expectations
    if (c.desiredSalaryNumeric) {
      await this.safeType(page, 'input[name*="salary" i], input[placeholder*="salary" i]', String(c.desiredSalaryNumeric));
    }

    // Work Authorization Selects / Radios
    // Workday Specific Name and Contact Fields
    await this.safeType(page, 'input[data-automation-id="legalNameSection_firstName"]', p.firstName || 'Shoaib');
    await this.safeType(page, 'input[data-automation-id="legalNameSection_lastName"]', p.lastName || 'Akhtar');
    await this.safeType(page, 'input[data-automation-id="phone-number"]', p.phone || '+923056054842');
    await this.safeType(page, 'input[data-automation-id="addressSection_addressLine1"]', p.address?.street || 'Model Town');
    await this.safeType(page, 'input[data-automation-id="addressSection_city"]', p.address?.city || 'Gujrat');
    await this.safeType(page, 'input[data-automation-id="addressSection_postalCode"]', p.address?.postalCode || '50700');

    // HYBRID SEMANTIC RESOLVER FALLBACK:
    // If DOM contact inputs were missed due to custom tags or obfuscation, resolve via Accessibility Tree
    const hasFirstNameInDom = (await page.$('input[name*="first_name" i], input[id*="first_name" i], input[data-automation-id="legalNameSection_firstName"]').catch(() => null)) !== null;
    if (!hasFirstNameInDom) {
      const semFirst = await semanticResolver.resolveInputField(page, /first name|given name/i, 'textbox');
      if (semFirst) await semFirst.fill(p.firstName || 'Shoaib').catch(() => {});
      const semLast = await semanticResolver.resolveInputField(page, /last name|family name/i, 'textbox');
      if (semLast) await semLast.fill(p.lastName || 'Akhtar').catch(() => {});
      const semEmail = await semanticResolver.resolveInputField(page, /email/i, 'textbox');
      if (semEmail) await semEmail.fill(p.email || 'onlyshoaib158@gmail.com').catch(() => {});
      const semPhone = await semanticResolver.resolveInputField(page, /phone|mobile/i, 'textbox');
      if (semPhone) await semPhone.fill(p.phone || '+923056054842').catch(() => {});
    }

    const selects = await page.$$('select');
    for (const sel of selects) {
      const label = await page.evaluate(el => {
        const l = el.closest('label') || document.querySelector(`label[for="${el.id}"]`);
        return l ? l.innerText.toLowerCase() : '';
      }, sel);

      if (label.includes('authorized to work') || label.includes('legally authorized')) {
        await sel.selectOption({ label: 'Yes' }).catch(() => {});
      } else if (label.includes('sponsorship') || label.includes('require visa')) {
        await sel.selectOption({ label: w.requireSponsorship || 'Yes' }).catch(() => {});
      }
    }

    // Legal Certifications / Terms Checkboxes (Respect explicit opt-in flag)
    const legal = profile.legalAttestations || {};
    const certChecks = await page.$$('input[type="checkbox"]');
    for (const chk of certChecks) {
      const label = await page.evaluate(el => el.closest('label')?.innerText.toLowerCase() || '', chk);
      
      const isCertification = label.includes('certify') || label.includes('truth') || label.includes('penalty of perjury');
      const isTerms = label.includes('terms') || label.includes('privacy') || label.includes('acknowledge');

      if (isCertification) {
        if (legal.consentToCertify === true) {
          if (!(await chk.isChecked().catch(() => true))) await chk.check().catch(() => {});
        }
      } else if (isTerms) {
        if (legal.consentToTerms !== false) {
          if (!(await chk.isChecked().catch(() => true))) await chk.check().catch(() => {});
        }
      }
    }
  }

  async checkMandatoryTier1Missing(page) {
    const profile = this.getProfile();
    const legal = profile.legalAttestations || {};

    // Check if mandatory certification checkbox is present without candidate opt-in
    if (legal.consentToCertify !== true) {
      const certChecks = await page.$$('input[type="checkbox"]');
      for (const chk of certChecks) {
        const label = await page.evaluate(el => el.closest('label')?.innerText.toLowerCase() || '', chk);
        if (label.includes('certify') || label.includes('truth') || label.includes('penalty of perjury')) {
          return 'consentToCertify_opt_in_missing';
        }
      }
    }

    const requiredInputs = await page.$$('input[required], select[required]');
    for (const inp of requiredInputs) {
      const val = await inp.inputValue().catch(() => '');
      if (!val) {
        const name = await inp.getAttribute('name') || await inp.getAttribute('id') || 'unnamed_field';
        if (name.toLowerCase().includes('legal') || name.toLowerCase().includes('sponsor') || name.toLowerCase().includes('clearance')) {
          return name;
        }
      }
    }
    return null;
  }

  /**
   * Tier 2 Generative Questions: Freeform Technical Essays & Role Fit
   */
  async applyTier2Generative(page, jobInfo, update = () => {}) {
    try {
      // 1. Textarea generative answers
      const textareas = await page.$$('textarea');
      for (const ta of textareas) {
        if (!(await ta.isVisible().catch(() => false))) continue;
        const currentVal = await ta.inputValue().catch(() => '');
        if (currentVal.length > 10) continue; // Already populated

        const label = await page.evaluate(el => {
          let l = el.closest('label') || document.querySelector(`label[for="${el.id}"]`);
          if (l) return l.innerText.trim();
          const container = el.closest('div, fieldset, section');
          if (container) {
            const heading = container.querySelector('h2, h3, h4, label, [class*="label"], [class*="heading"], [class*="title"], legend');
            if (heading) return heading.innerText.trim();
          }
          return '';
        }, ta);

        if (label) {
          const evalRes = await questionEngine.evaluateQuestionWithAI(label, 'textarea', [], jobInfo);
          const answerText = evalRes?.answer || (typeof evalRes === 'string' ? evalRes : '');
          if (answerText) {
            await ta.fill(String(answerText)).catch(() => {});
            await this.bridge.humanDelay(200, 400);
          }
        }
      }

      // 2. Custom input text answers (Ashby custom questions with text input, datepicker, location)
      const profile = this.getProfile();
      const links = profile.personal?.links || {};
      const cityCountry = [profile.personal?.address?.city || 'Gujrat', profile.workAuthorization?.citizenship || 'Pakistan'].filter(Boolean).join(', ');

      const textInputs = await page.$$('input:not([type]), input[type="text"]:not([id*="name"]):not([id*="email"]):not([id*="phone"]):not([id*="city"]):not([id*="salary"]), input[type="url"], input[type="date"]');
      for (const inp of textInputs) {
        if (!(await inp.isVisible().catch(() => false))) continue;
        const currentVal = await inp.inputValue().catch(() => '');
        if (currentVal.length > 0) continue;

        const meta = await page.evaluate(el => {
          let l = el.closest('label') || (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null);
          let labelText = l ? l.innerText.trim() : '';
          if (!labelText) {
            const container = el.closest('.ashby-application-form-field-entry, [class*="fieldEntry"], [class*="field"], [class*="Field"], div, fieldset, section');
            if (container) {
              const heading = container.querySelector('h2, h3, h4, label, [class*="label"], [class*="heading"], [class*="title"], legend');
              if (heading) labelText = heading.innerText.trim();
            }
          }
          return {
            label: labelText,
            placeholder: el.placeholder || '',
            type: el.type || 'text',
            className: el.className || ''
          };
        }, inp);

        const label = meta.label || '';
        const lower = label.toLowerCase();

        // 2a. Date pickers (e.g. Ashby react-datepicker "Pick date...")
        if (meta.type === 'date' || /pick date/i.test(meta.placeholder) || /ashby-application-form-input-date/i.test(meta.className)) {
          const startIso = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
          await inp.click().catch(() => {});
          await inp.fill(startIso).catch(() => {});
          await inp.press('Enter').catch(() => {});
          await inp.press('Escape').catch(() => {});
          await this.bridge.humanDelay(150, 300);
          continue;
        }

        // 2b. Location autocomplete ("Start typing...")
        if (/start typing/i.test(meta.placeholder) || /where are you.*based|current.*location/i.test(lower)) {
          const candidates = [profile.personal?.address?.city || 'Gujrat', 'Lahore', 'Pakistan'].filter((v, i, a) => v && a.indexOf(v) === i);
          let selected = false;
          for (const query of candidates) {
            await inp.click({ clickCount: 3 }).catch(() => {});
            await page.keyboard.press('Backspace').catch(() => {});
            await inp.type(query, { delay: 35 }).catch(() => {});
            const firstOpt = await page.waitForSelector(
              '.ashby-application-form-input-autocomplete-popup-result, [role="listbox"] [role="option"]',
              { state: 'visible', timeout: 2500 }
            ).catch(() => null);
            if (firstOpt) {
              await firstOpt.click().catch(() => {});
              selected = true;
              break;
            }
          }
          if (!selected) {
            await inp.press('ArrowDown').catch(() => {});
            await inp.press('Enter').catch(() => {});
          }
          await this.bridge.humanDelay(200, 400);
          continue;
        }

        // 2c. Deterministic social/link matching by label on UUID-named Ashby inputs (short labels only, never essay prompts)
        if (lower.length < 60 && !/tell us|describe|explain|what did|why/i.test(lower)) {
          if (/linkedin/i.test(lower) && links.linkedin) {
            await inp.fill(links.linkedin).catch(() => {});
            continue;
          }
          if (/github/i.test(lower) && links.github) {
            await inp.fill(links.github).catch(() => {});
            continue;
          }
          if (/twitter|x profile/i.test(lower) && links.twitter) {
            await inp.fill(links.twitter).catch(() => {});
            continue;
          }
          if (/portfolio|website|personal site/i.test(lower) && (links.portfolio || links.github)) {
            await inp.fill(links.portfolio || links.github).catch(() => {});
            continue;
          }
        }

        if (label && label.length > 3) {
          const evalRes = await questionEngine.evaluateQuestionWithAI(label, 'text', [], jobInfo);
          const answerText = evalRes?.answer || (typeof evalRes === 'string' ? evalRes : '');
          if (answerText) {
            await inp.fill(String(answerText)).catch(() => {});
            await this.bridge.humanDelay(150, 300);
          }
        }
      }

      // 3. Fieldset & Ashby field-entry checkbox / radio / Yes-No button groups
      const groupContainers = await page.$$('fieldset, .ashby-application-form-field-entry, [class*="fieldEntry"]');
      const handledPrompts = new Set();
      for (const fsEl of groupContainers) {
        if (!(await fsEl.isVisible().catch(() => false))) continue;
        const info = await page.evaluate(el => {
          const inputs = Array.from(el.querySelectorAll('input[type="checkbox"], input[type="radio"]'));
          const btns = Array.from(el.querySelectorAll('button')).filter(b => /^(yes|no)$/i.test((b.innerText || '').trim()));
          if (inputs.length === 0 && btns.length < 2) return null;

          const heading = el.querySelector('legend, label, [class*="label"], [class*="title"]');
          const prompt = heading ? heading.innerText.trim() : '';

          // Handle Ashby Yes/No toggle button pairs when no radio inputs exist
          if (btns.length >= 2 && inputs.every(i => i.type === 'checkbox' && !i.id.includes('labeled-checkbox'))) {
            const anySelected = btns.some(b => b.getAttribute('aria-pressed') === 'true' || /active|selected/i.test(b.className || ''));
            return {
              kind: 'yesno_buttons',
              anyChecked: anySelected,
              prompt,
              options: btns.map((b, idx) => ({ idx, label: (b.innerText || '').trim() }))
            };
          }

          const anyChecked = inputs.some(i => i.checked);
          const options = inputs.map((i, idx) => {
            const lbl = i.closest('label') || (i.id ? document.querySelector(`label[for="${CSS.escape(i.id)}"]`) : null);
            return {
              idx,
              type: i.type,
              label: (lbl ? lbl.innerText : i.name || '').trim()
            };
          }).filter(o => o.label);
          return { kind: 'inputs', anyChecked, prompt, options };
        }, fsEl).catch(() => null);

        if (!info || info.anyChecked || !info.prompt || info.options.length === 0) continue;
        if (handledPrompts.has(info.prompt)) continue;
        handledPrompts.add(info.prompt);

        const lowerPrompt = info.prompt.toLowerCase();
        // Skip optional EEO / demographic self-identification checkboxes unless required
        if (/sexual orientation|ethnicity|gender|veteran|communities do you belong/i.test(lowerPrompt)) {
          continue;
        }

        const optionLabels = info.options.map(o => o.label);
        let chosenLabel = '';

        if (/which location|locations? are you applying/i.test(lowerPrompt)) {
          chosenLabel = optionLabels.find(o => /remote/i.test(o)) || optionLabels[0];
        } else if (/hear about us|how did you find/i.test(lowerPrompt)) {
          chosenLabel = optionLabels.find(o => /linkedin|job board/i.test(o)) || optionLabels[0];
        } else if (/data consent|privacy policy|contact you about job|i agree|consent/i.test(lowerPrompt)) {
          chosenLabel = optionLabels.find(o => /\b(i agree|agree|yes|accept|allow|confirm)\b/i.test(o)) || optionLabels[0];
        } else if (info.kind === 'inputs' && info.options.length === 1 && info.options[0].type === 'checkbox') {
          const singleLabel = info.options[0].label;
          const isGeoLocked = /currently live in the country|based in the uk|based in poland|reside in/i.test(lowerPrompt);
          if (!isGeoLocked && /confirm|understand|acknowledge|agree|consent|terms|privacy/i.test(`${lowerPrompt} ${singleLabel.toLowerCase()}`)) {
            chosenLabel = singleLabel;
          }
        } else if (info.kind === 'yesno_buttons') {
          const evalRes = await questionEngine.evaluateQuestionWithAI(info.prompt, 'radio', optionLabels, jobInfo);
          const ans = String(evalRes?.answer || '').trim().toLowerCase();
          chosenLabel = optionLabels.find(o => o.toLowerCase() === ans) || '';
        } else {
          const inputType = info.options[0].type === 'radio' ? 'radio' : 'checkbox';
          const evalRes = await questionEngine.evaluateQuestionWithAI(info.prompt, inputType, optionLabels, jobInfo);
          const ans = String(evalRes?.answer || '').trim().toLowerCase();
          chosenLabel = optionLabels.find(o => o.toLowerCase() === ans || o.toLowerCase().includes(ans) || ans.includes(o.toLowerCase())) || '';
          if (!chosenLabel && !/optional|if applicable/i.test(lowerPrompt)) {
            chosenLabel = optionLabels[0];
          }
        }

        if (chosenLabel) {
          const targetOpt = info.options.find(o => o.label === chosenLabel);
          if (targetOpt) {
            if (info.kind === 'yesno_buttons') {
              const btns = await fsEl.$$('button');
              const yesNoBtns = [];
              for (const b of btns) {
                const t = (await b.innerText().catch(() => '')).trim();
                if (/^(yes|no)$/i.test(t)) yesNoBtns.push(b);
              }
              if (yesNoBtns[targetOpt.idx]) {
                await yesNoBtns[targetOpt.idx].click({ force: true }).catch(() => {});
                await this.bridge.humanDelay(150, 300);
              }
            } else {
              const inputs = await fsEl.$$('input[type="checkbox"], input[type="radio"]');
              const targetInp = inputs[targetOpt.idx];
              if (targetInp) {
                await targetInp.check({ force: true }).catch(async () => {
                  await targetInp.click({ force: true }).catch(() => {});
                });
                await this.bridge.humanDelay(150, 300);
              }
            }
          }
        }
      }
    } catch (err) {
      update(`⚠️ Tier 2 form-fill error: ${err.message}`);
      console.error('[ExternalApply] Tier 2 error:', err.message);
    }
  }

  /**
   * Fallback Helpers & Profile Accessors
   */
  getCandidateEmail() {
    const profile = this.getProfile();
    return profile.personal?.email || 'onlyshoaib158@gmail.com';
  }

  getMasterPassword() {
    const profile = this.getProfile();
    return profile.personal?.masterPassword || process.env.AUTONOMOUS_PORTAL_PASSWORD || 'ShoaibAkhtar2026!#';
  }

  getProfile() {
    try {
      const p = path.join(__dirname, '..', 'config', 'profile.json');
      if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf-8'));
    } catch (_) {}
    return {};
  }

  async findApplyButton(page) {
    const selectors = [
      'button:has-text("Apply on company website")',
      'a:has-text("Apply on company website")',
      'button:has-text("Apply on company site")',
      'a:has-text("Apply on company site")',
      'button:has-text("Apply")',
      'a:has-text("Apply")',
      '.jobs-apply-button'
    ];
    for (const sel of selectors) {
      const el = await page.$(sel).catch(() => null);
      if (el && await el.isVisible().catch(() => false)) {
        return el;
      }
    }

    // HYBRID SEMANTIC RESOLVER FALLBACK:
    // If standard DOM selectors fail, invoke Accessibility Tree (a11y)
    this.log(null, '🌲 Standard DOM found no Apply button. Falling back to Accessibility Tree (a11y)...');
    return await semanticResolver.resolveApplyButton(page);
  }

  async handleLinkedInRedirectModal(page, update) {
    try {
      const modalContinueBtn = await page.$(
        'button:has-text("Continue applying"), button:has-text("Continue"), a:has-text("Continue")'
      ).catch(() => null);
      if (modalContinueBtn && await modalContinueBtn.isVisible().catch(() => false)) {
        update('Bypassing LinkedIn external redirect confirmation dialog...');
        await modalContinueBtn.click({ force: true }).catch(() => {});
        await this.bridge.humanDelay(1000, 2000);
      }
    } catch (_) {}
  }

  async safeType(page, selector, text) {
    if (!text) return;
    try {
      const els = await page.$$(selector).catch(() => []);
      for (const el of els) {
        if (await el.isVisible().catch(() => false)) {
          const cur = await el.inputValue().catch(() => '');
          if (cur && cur.trim() === String(text).trim()) return;
          await el.click().catch(() => {});
          await el.fill(text).catch(() => {});
          await this.bridge.humanDelay(100, 250);
          return;
        }
      }
    } catch (_) {}
  }

  async applyDirectUrl(page, jobInfo, options = {}) {
    const isExplicitUserAction = options.force === true || options.clearance === true || options.manualApproval === true;
    const preFlight = tracker.evaluatePreFlightClass(jobInfo);
    if (preFlight.action === 'SKIP') {
      if (preFlight.class === 'COMPANY_DAILY_CAP') {
        this.log(options.onStatusUpdate, `🛡️ Golden Rule: Already applied to "${jobInfo.company}" today. Skipping.`);
        return { status: 'skipped', code: 'CODE_GOLDEN_RULE_COMPANY_ONCE_PER_DAY', reason: 'Golden Rule: max 1 application per company per day' };
      }
      if (preFlight.class === 'DONE' && !options.force) {
        this.log(options.onStatusUpdate, `⏭️ Pre-flight: Already applied within 90d. Skipping.`);
        return { status: 'skipped', code: 'CODE_PREFLIGHT_ALREADY_APPLIED', reason: 'Already applied' };
      }
      if (preFlight.class === 'HOLD') {
        if (isExplicitUserAction) {
          this.log(options.onStatusUpdate, `🔓 Pre-flight: Candidate clearance granted for "${jobInfo.title}". Bypassing prior HOLD (${preFlight.reason}).`);
        } else {
          this.log(options.onStatusUpdate, `⏸️ Pre-flight: Job on HOLD (${preFlight.reason}). Awaiting candidate clearance.`);
          return { status: 'skipped', code: 'CODE_PREFLIGHT_HOLD_PENDING_USER', reason: preFlight.reason };
        }
      } else if (preFlight.class === 'COOLDOWN') {
        if (isExplicitUserAction) {
          this.log(options.onStatusUpdate, `🔓 Pre-flight: Candidate clearance granted for "${jobInfo.title}". Bypassing COOLDOWN.`);
        } else {
          this.log(options.onStatusUpdate, `⏳ Pre-flight: Job in COOLDOWN (${preFlight.daysLeft || 7}d remaining, attempts: ${preFlight.attemptsCount}). Skipping.`);
          return { status: 'skipped', code: 'CODE_PREFLIGHT_COOLDOWN', reason: preFlight.reason };
        }
      }
    }

    // Prioritize direct application portal over discussion thread links (e.g. Hacker News comment URLs)
    let targetUrl = jobInfo.applyUrl || jobInfo.url;

    // Deep Description Scan: Check if description contains direct ATS or form links
    if (jobInfo.description) {
      const matchAts = jobInfo.description.match(/https?:\/\/(?:[a-zA-Z0-9-]+\.)?(?:forms\.gle|tally\.so|typeform\.com|ashbyhq\.com|greenhouse\.io|lever\.co|myworkdayjobs\.com|smartrecruiters\.com|bamboohr\.com|notion\.site)[^\s"'>]+/i);
      if (matchAts) {
        this.log(options.onStatusUpdate, `🎯 Extracted direct portal URL from job description: ${matchAts[0]}`);
        targetUrl = matchAts[0];
      }
    }

    // Filter out pure media/video links if another link exists
    if (targetUrl && (targetUrl.includes('youtube.com') || targetUrl.includes('youtu.be') || targetUrl.includes('vimeo.com'))) {
      if (jobInfo.description) {
        const anyUrl = jobInfo.description.match(/https?:\/\/[^\s"'>]+/g) || [];
        const nonVideo = anyUrl.find(u => !/youtube|youtu\.be|vimeo/i.test(u));
        if (nonVideo) targetUrl = nonVideo;
      }
    }

    if (jobInfo.applyUrl && (
      !targetUrl || 
      targetUrl.includes('news.ycombinator.com') || 
      /ashby|greenhouse|lever|workday|bamboohr|smartrecruiters|forms\.gle|typeform|tally/i.test(jobInfo.applyUrl)
    )) {
      targetUrl = jobInfo.applyUrl;
    }

    if (!targetUrl) {
      targetUrl = jobInfo.url || jobInfo.applyUrl;
    }

    if (targetUrl && (targetUrl.startsWith('mailto:') || (targetUrl.includes('@') && !targetUrl.startsWith('http')))) {
      this.log(options.onStatusUpdate, `✉️ Role requires direct email outreach: ${targetUrl}`);
      return { status: 'outreach_only', message: `Direct email required: ${targetUrl}` };
    }

    // Pillar 1: If URL is a LinkedIn post and description contains a hiring email, prioritize direct outreach
    if (targetUrl && targetUrl.includes('linkedin.com/jobs/view/')) {
      const desc = jobInfo.description || '';
      const emailMatch = desc.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
      if (emailMatch) {
        this.log(options.onStatusUpdate, `✉️ Identified direct hiring email in post description: ${emailMatch[0]}. Switching to Founder Outreach.`);
        jobInfo.contactEmail = emailMatch[0];
        return {
          status: 'outreach_only',
          code: 'CODE_DIRECT_EMAIL_AVAILABLE',
          message: `This role accepts applications directly via hiring email (${emailMatch[0]}). Ready-to-send Laszlo Bock outreach note has been generated.`
        };
      }
    }

    const destUrl = this.normalizeAtsUrl(targetUrl);
    if (!destUrl || !destUrl.startsWith('http')) {
      return { status: 'failed', message: `Invalid or missing job application URL: ${targetUrl || 'none'}` };
    }
    jobInfo.url = destUrl;

    let navRes = await page.goto(destUrl, { waitUntil: 'domcontentloaded', timeout: 35000 }).catch(err => ({ status: () => 500, error: err }));
    if (navRes && navRes.error) {
      await this.bridge.humanDelay(1000, 1500);
      navRes = await page.goto(destUrl, { waitUntil: 'domcontentloaded', timeout: 35000 }).catch(err => ({ status: () => 500, error: err }));
      if (navRes && navRes.error) {
        this.log(options.onStatusUpdate, `⚠️ Failed to navigate to ${destUrl.slice(0, 70)}: ${navRes.error.message}`);
        return { status: 'failed', code: 'CODE_PORTAL_UNREACHABLE', message: `Navigation failed: ${navRes.error.message}` };
      }
    }
    if (navRes && typeof navRes.status === 'function') {
      const httpCode = navRes.status();
      if (httpCode === 404 || httpCode === 410) {
        this.log(options.onStatusUpdate, `⚠️ Career portal returned HTTP ${httpCode} (listing closed/dead link).`);
        const desc = jobInfo.description || '';
        const emailMatch = desc.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
        if (emailMatch) {
          jobInfo.contactEmail = emailMatch[0];
          this.recordOutcome(jobInfo, 'outreach_only', { code: 'CODE_PORTAL_404_EMAIL_FALLBACK', message: `Portal ${httpCode}, direct email available: ${emailMatch[0]}` }, options);
          return {
            status: 'outreach_only',
            code: 'CODE_PORTAL_404_EMAIL_FALLBACK',
            message: `Portal returned HTTP ${httpCode} (job pulled/expired), but direct contact email is available (${emailMatch[0]}). Laszlo Bock outreach note is ready.`
          };
        }
        this.recordOutcome(jobInfo, 'FAILED_PORTAL_UNREACHABLE', { code: 'CODE_PORTAL_UNREACHABLE', message: `Portal returned HTTP ${httpCode}` }, options);
        return { status: 'failed', code: 'CODE_PORTAL_UNREACHABLE', message: `Portal returned ${httpCode}.` };
      }
    }
    return await this.handleExternalApply(page, jobInfo, options);
  }

  /**
   * Two-Step Verification for External ATS (Greenhouse, Lever, Ashby, Workday, BambooHR, SmartRecruiters, Jobicy, RemoteOK, WWR)
   * Step 1: Detailed error audit & DOM confirmation receipt text / URL verification.
   * Step 2: Form element retirement audit (Submit button & input fields disappeared/replaced by confirmation).
   */
  async verifyExternalSubmission(page, update = () => {}, submitNetInfo = null) {
    update('🕵️ [Two-Step Verification] Auditing External ATS submission state...');
    await this.bridge.humanDelay(3000, 5000);

    // Wait briefly if submit button is still in an active "Submitting..." state
    for (let i = 0; i < 6; i++) {
      const stillSubmitting = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('button')).some(b => /submitting/i.test(b.innerText || '') && b.disabled);
      }).catch(() => false);
      if (!stillSubmitting) break;
      await new Promise(r => setTimeout(r, 1500));
    }

    if (submitNetInfo?.spamOrCaptcha) {
      return { confirmed: false, captchaBlocked: true, reason: `Submit API flagged spam/CAPTCHA: ${submitNetInfo.errorMessage}` };
    }

    // Step 1: Inline Validation Error Audit across ATS platforms
    const errorSelector = '.error, .is-invalid, span.field-error, div.alert-danger, [data-qa*="error"], [role="alert"], [aria-invalid="true"], .has-error, .error-message, span.error';
    const inlineErrors = await page.evaluate((sel) => {
      const errNodes = Array.from(document.querySelectorAll(sel));
      return errNodes
        .filter(el => {
          const style = window.getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden' && (el.innerText || '').trim().length > 0;
        })
        .map(el => el.innerText.trim());
    }, errorSelector).catch(() => []);

    if (inlineErrors.length > 0) {
      update(`❌ Verification Step 1 FAILED: Found inline validation errors on ATS: "${inlineErrors[0].slice(0, 120)}"`);
      return { confirmed: false, reason: `Inline validation error: ${inlineErrors[0]}` };
    }

    // Step 1: DOM Confirmation Receipt Text and URL Verification
    const postUrl = page.url().toLowerCase();
    const pageText = await page.evaluate(() => (document.body ? document.body.innerText.toLowerCase() : '')).catch(() => '');

    const textErrorPatterns = [
      'your form needs corrections',
      'missing entry for required field',
      'this field is required',
      'please enter a valid url',
      "we couldn't submit your application",
      'we couldn’t submit your application',
      'flagged as possible spam',
      'possible spam',
      'something went wrong',
      'submission failed',
      'unable to submit',
      'please verify you are human',
      'recaptcha verification failed'
    ];
    const matchedTextError = textErrorPatterns.find(pat => pageText.includes(pat));
    if (matchedTextError) {
      const isSpamOrCaptcha = /spam|human|recaptcha/i.test(matchedTextError);
      update(`❌ Verification Step 1 FAILED: Detected form error text on ATS: "${matchedTextError}"`);
      return {
        confirmed: false,
        captchaBlocked: isSpamOrCaptcha,
        reason: `Form error detected in page text: ${matchedTextError}`
      };
    }

    if (submitNetInfo?.errorMessage) {
      update(`❌ Verification Step 1 FAILED: Submit API error: "${submitNetInfo.errorMessage}"`);
      return { confirmed: false, reason: `Submit API error: ${submitNetInfo.errorMessage}` };
    }

    if (submitNetInfo?.apiConfirmedSuccess) {
      update('🎉 [Two-Step Verification] PASSED: Ashby API returned FormSubmitSuccess!');
      return { confirmed: true, type: 'api_form_submit_success' };
    }

    const receiptPatterns = [
      'thank you for applying',
      'thanks for applying',
      'thank you for your application',
      'thank you for submitting your application',
      'thanks for submitting your application',
      'thanks, got it',
      "you'll hear from us soon",
      'you’ll hear from us soon',
      'application submitted',
      'application has been submitted',
      'application received',
      'your application has been received',
      'we have received your application',
      "we've received your application",
      'we’ve received your application',
      'we have received your submission',
      'your application was submitted',
      'your application was successfully submitted',
      'application was successfully submitted',
      'your response has been recorded',
      'you have successfully applied',
      'application complete',
      'we got your application'
    ];

    const urlPatterns = [
      '/thank',
      '/confirm',
      '/submitted',
      '/success',
      '/application_received',
      '/applied',
      '/done'
    ];

    const hasUrlProof = urlPatterns.some(pat => postUrl.includes(pat));
    const hasTextProof = receiptPatterns.some(pat => pageText.includes(pat));

    // Step 2: Form Element State Audit (valid standard CSS + JS text matching; never use Playwright :has-text inside querySelectorAll)
    const formState = await page.evaluate(() => {
      const submitTextRe = /^(submit application|complete application|send application|submit)$/i;
      const candidates = Array.from(document.querySelectorAll(
        'button[data-automation-id="bottom-navigation-submit-button"], input[type="submit"], button'
      ));
      const submitButtons = candidates.filter(el => {
        if (el.matches('button[data-automation-id="bottom-navigation-submit-button"], input[type="submit"]')) return true;
        const txt = (el.innerText || el.textContent || '').trim();
        return submitTextRe.test(txt);
      });
      const visibleSubmit = submitButtons.some(b => {
        const style = window.getComputedStyle(b);
        return style.display !== 'none' && style.visibility !== 'hidden' && !b.disabled;
      });

      const visibleFileInput = Array.from(document.querySelectorAll('input[type="file"]')).some(f => {
        const style = window.getComputedStyle(f);
        return style.display !== 'none' && style.visibility !== 'hidden';
      });

      return {
        hasVisibleSubmit: visibleSubmit,
        hasVisibleFileInput: visibleFileInput
      };
    }).catch(() => ({ hasVisibleSubmit: true, hasVisibleFileInput: false, evalFailed: true }));

    if ((hasUrlProof || hasTextProof) && !formState.hasVisibleSubmit && !formState.evalFailed) {
      update('🎉 [Two-Step Verification] PASSED: External ATS confirmed via URL/receipt AND submit button retired!');
      return { confirmed: true, type: 'full_proof' };
    }

    if (hasUrlProof || hasTextProof) {
      update('✓ [Two-Step Verification] PASSED: Confirmation receipt text/URL detected in DOM.');
      return { confirmed: true, type: 'receipt_text' };
    }

    const normalizedText = pageText.replace(/\s+/g, ' ').trim();
    const tailSnippet = normalizedText.slice(-240);
    const netNote = submitNetInfo?.summary ? ` | Net: ${submitNetInfo.summary}` : '';
    update(`⚠️ [Two-Step Verification] FAILED (URL: ${postUrl.slice(0, 80)} | Tail: "${tailSnippet}"${netNote})`);
    return { confirmed: false, reason: `No confirmation receipt or confirmation URL detected.${netNote}` };
  }

}

module.exports = ExternalApplyEngine;
