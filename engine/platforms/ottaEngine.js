const vaultManager = require('../vaultManager');
const eligibilityEngine = require('../eligibilityEngine');
const path = require('path');
const fs = require('fs');

class OttaEngine {
  constructor(browserBridge, externalApplyEngine) {
    this.bridge = browserBridge;
    this.externalApply = externalApplyEngine;
  }

  /**
   * Verify if the user is authenticated on Otta (Welcome to the Jungle)
   */
  async isLoggedIn(page) {
    try {
      const currentUrl = page.url();
      if (!currentUrl.includes('otta.com')) {
        await page.goto('https://app.otta.com/jobs', { waitUntil: 'domcontentloaded', timeout: 25000 });
        await this.bridge.humanDelay(1500, 2500);
      }

      // Check for user profile, matches, or settings navigation cues
      const userProfile = await page.$(
        'a[href*="/profile"], a[href*="/matches"], a[href*="/applications"], a[href*="/saved"], button[aria-label*="profile"], [data-testid*="user-avatar"], [data-testid*="profile"]'
      );
      if (userProfile) return true;

      const loginBtn = await page.$(
        'a[href*="/login"], a:has-text("Log in"), a:has-text("Sign in"), button:has-text("Log in")'
      );
      if (loginBtn) return false;

      // Check session cookies
      const cookies = await page.context().cookies('https://app.otta.com');
      const hasSession = cookies.some(c => c.name.includes('session') || c.name.includes('auth') || c.name.includes('token') || c.name.includes('user'));
      return hasSession;
    } catch (e) {
      return false;
    }
  }

  /**
   * Search for curated tech & AI scaleup roles on Otta
   */
  
  /**
   * Autonomous login using stored credentials from vault
   */
  async loginWithCredentials(page, creds) {
    if (!creds || !creds.email || !creds.password) return false;
    try {
      await page.goto('https://app.otta.com/login', { waitUntil: 'domcontentloaded', timeout: 30000 });
      await this.bridge.humanDelay(1500, 2500);

      const emailInput = await page.$('input[type="email"], input[name="email"], input[id*="email"]');
      if (emailInput) {
        await emailInput.fill(creds.email);
        await this.bridge.humanDelay(500, 1000);
      }

      const passInput = await page.$('input[type="password"], input[name="password"], input[id*="password"]');
      if (passInput) {
        await passInput.fill(creds.password);
        await this.bridge.humanDelay(500, 1000);
      }

      const submitBtn = await page.$('button[type="submit"], button:has-text("Log in"), button:has-text("Sign in")');
      if (submitBtn) {
        await submitBtn.click();
        await page.waitForNavigation({ timeout: 15000 }).catch(() => {});
        await this.bridge.humanDelay(2000, 3000);
      }

      return await this.isLoggedIn(page);
    } catch (e) {
      console.warn('[OttaEngine] Auto-login error:', e.message);
      return false;
    }
  }

