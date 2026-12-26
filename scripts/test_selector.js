const { chromium } = require('playwright');

(async () => {
  try {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages()[0];
    
    const el = await page.$('iframe[title*="hCaptcha security challenge"]');
    console.log('el found:', !!el);
    const visible = await el.isVisible();
    console.log('el isVisible():', visible);

    // Let's test the entire isInteractiveCaptchaVisible function
    const externalApplyEngine = require('../engine/externalApplyEngine');
    const isCaptcha = await externalApplyEngine.isInteractiveCaptchaVisible(page);
    console.log('externalApplyEngine.isInteractiveCaptchaVisible(page):', isCaptcha);
  } catch (err) {
    console.error('Fatal test error:', err);
  }
  process.exit(0);
})();
