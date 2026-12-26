const { chromium } = require('playwright');

(async () => {
  let page = null;
  try {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    page = await browser.newPage();
    await page.goto('https://jobs.ashbyhq.com/supabase/b75ba81e-54cc-4393-a575-bc41776b0113/application', { waitUntil: 'domcontentloaded', timeout: 35000 });
    await page.waitForTimeout(4000);

    const standardName = await page.$('input[name="name" i], input[id="name" i], input[placeholder*="full name" i]');
    console.log('Standard name found:', !!standardName);

    const ashbyName = await page.$('input[id="_systemfield_name"], input[name="_systemfield_name"]');
    console.log('Ashby _systemfield_name found:', !!ashbyName);

    const ashbyEmail = await page.$('input[id="_systemfield_email"], input[name="_systemfield_email"]');
    console.log('Ashby _systemfield_email found:', !!ashbyEmail);

    const ashbyResume = await page.$('input[id="_systemfield_resume"], input[type="file"]');
    console.log('Ashby _systemfield_resume found:', !!ashbyResume);

  } catch (e) {
    console.error('Error:', e.message);
  } finally {
    if (page) await page.close().catch(() => {});
    process.exit(0);
  }
})();
