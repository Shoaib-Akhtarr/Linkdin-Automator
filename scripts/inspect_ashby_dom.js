const { chromium } = require('playwright');

(async () => {
  let page = null;
  try {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    page = await browser.newPage();
    await page.goto('https://jobs.ashbyhq.com/supabase/b75ba81e-54cc-4393-a575-bc41776b0113/application', { waitUntil: 'domcontentloaded', timeout: 35000 });
    await page.waitForTimeout(4000);

    const questions = await page.evaluate(() => {
      const qList = [];
      const labels = document.querySelectorAll('label, div[class*="heading"], div[class*="title"], h3, legend, span');
      labels.forEach(l => {
        const text = l.innerText.trim();
        if (text.length > 2 && text.length < 150) {
          // Check if parent or sibling has an input
          const container = l.closest('div, fieldset, li, section');
          if (container) {
            const input = container.querySelector('input, textarea, select');
            if (input && !qList.some(q => q.inputName === (input.name || input.id))) {
              qList.push({
                question: text.replace(/\s+/g, ' '),
                tag: input.tagName,
                type: input.type,
                inputName: input.name || input.id
              });
            }
          }
        }
      });
      return qList;
    });

    console.log(`Ashby Form Questions (${questions.length}):`);
    questions.forEach(q => console.log(`• "${q.question}" -> [${q.tag}:${q.type}] (${q.inputName})`));

  } catch (err) {
    console.error('Error:', err.message);
  } finally {
    if (page) await page.close().catch(() => {});
    process.exit(0);
  }
})();
