const { chromium } = require('playwright');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const chromeProfileManager = require('./chromeProfileManager');
const vaultManager = require('./vaultManager');

function getProfileSettings() {
  try {
    const settingsPath = path.join(__dirname, '..', 'config', 'settings.json');
    if (fs.existsSync(settingsPath)) {
      return JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    }
  } catch (_) {}
  return {};
}

class BrowserBridge {
  constructor() {
    this.browser = null;
    this.context = null;
    this.page = null;
    this.cdpSession = null;
    this.cdpHost = 'http://127.0.0.1:9222';
    this.chromeProcess = null;
  }

  async isCdpReachable(host = this.cdpHost) {
    return new Promise(resolve => {
      const url = `${host}/json/version`;
      const req = http.get(url, res => {
        if (res.statusCode === 200) {
          resolve(true);
        } else {
          resolve(false);
        }
      });
      req.on('error', () => resolve(false));
      req.setTimeout(1500, () => {
        req.destroy();
        resolve(false);
      });
    });
  }

  async launchChromeIfNeeded() {
    const reachable = await this.isCdpReachable();
    const settings = getProfileSettings();
    const isHeadless = settings.execution?.headless === true;

    if (reachable) {
      // Self-healing: If user wants visible mode, make sure a headless zombie isn't squatting on port 9222
      if (!isHeadless) {
        try {
          const { execSync } = require('child_process');
          const psCheck = execSync('powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"name=\'chrome.exe\'\\" | Where-Object { $_.CommandLine -like \'*9222*\' } | Select-Object -ExpandProperty CommandLine"', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
          if (psCheck && psCheck.includes('--headless')) {
            console.log('⚠️ Detected stuck headless Chrome on port 9222 while visible mode is requested. Auto-clearing headless instance...');
            execSync('powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"name=\'chrome.exe\'\\" | Where-Object { $_.CommandLine -like \'*9222*\' -and $_.CommandLine -like \'*--headless*\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"', { stdio: 'ignore' });
            await new Promise(r => setTimeout(r, 1500));
          } else {
            console.log('✓ Chrome CDP already active on port 9222.');
            return;
          }
        } catch (_) {
          console.log('✓ Chrome CDP already active on port 9222.');
          return;
        }
      } else {
        console.log('✓ Chrome CDP already active on port 9222.');
        return;
      }
    }

    const chromeExe = chromeProfileManager.getChromeExecutable();
    let userDataDir = chromeProfileManager.chromeUserDataDir;
    if (process.platform === 'win32' && userDataDir && userDataDir.endsWith('User Data')) {
      const path = require('path');
      userDataDir = path.join(path.dirname(userDataDir), 'AutoApply Data');
    }

    // Close any normal Chrome instance using User Data so --remote-debugging-port=9222 can bind
    if (process.platform === 'win32') {
      try {
        const { execSync } = require('child_process');
        execSync('taskkill /F /IM chrome.exe /T', { stdio: 'ignore' });
        await new Promise(r => setTimeout(r, 1000));
      } catch (_) {}
    }

    console.log(`Starting Google Chrome (${isHeadless ? 'Headless' : 'Visible'}) with Chrome profile picker on port 9222...`);

    const chromeArgs = [
      '--remote-debugging-port=9222',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1440,900',
      '--mute-audio',
      '--disable-blink-features=AutomationControlled',
      '--disable-quic',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=OptimizationHints,Translate,WebUIOmniboxPopup',
      'https://www.linkedin.com/feed/'
    ];

    if (isHeadless) {
      chromeArgs.unshift('--headless=new');
      this.chromeProcess = spawn(chromeExe, chromeArgs, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      this.chromeProcess.unref();
    } else if (process.platform === 'win32') {
      const { exec } = require('child_process');
      const cmdArgs = chromeArgs.map(a => a.includes(' ') ? `"${a}"` : a).join(' ');
      const startCmd = `start "" "${chromeExe}" ${cmdArgs}`;
      exec(startCmd, { shell: 'cmd.exe' });
    } else {
      this.chromeProcess = spawn(chromeExe, chromeArgs, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
      this.chromeProcess.unref();
    }

    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 500));
      if (await this.isCdpReachable()) {
        console.log('✓ Chrome successfully launched and CDP port 9222 is open.');
        return;
      }
    }

    throw new Error('Timed out waiting for Chrome to start with remote debugging port 9222. If Chrome is already open in normal mode, please close it or click "Launch for Automation".');
  }

