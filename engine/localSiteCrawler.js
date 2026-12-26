/**
 * Local Site Deep-Crawler & Autonomous ATS Portal Resolver
 * 
 * Unlocks 100% of local startup sites, Notion specs, and company homepages:
 * 1. Deep In-Page Link Harvesting: Hunts for embedded Ashby, Greenhouse, Lever, Workday,
 *    BambooHR, Typeform, Tally, and Google Form links inside local specs.
 * 2. Application CTA Resolver: Clicks "Apply for this job", "Apply Now", "Application Form"
 *    to mount or navigate to the real form.
 * 3. Careers Hub Auto-Navigation: If landing on a root domain, navigates to /careers or /jobs,
 *    searches for the matching role, and accesses the form.
 * 4. Custom Local Form Detector: Identifies non-standard self-hosted forms and maps them.
 * 5. Founder Email Harvester: If email-only, captures contact and readies Laszlo Bock outreach.
 */

'use strict';

class LocalSiteCrawler {
  constructor() {
    this.knownAtsDomains = [
      'jobs.ashbyhq.com',
      'boards.greenhouse.io',
      'jobs.lever.co',
      'myworkdayjobs.com',
      'smartrecruiters.com',
      'bamboohr.com',
      'typeform.com',
      'tally.so',
      'forms.gle',
      'docs.google.com/forms',
      'ycombinator.com/companies',
      'workatastartup.com'
    ];
  }

  log(onUpdate, msg, level = 'info') {
    const text = `[LocalSiteCrawler] ${msg}`;
    if (typeof onUpdate === 'function') onUpdate(text);
    console.log(`[LocalSiteCrawler] [${level.toUpperCase()}] ${msg}`);
  }