  async searchJobs(page, keyword, settings, logCallback = () => {}) {
    const cleanK = (keyword || '').trim();
    logCallback(`🚀 [Otta] Searching curated tech scaleup roles for "${cleanK}"...`);

    const searchUrl = `https://app.otta.com/jobs?query=${encodeURIComponent(cleanK)}`;

    try {
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
      await this.bridge.humanDelay(2000, 3500);

      // Scroll progressively to trigger lazy loading
      for (let s = 0; s < 3; s++) {
        await page.evaluate(() => window.scrollBy(0, 1000));
        await this.bridge.humanDelay(800, 1400);
      }

      // Extract listings natively (skipping nav/header/sidebar UI links)
      let listings = await page.evaluate(() => {
        const results = [];
        const seenUrls = new Set();
        const navTitleRx = /^(home|applied|messages|saved|matches|profile|settings|jobs|explore|companies|log\s*in|sign\s*in|sign\s*up|next|previous|easy|under\s*\d+\s*applicants?|be an early applicant|new|remote|hybrid|onsite|full[- ]time|part[- ]time|contract|page\s*\d+.*)$/i;
        const candidateLinks = Array.from(document.querySelectorAll('a[href*="/jobs/"], a[href*="/role/"]'));

        for (const link of candidateLinks) {
          if (link.closest('nav, header, aside, footer, [role="navigation"]')) continue;
          const href = link.getAttribute('href') || '';
          if (!href.includes('/jobs/') && !href.includes('/role/')) continue;
          if (/\/(applied|messages|saved|matches|profile|settings|tags)\b/i.test(href)) continue;

          const fullUrl = href.startsWith('http') ? href : `https://app.otta.com${href}`;
          if (seenUrls.has(fullUrl)) continue;

          // Prefer explicit heading/title child inside card link over badge pills ("Easy", "Under 10 applicants")
          const titleEl = link.querySelector('h1, h2, h3, h4, [data-testid*="job-title" i], [data-testid*="role-title" i]');
          let rawTitle = ((titleEl ? (titleEl.innerText || titleEl.textContent) : (link.innerText || link.textContent)) || '').trim();
          if (rawTitle.length < 3) continue;

          const lines = rawTitle.split(/[\n\r]+/).map(s => s.trim()).filter(Boolean);
          const bestLine = lines.find(l => !navTitleRx.test(l) && l.length >= 4) || lines[0] || '';
          const cleanTitle = bestLine
            .replace(/(?:Remote|Hybrid|Onsite).*$/i, '')
            .replace(/\b(?:NEW|APPLY|TOP MATCH|SALARY)\b/gi, '')
            .trim();

          if (cleanTitle.length < 4 || navTitleRx.test(cleanTitle)) continue;

          // Find company name in container (never pick the job title itself)
          let company = 'Tech Scaleup';
          let curr = link.parentElement;
          for (let i = 0; i < 7; i++) {
            if (!curr) break;
            const compEl = curr.querySelector('a[href*="/companies/"]:not([href*="/jobs/"]), [data-testid*="company-name" i], [data-testid*="company" i], span.font-bold');
            if (compEl && compEl !== link && !compEl.contains(link)) {
              const text = (compEl.innerText || '').trim().split(/[\n•]/)[0].trim();
              if (text && text.length > 1 && text.toLowerCase() !== cleanTitle.toLowerCase() && !/^page\s+\d+/i.test(text)) {
                company = text.split(/Series/i)[0].trim();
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

          if (results.length >= 25) break;
        }

        return results;
      });

      logCallback(`✓ Found ${listings.length} scaleup listings on Otta.`);

      return listings.map(item => ({
        jobId: `otta_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        platform: 'otta',
        title: item.title,
        company: item.company,
        location: item.location,
        url: item.url,
        description: `${item.title} at ${item.company} (Curated Otta Tech Scaleup)`
      }));

    } catch (err) {
      logCallback(`⚠️ Otta search error: ${err.message}`);
      return [];
    }
  }

  /**
   * Apply to an Otta job listing:
   * Resolves the direct Ashby/Greenhouse/Lever application URL and applies using ExternalApplyEngine
   */
  async applyJob(page, job, options = {}) {
    const update = options.onStatusUpdate || (() => {});
    update(`🚀 [Otta] Inspecting application path for "${job.title}" at "${job.company}"...`);

    try {
      // 1. If job URL is already a direct ATS URL (Ashby, Greenhouse, Lever, etc.)
      const isDirectAts = /greenhouse\.io|ashbyhq\.com|lever\.co|workable\.com|smartrecruiters\.com/i.test(job.url);
      if (isDirectAts) {
        update(`⚡ Direct ATS URL detected. Delegating directly to ExternalApplyEngine...`);
        return await this.externalApply.applyDirectUrl(page, job, options);
      }

      // 2. Navigate to Otta role detail page to extract outbound apply URL
      if (job.url && !page.url().includes(job.url)) {
        await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await this.bridge.humanDelay(2000, 3000);
      }

      // Check if already applied on Otta page
      const alreadyApplied = await page.evaluate(() => {
        const text = document.body.innerText || '';
        return /already applied|application sent|applied on/i.test(text);
      });
      if (alreadyApplied) {
        return { status: 'previously_applied', message: 'Already applied on Otta.' };
      }

      // Extract full description
      try {
        const fullDesc = await page.evaluate(() => {
          const el = document.querySelector('[data-testid="job-description"], article, main, .description');
          return el ? el.innerText.slice(0, 3000) : '';
        });
        if (fullDesc && fullDesc.length > 60) {
          job.description = fullDesc;
        }
      } catch (_) {}

      // Pre-flight Eligibility & Seniority/Domain check BEFORE hunting apply buttons
      const eligibility = eligibilityEngine.evaluateEligibility(job, options.settings || {});
      if (!eligibility.eligible) {
        update(`🛡️ [Otta] Skipped ineligible role "${job.title}" at "${job.company}" (${eligibility.reason})`);
        return { status: 'skipped', message: `Ineligible: ${eligibility.reason}` };
      }

      // Locate Apply Button inside main job container (exclude nav/header/footer/tag links)
      const applyBtn = await page.evaluateHandle(() => {
        const root = document.querySelector('main, article, [data-testid="job-description"]') || document.body;
        const candidates = Array.from(root.querySelectorAll('a, button'));
        return candidates.find(el => {
          if (el.closest('nav, header, footer, aside')) return false;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          const href = (el.getAttribute('href') || '').toLowerCase();
          if (href.includes('/tags/') || href.includes('/login')) return false;
          const dt = (el.getAttribute('data-testid') || '').toLowerCase();
          const txt = (el.innerText || '').trim().toLowerCase();
          const isKnownAts = /greenhouse\.io|ashbyhq\.com|lever\.co|workable\.com|bamboohr\.com|smartrecruiters\.com/.test(href);
          return isKnownAts || dt.includes('apply') || /\b(apply on company|apply externally|apply now|apply for this|quick apply|easy apply)\b/i.test(txt) || txt === 'apply';
        }) || null;
      }).then(h => h.asElement()).catch(() => null);

      if (!applyBtn) {
        return { status: 'skipped', message: 'No outbound ATS Apply link found on Otta role page.' };
      }

      const href = await applyBtn.getAttribute('href');
      if (href && (href.startsWith('http://') || href.startsWith('https://'))) {
        update(`🔗 Extracted direct company ATS link from Otta: ${href.slice(0, 80)}...`);
        job.url = href;
        return await this.externalApply.applyDirectUrl(page, job, options);
      }

      // If button opens a new tab OR opens an inline/same-tab application flow
      const prevUrl = page.url();
      const [newPage] = await Promise.all([
        page.context().waitForEvent('page', { timeout: 6000 }).catch(() => null),
        applyBtn.click({ force: true }).catch(() => {})
      ]);

      if (newPage) {
        await newPage.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {});
        const newUrl = newPage.url();
        update(`✓ Captured external ATS tab from Otta: ${newUrl.slice(0, 80)}...`);
        job.url = newUrl;
        const result = await this.externalApply.applyDirectUrl(newPage, job, options);
        await newPage.close().catch(() => {});
        return result;
      }

      await this.bridge.humanDelay(1500, 2500);
      if (page.url() !== prevUrl || await this.externalApply.areFormFieldsDirectlyOpen(page)) {
        update(`✓ Otta Apply opened application flow (${page.url().slice(0, 65)}...). Delegating to ExternalApplyEngine...`);
        return await this.externalApply.handleExternalApply(page, job, options);
      }

      return { status: 'skipped', message: 'Could not resolve outbound application destination from Otta.' };

    } catch (err) {
      update(`❌ Otta application error: ${err.message}`);
      return { status: 'failed', message: err.message };
    }
  }
}

module.exports = OttaEngine;