  async connect() {
    if (process.env.CI || process.env.HEADLESS_MODE === 'true' || process.env.RUN_IN_CLOUD === 'true') {
      console.log('🌐 Launching Headless Chromium for Cloud/CI Autopilot...');
      const launchOptions = {
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-blink-features=AutomationControlled'
        ]
      };
      if (fs.existsSync(CHROME_PATH)) {
        launchOptions.executablePath = CHROME_PATH;
      }

      if (process.env.PROXY_SERVER) {
        console.log(`🌐 Routing browser traffic through proxy: ${process.env.PROXY_SERVER}`);
        launchOptions.proxy = { server: process.env.PROXY_SERVER };
        if (process.env.PROXY_USERNAME && process.env.PROXY_PASSWORD) {
          launchOptions.proxy.username = process.env.PROXY_USERNAME;
          launchOptions.proxy.password = process.env.PROXY_PASSWORD;
        }
      } else if (process.env.PHONE_PROXY_IP) {
        const phoneIp = process.env.PHONE_PROXY_IP.trim();
        const phoneProxy = `http://${phoneIp}:8080`;
        console.log(`📱 Checking Phone Residential Proxy (${phoneProxy})...`);

        const isReachable = await new Promise(resolve => {
          const s = new net.Socket();
          s.setTimeout(3500);
          s.on('connect', () => { s.destroy(); resolve(true); });
          s.on('error', () => { s.destroy(); resolve(false); });
          s.on('timeout', () => { s.destroy(); resolve(false); });
          s.connect(8080, phoneIp);
        });

        if (isReachable) {
          console.log(`✅ Phone Residential Proxy is REACHABLE! Routing cloud traffic through phone in Pakistan.`);
          launchOptions.proxy = { server: phoneProxy };
        } else {
          console.warn(`⚠️ Phone Proxy (${phoneProxy}) not responding. Proceeding with cloud direct connection.`);
        }
      }

      this.browser = await chromium.launch(launchOptions);

      this.context = await this.browser.newContext({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        viewport: { width: 1366, height: 768 }
      });

      if (process.env.LINKEDIN_COOKIES) {
        try {
          let raw = process.env.LINKEDIN_COOKIES.trim();
          if (!raw.startsWith('[') && !raw.startsWith('{')) {
            raw = Buffer.from(raw, 'base64').toString('utf-8');
          }
          const cookies = JSON.parse(raw);
          const cookieList = Array.isArray(cookies) ? cookies : [cookies];
          console.log(`🔑 Injecting full authenticated LinkedIn session bundle (${cookieList.length} cookies)...`);
          await this.context.addCookies(cookieList.map(c => ({
            name: c.name,
            value: c.value,
            domain: c.domain.startsWith('.') ? c.domain : '.' + c.domain,
            path: c.path || '/',
            httpOnly: !!c.httpOnly,
            secure: c.secure !== false,
            sameSite: c.sameSite || 'None'
          })));
        } catch (e) {
          console.error('Failed to parse LINKEDIN_COOKIES:', e.message);
        }
      } else if (process.env.LI_AT_COOKIE) {
        console.log('🔑 Injecting authenticated LinkedIn session cookie (li_at)...');
        await this.context.addCookies([
          {
            name: 'li_at',
            value: process.env.LI_AT_COOKIE.trim(),
            domain: '.linkedin.com',
            path: '/',
            httpOnly: true,
            secure: true,
            sameSite: 'None'
          }
        ]);
      }

      await this.restoreSavedCookies(this.context);

      this.page = await this.context.newPage();
      try {
        this.cdpSession = await this.context.newCDPSession(this.page);
      } catch (e) {
        this.cdpSession = null;
      }
      return this.page;
    }

    await this.launchChromeIfNeeded();

    console.log('Connecting Playwright over CDP to Chrome...');
    this.browser = await chromium.connectOverCDP(this.cdpHost);

    const contexts = this.browser.contexts();
    this.context = contexts.length > 0 ? contexts[0] : await this.browser.newContext();

    if (process.env.LI_AT_COOKIE) {
      try {
        await this.context.addCookies([
          {
            name: 'li_at',
            value: process.env.LI_AT_COOKIE.trim(),
            domain: '.linkedin.com',
            path: '/',
            httpOnly: true,
            secure: true,
            sameSite: 'None'
          }
        ]);
        console.log('🔑 Injected authenticated li_at session cookie into Chrome CDP context.');
      } catch (_) {}
    }

    await this.restoreSavedCookies(this.context);

    const pages = this.context.pages();
    const existingLinkedInPage = pages.find(p => p.url().includes('linkedin.com'));
    if (existingLinkedInPage) {
      this.page = existingLinkedInPage;
    } else if (pages.length > 0) {
      this.page = pages[0];
    } else {
      await this.restoreSavedCookies(this.context);

      this.page = await this.context.newPage();
    }

    try {
      this.cdpSession = await this.context.newCDPSession(this.page);
    } catch (e) {
      this.cdpSession = null;
    }