  /**
   * Main Resolver: Crawls the active page to discover and navigate to the real application form
   * 
   * @param {Page} page - Playwright page currently at local site or Notion spec
   * @param {Object} jobInfo - Current job metadata
   * @param {Function} update - Status update logger
   * @returns {Promise<{ resolved: boolean, navigated: boolean, portalUrl?: string, type: string, email?: string }>}
   */
  async resolvePortalOrForm(page, jobInfo = {}, update = () => {}) {
    if (!page || page.isClosed()) {
      return { resolved: false, navigated: false, type: 'page_unreachable' };
    }

    const currentUrl = page.url() || '';
    this.log(update, `🕷️ [Deep Crawler] Actively scanning local site (${currentUrl.slice(0, 60)}...) for application forms...`);

    try {
      // ─────────────────────────────────────────────────────────────────────────────
      // STAGE 0: HACKER NEWS DISCUSSION THREAD PARSER
      // If landing on a news.ycombinator.com item page, DO NOT interact with HN login!
      // Extract real job application links from the comment body and navigate!
      // ─────────────────────────────────────────────────────────────────────────────
      if (currentUrl.includes('news.ycombinator.com')) {
        this.log(update, `🔍 [Deep Crawler] Detected Hacker News discussion page. Extracting actual role application links...`);
        const commentLinks = await page.evaluate(() => {
          const links = [];
          const commentEl = document.querySelector('.commtext') || document.body;
          commentEl.querySelectorAll('a[href]').forEach(a => {
            const href = a.href || '';
            if (href.startsWith('http') && !href.includes('news.ycombinator.com') && !href.includes('ycombinator.com/item')) {
              links.push({
                href,
                text: (a.innerText || '').trim(),
                isAts: /greenhouse|ashby|lever|workday|bamboohr|smartrecruiters|forms\.gle|typeform|tally|companies\/.*\/jobs/i.test(href)
              });
            }
          });
          links.sort((a, b) => (b.isAts ? 1 : 0) - (a.isAts ? 1 : 0));
          return links;
        }).catch(() => []);

        if (commentLinks.length > 0) {
          const destUrl = commentLinks[0].href;
          this.log(update, `🎯 [Deep Crawler] Discovered target application URL from HN posting: ${destUrl}`);
          jobInfo.url = destUrl;
          jobInfo.applyUrl = destUrl;
          await page.goto(destUrl, { waitUntil: 'domcontentloaded', timeout: 35000 }).catch(() => {});
          await new Promise(r => setTimeout(r, 2500));
          return {
            resolved: true,
            navigated: true,
            portalUrl: destUrl,
            type: 'hn_comment_link_followed'
          };
        }
      }

      // ─────────────────────────────────────────────────────────────────────────────
      // STAGE 1: IN-PAGE ATS LINK HARVESTING
      // Scan all <a> tags and iframes for external ATS URLs (Ashby, Greenhouse, Lever, etc.)
      // ─────────────────────────────────────────────────────────────────────────────
      const extractedLinks = await page.evaluate((knownDomains) => {
        const links = [];
        // Scan standard anchors
        document.querySelectorAll('a[href]').forEach(a => {
          const href = a.href || '';
          const text = (a.innerText || a.getAttribute('aria-label') || '').trim();
          if (href.startsWith('http')) {
            links.push({ href, text });
          }
        });
        // Scan iframes
        document.querySelectorAll('iframe[src]').forEach(f => {
          const src = f.src || '';
          if (src.startsWith('http')) {
            links.push({ href: src, text: 'embedded iframe' });
          }
        });
        return links;
      }, this.knownAtsDomains).catch(() => []);

      // Check for direct ATS links matching our known providers
      let bestAtsUrl = null;
      for (const link of extractedLinks) {
        for (const dom of this.knownAtsDomains) {
          if (link.href.includes(dom)) {
            bestAtsUrl = link.href;
            this.log(update, `🎯 [Deep Crawler] Discovered direct ATS portal link in page: ${bestAtsUrl}`);
            break;
          }
        }
        if (bestAtsUrl) break;
      }

      // If an external ATS portal was found, navigate directly to it!
      if (bestAtsUrl) {
        this.log(update, `🚀 [Deep Crawler] Auto-following portal link to ATS: ${bestAtsUrl}`);
        jobInfo.url = bestAtsUrl;
        jobInfo.applyUrl = bestAtsUrl;
        await page.goto(bestAtsUrl, { waitUntil: 'domcontentloaded', timeout: 35000 }).catch(() => {});
        await new Promise(r => setTimeout(r, 2000));
        return {
          resolved: true,
          navigated: true,
          portalUrl: bestAtsUrl,
          type: 'direct_ats_link_followed'
        };
      }

      // ─────────────────────────────────────────────────────────────────────────────
      // STAGE 2: IN-PAGE "APPLY NOW" / "APPLY FOR THIS JOB" CTA RESOLUTION
      // Check for buttons or application links that mount the form or redirect to an application route
      // ─────────────────────────────────────────────────────────────────────────────
      const applyCtaSelectors = [
        'a:has-text("Apply for this job")',
        'button:has-text("Apply for this job")',
        'a:has-text("Apply Now")',
        'button:has-text("Apply Now")',
        'a:has-text("Apply here")',
        'button:has-text("Apply here")',
        'a:has-text("Submit Application")',
        'button:has-text("Submit Application")',
        'a:has-text("Application Form")',
        'button:has-text("Application Form")',
        '[data-qa="apply-button"]',
        '[data-testid="apply-button"]'
      ];

      for (const sel of applyCtaSelectors) {
        const cta = await page.$(sel).catch(() => null);
        if (cta && await cta.isVisible().catch(() => false)) {
          this.log(update, `✓ [Deep Crawler] Found application CTA (${sel}). Clicking to access form...`);
          const prevUrl = page.url();
          await cta.scrollIntoViewIfNeeded().catch(() => {});
          await cta.click({ timeout: 6000, force: true }).catch(() => {});
          await new Promise(r => setTimeout(r, 3000));

          const newUrl = page.url();
          if (newUrl !== prevUrl) {
            this.log(update, `✓ [Deep Crawler] CTA redirected to application portal: ${newUrl}`);
            jobInfo.url = newUrl;
            jobInfo.applyUrl = newUrl;
            return {
              resolved: true,
              navigated: true,
              portalUrl: newUrl,
              type: 'apply_cta_redirected'
            };
          }

          // If URL did not change, check if form elements mounted into the DOM
          const hasInputs = (await page.$('input[name="name" i], input[type="email"], input[type="file"]').catch(() => null)) !== null;
          if (hasInputs) {
            this.log(update, `✓ [Deep Crawler] Application form fields mounted on page after CTA click!`);
            return {
              resolved: true,
              navigated: false,
              type: 'apply_cta_form_mounted'
            };
          }
        }
      }

      // ─────────────────────────────────────────────────────────────────────────────
      // STAGE 2.5: OPPORTUNITY & CAREER DIRECT APPLY LINK RESOLVER
      // If on an opportunities/jobs list (e.g. work.cocient.com/opportunities, company.com/jobs),
      // find the card matching the candidate's target title (e.g. "Software Engineer")
      // and navigate directly to its /apply route or click its Apply link!
      // ─────────────────────────────────────────────────────────────────────────────
      const allApplyLinks = await page.evaluate((targetRole) => {
        const anchors = Array.from(document.querySelectorAll('a[href]'));
        const matches = [];
        const normRole = (targetRole || 'software engineer').toLowerCase();
        const roleTokens = normRole.split(/[\s,/-]+/).filter(t => t.length > 2);

        for (const a of anchors) {
          const href = a.href || '';
          const text = (a.innerText || a.getAttribute('aria-label') || '').toLowerCase().trim();
          
          // Check if link goes directly to an apply route
          const isApplyUrl = href.includes('/apply') || href.includes('apply=') || text === 'apply';
          
          // Check if parent card or text contains matching job keywords
          const parentCard = a.closest('div, li, tr, section, article');
          const cardText = parentCard ? parentCard.innerText.toLowerCase() : '';
          
          let score = 0;
          for (const token of roleTokens) {
            if (href.toLowerCase().includes(token)) score += 3;
            if (cardText.includes(token)) score += 2;
            if (text.includes(token)) score += 3;
          }

          if (isApplyUrl && score > 0) {
            matches.push({ href, text, score: score + 5 });
          } else if (isApplyUrl) {
            matches.push({ href, text, score: 1 });
          } else if (score >= 4) {
            matches.push({ href, text, score });
          }
        }
        matches.sort((a, b) => b.score - a.score);
        return matches;
      }, jobInfo.title || 'Software Engineer').catch(() => []);

      if (allApplyLinks.length > 0 && allApplyLinks[0].href && allApplyLinks[0].href !== currentUrl) {
        const bestApplyUrl = allApplyLinks[0].href;
        this.log(update, `🎯 [Deep Crawler] Discovered matching role application route: ${bestApplyUrl}`);
        jobInfo.url = bestApplyUrl;
        jobInfo.applyUrl = bestApplyUrl;
        await page.goto(bestApplyUrl, { waitUntil: 'domcontentloaded', timeout: 35000 }).catch(() => {});
        await new Promise(r => setTimeout(r, 2500));
        return {
          resolved: true,
          navigated: true,
          portalUrl: page.url(),
          type: 'role_apply_route_navigated'
        };
      }

      // ─────────────────────────────────────────────────────────────────────────────
      // STAGE 3: COMPANY HOMEPAGE -> CAREERS HUB NAVIGATION
      // If landing on a root domain (e.g. company.com), find and click the /careers link
      // ─────────────────────────────────────────────────────────────────────────────
      const isRootDomain = /^https?:\/\/[^\/]+\/?$/i.test(currentUrl);
      if (isRootDomain || currentUrl.endsWith('/about') || currentUrl.endsWith('/home')) {
        this.log(update, `🌐 [Deep Crawler] Detected root/company page. Searching for Careers hub...`);
        const careersLink = await page.$(
          'a[href*="/careers" i], a[href*="/jobs" i], a:has-text("Careers"), a:has-text("Jobs"), a:has-text("Join Us"), a:has-text("We\'re hiring")'
        ).catch(() => null);

        if (careersLink && await careersLink.isVisible().catch(() => false)) {
          const href = await careersLink.getAttribute('href').catch(() => '');
          this.log(update, `✓ [Deep Crawler] Located Careers page link (${href}). Navigating...`);
          await careersLink.click({ timeout: 6000, force: true }).catch(() => {});
          await page.waitForLoadState('domcontentloaded', { timeout: 25000 }).catch(() => {});
          await new Promise(r => setTimeout(r, 3000));

          // On careers page, look for the matching job title or first engineering role
          const targetRole = (jobInfo.title || 'Engineer').split(' ')[0];
          const roleLink = await page.$(`a:has-text("${targetRole}"), a:has-text("Engineer"), a:has-text("Developer")`).catch(() => null);
          if (roleLink && await roleLink.isVisible().catch(() => false)) {
            this.log(update, `🎯 [Deep Crawler] Found matching opening link on careers page! Clicking into role...`);
            await roleLink.click({ timeout: 6000, force: true }).catch(() => {});
            await page.waitForLoadState('domcontentloaded', { timeout: 25000 }).catch(() => {});
            await new Promise(r => setTimeout(r, 3000));
            jobInfo.url = page.url();
            jobInfo.applyUrl = page.url();
            return {
              resolved: true,
              navigated: true,
              portalUrl: page.url(),
              type: 'careers_hub_navigated'
            };
          }
        }
      }

      // ─────────────────────────────────────────────────────────────────────────────
      // STAGE 4: CHECK FOR CUSTOM LOCAL FORM
      // Check if standard application inputs exist directly on this local site
      // ─────────────────────────────────────────────────────────────────────────────
      const hasFileInput = (await page.$('input[type="file"]').catch(() => null)) !== null;
      const hasEmailInput = (await page.$('input[type="email"], input[name*="email" i]').catch(() => null)) !== null;
      const hasNameInput = (await page.$('input[name*="name" i], input[placeholder*="name" i]').catch(() => null)) !== null;

      if ((hasFileInput && (hasNameInput || hasEmailInput)) || (hasNameInput && hasEmailInput)) {
        this.log(update, `✓ [Deep Crawler] Direct custom application form detected on local site! Ready to fill.`);
        return {
          resolved: true,
          navigated: false,
          type: 'custom_local_form_ready'
        };
      }

      // ─────────────────────────────────────────────────────────────────────────────
      // STAGE 5: HARVEST DIRECT FOUNDER / CAREERS EMAIL (FALLBACK)
      // If there is no form anywhere, scrape any mailto: or careers@ emails
      // ─────────────────────────────────────────────────────────────────────────────
      const foundEmail = await page.evaluate(() => {
        // 1. Mailto links
        const mailto = document.querySelector('a[href^="mailto:"]');
        if (mailto) {
          const m = mailto.href.replace(/^mailto:/i, '').split('?')[0].trim();
          if (m.includes('@')) return m;
        }
        // 2. Regex in text
        const text = document.body ? document.body.innerText : '';
        const match = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
        return match ? match[0] : null;
      }).catch(() => null);

      if (foundEmail) {
        this.log(update, `✉️ [Deep Crawler] Local site is email-only. Extracted contact email: ${foundEmail}`);
        return {
          resolved: false,
          navigated: false,
          isOutreachOnly: true,
          email: foundEmail,
          type: 'email_only_role'
        };
      }

      this.log(update, `ℹ️ [Deep Crawler] Crawl complete. No direct application form or ATS link detected on local site.`);
      return {
        resolved: false,
        navigated: false,
        type: 'no_form_found'
      };

    } catch (err) {
      this.log(update, `Crawler scan note: ${err.message}`, 'warn');
      return {
        resolved: false,
        navigated: false,
        type: 'crawl_exception',
        error: err.message
      };
    }
  }
}

module.exports = new LocalSiteCrawler();