    return this.page;
  }

  async getPage() {
    if (!this.page || this.page.isClosed()) {
      await this.connect();
    }
    return this.page;
  }

  async humanDelay(min = 600, max = 1400) {
    const delay = Math.floor(Math.random() * (max - min + 1)) + min;
    await new Promise(r => setTimeout(r, delay));
  }

  async takeScreenshot() {
    if (!this.page || this.page.isClosed()) return null;
    try {
      if (!this.cdpSession) {
        this.cdpSession = await this.context.newCDPSession(this.page);
      }
      // Instant native CDP GPU screenshot with strict 1200ms timeout race (prevents hang on minimized windows)
      const cdpPromise = this.cdpSession.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 65
      }).then(res => res?.data);

      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('CDP screenshot timeout')), 1200)
      );

      const data = await Promise.race([cdpPromise, timeoutPromise]);
      return data;
    } catch (e) {
      // Rapid fallback with 800ms timeout, or return null cleanly without halting execution loop
      try {
        const buf = await this.page.screenshot({ timeout: 800, animations: 'disabled' });
        return buf.toString('base64');
      } catch (err) {
        return null;
      }
    }
  }

  async isLinkedInLoggedIn() {
    try {
      if (!this.page || this.page.isClosed()) {
        await this.getPage();
      }
      if (this.context) {
        const pages = this.context.pages().filter(p => !p.isClosed());
        const liPage = pages.find(p => p.url().includes('linkedin.com'));
        if (liPage) {
          this.page = liPage;
        }
      }
    } catch (_) {}
    if (!this.page || this.page.isClosed()) return false;

    // 1. PRIMARY CHECK: Real authentic LinkedIn session cookie (li_at)
    try {
      if (this.context) {
        const cookies = await this.context.cookies(['https://www.linkedin.com', 'https://linkedin.com']);
        const liAt = cookies.find(c => c.name === 'li_at' && c.value && c.value.length > 10);
        if (liAt) {
          // Permanently save li_at into .env and settings.json so it never loses it!
          try {
            const envPath = path.join(__dirname, '..', '.env');
            if (fs.existsSync(envPath)) {
              let envText = fs.readFileSync(envPath, 'utf8');
              if (envText.includes('LI_AT_COOKIE=')) {
                envText = envText.replace(/LI_AT_COOKIE=.*/g, `LI_AT_COOKIE=${liAt.value}`);
              } else {
                envText += `\nLI_AT_COOKIE=${liAt.value}\n`;
              }
              fs.writeFileSync(envPath, envText);
              process.env.LI_AT_COOKIE = liAt.value;
            }

            const settingsPath = path.join(__dirname, '..', 'config', 'settings.json');
            if (fs.existsSync(settingsPath)) {
              const s = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
              if (!s.auth) s.auth = {};
              s.auth.linkedin = true;
              fs.writeFileSync(settingsPath, JSON.stringify(s, null, 2));
            }
          } catch (_) {}

          return true;
        }
      }
    } catch (e) {}

    // 2. DOM Check: Feed elements, user avatar, search bar
    try {
      const memberNav = await this.page.$('.global-nav__me, img.global-nav__me-photo, #global-nav-typeahead, .feed-identity-module, a[href*="/in/"]');
      if (memberNav) return true;
    } catch (e) {}

    // 3. URL Check: Feed or Jobs page
    const url = this.page.url() || '';
    if (url.includes('linkedin.com/feed') || url.includes('linkedin.com/jobs')) {
      return true;
    }

    if (url.includes('linkedin.com/login') || url.includes('linkedin.com/checkpoint')) {
      return false;
    }

    return false;
  }

  normalizeCookiesForPlaywright(cookies = []) {
    return (Array.isArray(cookies) ? cookies : [])
      .filter(c => c && c.name && c.value !== undefined && c.domain)
      .map(c => {
        const normalized = {
          name: String(c.name),
          value: String(c.value),
          domain: String(c.domain),
          path: c.path || '/',
          httpOnly: Boolean(c.httpOnly),
          secure: Boolean(c.secure),
          sameSite: ['Strict', 'Lax', 'None'].includes(c.sameSite) ? c.sameSite : 'Lax'
        };
        if (typeof c.expires === 'number' && Number.isFinite(c.expires) && c.expires > 0) {
          normalized.expires = c.expires;
        }
        if (normalized.sameSite === 'None') {
          normalized.secure = true;
        }
        return normalized;
      });
  }

  async injectCookies(cookies = [], targetContext = null) {
    const ctx = targetContext || this.context;
    if (!ctx) return 0;
    const clean = this.normalizeCookiesForPlaywright(cookies);
    if (clean.length === 0) return 0;
    try {
      await ctx.addCookies(clean);
      return clean.length;
    } catch (_) {
      let added = 0;
      for (const c of clean) {
        try {
          await ctx.addCookies([c]);
          added++;
        } catch (_) {}
      }
      return added;
    }
  }

  async restoreSavedCookies(targetContext = null) {
    try {
      const saved = vaultManager.getAllSiteCookies();
      if (saved.length > 0) {
        const count = await this.injectCookies(saved, targetContext);
        if (count > 0) {
          console.log(`🍪 Restored ${count} saved session cookie(s) from encrypted vault.`);
        }
      }
    } catch (_) {}
  }

  async disconnect() {
    if (this.cdpSession) {
      try { await this.cdpSession.detach(); } catch (e) {}
      this.cdpSession = null;
    }
    if (this.browser) {
      try { await this.browser.close(); } catch (e) {}
      this.browser = null;
      this.context = null;
      this.page = null;
    }
  }
}

module.exports = new BrowserBridge();
