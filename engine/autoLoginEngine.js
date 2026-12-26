const { chromium } = require('playwright');
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { exec, execSync, execFile } = require('child_process');
const vaultManager = require('./vaultManager');
const browserBridge = require('./browserBridge');
const chromeProfileManager = require('./chromeProfileManager');

class AutoLoginEngine extends EventEmitter {
  constructor() {
    super();
    this.activeChallenges = new Map(); // platform -> { page, context, resolve, timeout }
    this.activeInteractiveLogin = null;
    this.lastInteractiveLogin = null;
    this._interactiveLock = Promise.resolve();
  }

  /**
   * Executes autonomous silent background login for a given platform (e.g. 'linkedin')
   */
  async login(platform, credentials = {}) {
    const plat = (platform || 'linkedin').toLowerCase().trim();
    let email = credentials.email;
    let password = credentials.password;

    // Load from vault if not supplied
    if (!email || !password) {
      const saved = vaultManager.getPlatformCredentials(plat);
      if (saved) {
        email = email || saved.email;
        password = password || saved.password;
      }
    }

    if (!email || !password) {
      return {
        status: 'missing_credentials',
        message: `Please provide your ${plat.toUpperCase()} email and password to auto-login.`
      };
    }

    // Persist credentials in secure vault for future autonomous runs
    try {
      vaultManager.savePlatformCredentials(plat, { email, password });
    } catch (_) {}

    if (plat === 'linkedin') {
      return await this.loginLinkedIn(email, password);
    } else if (plat === 'ycombinator') {
      return await this.loginYCombinator(email, password);
    } else {
      return { status: 'unsupported', message: `Platform ${platform} auto-login is not implemented.` };
    }
  }

  /**
   * Autonomous silent login for LinkedIn
   */
  async loginLinkedIn(email, password) {
    let page;
    try {
      // Connect to the active browser instance via CDP
      page = await browserBridge.getPage();
    } catch (err) {
      return { status: 'error', message: `Failed to initialize background browser: ${err.message}` };
    }

    try {
      // 1. Check if already logged in
      const alreadyLogged = await browserBridge.isLinkedInLoggedIn();
      if (alreadyLogged) {
        this.markVerified('linkedin', true);
        return {
          status: 'success',
          message: '✓ Already securely logged in to LinkedIn!'
        };
      }

      // 2. Navigate to LinkedIn login page if not already there
      this.emit('log', { text: '🌐 [Auto-Login] Accessing LinkedIn secure login gateway...', type: 'info' });
      if (!page.url().includes('linkedin.com/login')) {
        await page.goto('https://www.linkedin.com/login', {
          waitUntil: 'domcontentloaded',
          timeout: 25000
        }).catch(() => {});
      }
      await page.waitForTimeout(1500);

      // Re-verify if cookies auto-restored
      if (await browserBridge.isLinkedInLoggedIn()) {
        this.markVerified('linkedin', true);
        return { status: 'success', message: '✓ LinkedIn session authenticated via cookies!' };
      }

      // Check if Cloudflare or security challenge is blocking the login form
      const isSecurityCheck = await page.evaluate(() => {
        const title = document.title || '';
        const text = document.body ? document.body.innerText : '';
        return title.includes('Just a moment') || text.includes('security verification') || text.includes('malicious bots') || Boolean(document.querySelector('iframe[src*="turnstile"], iframe[src*="challenge"]'));
      });

      if (isSecurityCheck) {
        this.emit('log', { text: '🛡️ Cloudflare security verification ("Verify you are human") detected on LinkedIn gateway.', type: 'warn' });
        return {
          status: 'bot_check_required',
          message: 'LinkedIn presented a Cloudflare security challenge ("Verify you are human"). Please complete the checkbox in the open Chrome window.'
        };
      }

      // 3. Fill in email/username (specifically selecting the visible input)
      this.emit('log', { text: `🔑 [Auto-Login] Inputting credentials for ${email}...`, type: 'info' });
      const emailSelector = 'input[type="email"], input[autocomplete*="username"], input#username, input#session_key, input[name="session_key"]';
      await this.fillVisibleInput(page, emailSelector, email.trim());

      // 4. Fill in password (specifically selecting the visible input)
      const passSelector = 'input[type="password"], input[autocomplete*="password"], input#password, input#session_password, input[name="session_password"]';
      await this.fillVisibleInput(page, passSelector, password);

      // 5. Click Sign In
      await this.clickVisibleSubmit(page);
      await page.waitForTimeout(4000);

      // 6. State Classification
      return await this.classifyLinkedInLoginState(page);

    } catch (err) {
      return {
        status: 'error',
        message: `Auto-login execution failed: ${err.message}`
      };
    }
  }

  /**
   * Autonomous silent login for Y Combinator (Work at a Startup + account.ycombinator.com SSO)
   */
  async loginYCombinator(email, password) {
    let page;
    try {
      page = await browserBridge.getPage();
    } catch (err) {
      return { status: 'error', message: `Failed to initialize browser: ${err.message}` };
    }

    const isYcAuthed = async () => {
      const url = (page.url() || '').toLowerCase();
      if (!url.includes('workatastartup.com') || url.includes('/sign_in') || url.includes('account.ycombinator.com')) {
        return false;
      }
      const domAuthed = await page.$(
        'a[href*="/candidate/"], a[href*="/profile"], a:has-text("Profile"), a[href*="/logout"], a:has-text("Log out"), a:has-text("Sign out"), [data-test="user-menu"], .user-avatar'
      ).catch(() => null);
      if (domAuthed) return true;
      const loginBtn = await page.$('a[href*="/users/sign_in"], a:has-text("Log In"), a:has-text("Sign in"), a[href*="/sign_in"]').catch(() => null);
      return !loginBtn;
    };

    try {
      this.emit('log', { text: '🌐 [Auto-Login] Checking Y Combinator SSO / login session...', type: 'info' });
      const ycLoginUrl = 'https://account.ycombinator.com/?continue=https%3A%2F%2Fwww.workatastartup.com%2F';
      await page.goto(ycLoginUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 25000
      }).catch(() => {});
      await page.waitForTimeout(2500);

      // If SSO cookies on account.ycombinator.com silently signed us in and redirected back:
      if (await isYcAuthed()) {
        const cookies = await page.context().cookies().catch(() => []);
        await this.saveCapturedAuth({
          platform: 'ycombinator',
          url: ycLoginUrl,
          cookies,
          targetPage: page
        });
        this.emit('log', { text: '✓ [Auto-Login] Y Combinator session restored via SSO cookies!', type: 'success' });
        return { status: 'success', message: '✓ Y Combinator session restored via SSO cookies!' };
      }

      const emailSel = 'input[name="username"], input#ycid-input, input[type="email"], input[autocomplete*="username" i], input[name*="email" i], input[type="text"]';
      const passSel = 'input[name="password"], input#password-input, input[type="password"]';

      const hasPwd = await page.$(passSel).catch(() => null);
      if (!hasPwd) {
        return {
          status: 'interactive_required',
          message: 'Y Combinator login form not found (may use Google SSO or require manual sign-in).'
        };
      }

      this.emit('log', { text: `🔑 [Auto-Login] Signing in to Y Combinator as ${email}...`, type: 'info' });
      await this.fillVisibleInput(page, emailSel, email.trim());
      await this.fillVisibleInput(page, passSel, password);

      const submitBtn = await page.$(
        'button[type="submit"]:not(:has-text("Google")), input[type="submit"], button:has-text("Log in"), button:has-text("Sign in")'
      ).catch(() => null);
      if (submitBtn) {
        await submitBtn.click({ force: true }).catch(() => {});
      } else {
        await page.keyboard.press('Enter').catch(() => {});
      }

      // Wait for SSO redirect back to workatastartup.com
      for (let i = 0; i < 12; i++) {
        await page.waitForTimeout(1500);
        const curr = (page.url() || '').toLowerCase();
        if (curr.includes('workatastartup.com') && !curr.includes('/sign_in')) {
          break;
        }
      }

      if (!page.url().includes('workatastartup.com')) {
        await page.goto('https://www.workatastartup.com/jobs', { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
        await page.waitForTimeout(1500);
      }

      if (await isYcAuthed()) {
        const cookies = await page.context().cookies().catch(() => []);
        await this.saveCapturedAuth({
          platform: 'ycombinator',
          url: ycLoginUrl,
          cookies,
          capturedCreds: { email, password },
          targetPage: page
        });
        this.emit('log', { text: '✓ [Auto-Login] Y Combinator authenticated & SSO cookies saved!', type: 'success' });
        return { status: 'success', message: '✓ Y Combinator auto-login successful!' };
      }

      return {
        status: 'interactive_required',
        message: 'Y Combinator automatic sign-in did not complete (2FA/CAPTCHA or OAuth may be required).'
      };
    } catch (err) {
      return {
        status: 'error',
        message: `Y Combinator auto-login failed: ${err.message}`
      };
    }
  }

  /**
   * Helper: Fills the first truly visible input among matching elements (width > 0, height > 0)
   */
  async fillVisibleInput(page, selectors, value) {
    // 1. Direct DOM execution: find the visible input and dispatch events
    const filled = await page.evaluate(({ selectors, value }) => {
      const inputs = Array.from(document.querySelectorAll(selectors));
      const target = inputs.find(el => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && window.getComputedStyle(el).visibility !== 'hidden' && window.getComputedStyle(el).display !== 'none';
      });
      if (target) {
        target.focus();
        target.value = value;
        target.dispatchEvent(new Event('input', { bubbles: true }));
        target.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      return false;
    }, { selectors, value });

    if (filled) return true;

    // 2. Playwright locators fallback: search for visible element
    const locator = page.locator(selectors);
    const count = await locator.count();
    for (let i = 0; i < count; i++) {
      const el = locator.nth(i);
      const isVis = await el.isVisible().catch(() => false);
      if (isVis) {
        await el.click().catch(() => {});
        await el.fill(value).catch(() => {});
        return true;
      }
    }

    if (count === 0) {
      const pageTitle = await page.title().catch(() => '');
      throw new Error(`Login form input was not found on the page (Page Title: "${pageTitle}").`);
    }

    // 3. Fallback force fill
    await locator.first().fill(value, { force: true, timeout: 5000 });
    return true;
  }

  /**
   * Helper: Clicks the first truly visible submit button
   */
  async clickVisibleSubmit(page) {
    const clicked = await page.evaluate(() => {
      // 1. Direct submit button inside login form or with LinkedIn login-submit URN
      const formBtn = document.querySelector('form.login__form button[type="submit"], form button[data-litms-control-urn*="login-submit"], button[data-litms-control-urn*="login-submit"]');
      if (formBtn) {
        const rect = formBtn.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          formBtn.focus();
          formBtn.click();
          return true;
        }
      }

      // 2. Candidate scan excluding Google/Microsoft/Apple SSO buttons
      const candidates = Array.from(document.querySelectorAll('button[type="submit"], input[type="submit"], form button'));
      const target = candidates.find(b => {
        const text = (b.innerText || b.textContent || b.value || '').toLowerCase();
        const type = (b.type || '').toLowerCase();
        const isThirdParty = /google|microsoft|apple/i.test(text);
        if (isThirdParty) return false;
        const isSubmit = type === 'submit' || /^(sign in|log in|agree & join|submit)$/i.test(text.trim());
        if (!isSubmit) return false;
        const rect = b.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && window.getComputedStyle(b).display !== 'none' && window.getComputedStyle(b).visibility !== 'hidden';
      });

      if (target) {
        target.focus();
        target.click();
        return true;
      }
      return false;
    });

    if (clicked) return true;

    // Playwright fallback strictly excluding SSO
    const loc = page.locator('form.login__form button[type="submit"], button[data-litms-control-urn*="login-submit"], button[type="submit"]:not(:has-text("Google")):not(:has-text("Microsoft")):not(:has-text("Apple"))');
    const count = await loc.count();
    for (let i = 0; i < count; i++) {
      const el = loc.nth(i);
      if (await el.isVisible().catch(() => false)) {
        await el.click().catch(() => {});
        return true;
      }
    }
    return false;
  }

  /**
   * Classify the result of LinkedIn login (Success, Bad Credentials, or 2FA Checkpoint)
   */
  async classifyLinkedInLoginState(page) {
    const currentUrl = page.url() || '';

    // A. Check for Success
    const isLogged = await browserBridge.isLinkedInLoggedIn();
    if (isLogged || currentUrl.includes('/feed') || currentUrl.includes('/jobs') || currentUrl.includes('/in/')) {
      this.markVerified('linkedin', true);
      this.emit('log', { text: '✓ [Auto-Login] Authentication SUCCESS! LinkedIn session verified.', type: 'success' });
      return {
        status: 'success',
        message: '✓ Authentication successful! LinkedIn is now verified and active.'
      };
    }

    // B. Check for Bad Credentials
    const errorText = await page.evaluate(() => {
      const el = document.querySelector('#error-for-username, #error-for-password, .alert--error, .form__label--error, [alert-for], [role="alert"]');
      return el ? (el.innerText || el.textContent || '').trim() : '';
    });

    if (errorText && (
      /password|username|account|email|incorrect|wrong|try again/i.test(errorText) ||
      currentUrl.includes('/login-submit')
    )) {
      this.markVerified('linkedin', false);
      this.emit('log', { text: `❌ [Auto-Login] Invalid credentials: "${errorText || 'Authentication rejected'}"`, type: 'error' });
      return {
        status: 'bad_credentials',
        message: errorText || 'Invalid LinkedIn email or password. Please verify your credentials and try again.'
      };
    }

    // C. Check for Two-Factor / Verification Code Challenge (PIN / OTP)
    const isChallenge = currentUrl.includes('/checkpoint/challenge') ||
                        currentUrl.includes('/checkpoint/lg') ||
                        (await page.$('input#input__email_verification_pin, input[name="pin"], input[type="tel"], input[name*="code" i], #email-pin-submit-button'));

    if (isChallenge) {
      this.emit('log', { text: '🔐 [Auto-Login] Verification code required by LinkedIn (2FA / Security PIN).', type: 'warn' });
      
      // Extract prompt message if present
      const promptDesc = await page.evaluate(() => {
        const p = document.querySelector('.header__content, #challenge-sub-header, h1, h2, p');
        return p ? p.innerText.trim() : '';
      }) || 'LinkedIn sent a verification code to your email or phone.';

      // Register active challenge so user can submit code via API
      this.registerChallenge('linkedin', page);

      return {
        status: 'challenge_required',
        platform: 'linkedin',
        challengeType: '2fa_code',
        message: promptDesc
      };
    }

    // D. Generic Checkpoint or CAPTCHA
    if (currentUrl.includes('checkpoint')) {
      return {
        status: 'captcha_required',
        message: 'LinkedIn presented a security puzzle/CAPTCHA. Please review the live browser preview.'
      };
    }

    // Fallback: If still on login page
    if (currentUrl.includes('/login')) {
      return {
        status: 'bad_credentials',
        message: 'Unable to sign in. Please verify your email and password.'
      };
    }

    return {
      status: 'pending',
      message: 'Processing login... please check status.'
    };
  }

  /**
   * Holds an open browser page waiting for the user to submit their 2FA / OTP code
   */
  registerChallenge(platform, page) {
    if (this.activeChallenges.has(platform)) {
      const old = this.activeChallenges.get(platform);
      clearTimeout(old.timeout);
    }

    // Auto-expire after 5 minutes if user doesn't respond
    const timeout = setTimeout(() => {
      this.activeChallenges.delete(platform);
      this.emit('log', { text: `⌛ 2FA challenge for ${platform} expired after 5 minutes.`, type: 'warn' });
    }, 5 * 60 * 1000);

    this.activeChallenges.set(platform, { page, timeout });
    this.emit('challenge_created', { platform });
  }

  /**
   * Autonomous injection of verification code submitted by user in dashboard
   */
  async submitChallengeCode(platform, code) {
    const plat = (platform || 'linkedin').toLowerCase().trim();
    const challenge = this.activeChallenges.get(plat);

    if (!challenge || !challenge.page || challenge.page.isClosed()) {
      return {
        status: 'no_active_challenge',
        message: 'No active verification code prompt is waiting. Please click Auto-Login again.'
      };
    }

    const { page, timeout } = challenge;
    clearTimeout(timeout);

    try {
      this.emit('log', { text: `🔑 [Auto-Login] Submitting verification code (${code.length} digits)...`, type: 'info' });

      // Detect code/PIN input selector
      const codeSelector = 'input#input__email_verification_pin, input[name="pin"], input[type="tel"], input[name*="code" i], input[id*="code" i]';
      await this.fillVisibleInput(page, codeSelector, String(code).trim());

      // Submit the code
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}),
        this.clickVisibleSubmit(page)
      ]);

      await page.waitForTimeout(2500);

      // Verify success
      const isLogged = await browserBridge.isLinkedInLoggedIn();
      const currentUrl = page.url() || '';

      if (isLogged || currentUrl.includes('/feed') || currentUrl.includes('/jobs') || currentUrl.includes('/in/')) {
        this.activeChallenges.delete(plat);
        this.markVerified(plat, true);
        this.emit('log', { text: '✓ [Auto-Login] 2FA verification SUCCESS! Session active.', type: 'success' });
        return {
          status: 'success',
          message: '✓ Verification code accepted! LinkedIn is now fully authenticated.'
        };
      }

      // Check for code rejection
      const hasError = await page.$('.form__label--error, .alert--error, [role="alert"]');
      if (hasError) {
        // Re-register so user can try code again
        this.registerChallenge(plat, page);
        return {
          status: 'bad_code',
          message: 'The verification code entered was incorrect or expired. Please check and re-enter.'
        };
      }

      this.activeChallenges.delete(plat);
      return {
        status: 'success',
        message: '✓ Code submitted. Checking session status...'
      };

    } catch (err) {
      return {
        status: 'error',
        message: `Failed to submit verification code: ${err.message}`
      };
    }
  }

  markVerified(platform, status = true) {
    try {
      const settingsPath = path.join(__dirname, '..', 'config', 'settings.json');
      if (fs.existsSync(settingsPath)) {
        const s = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        if (!s.auth) s.auth = {};
        s.auth[platform] = status;
        fs.writeFileSync(settingsPath, JSON.stringify(s, null, 2));
      }
    } catch (_) {}
  }

  isWaitingForInteractiveLogin() {
    return Boolean(this.activeInteractiveLogin);
  }

  getActiveInteractiveLogin() {
    if (!this.activeInteractiveLogin) return null;
    const { id, platform, url, domain, message, job, status } = this.activeInteractiveLogin;
    return { id, platform, url, domain, message, job, status };
  }

  completeInteractiveLogin() {
    if (!this.activeInteractiveLogin) return false;
    this.activeInteractiveLogin.manualAction = 'complete';
    return true;
  }

  skipInteractiveLogin() {
    if (!this.activeInteractiveLogin) return false;
    this.activeInteractiveLogin.manualAction = 'skip';
    return true;
  }

  cleanupInteractiveProfileChrome() {
    if (process.platform !== 'win32') return;
    try {
      execSync(
        'powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"name=\'chrome.exe\'\\" | Where-Object { $_.CommandLine -like \'*InteractiveLoginProfile*\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"',
        { stdio: 'ignore' }
      );
    } catch (_) {}
  }

  focusInteractiveWindowOnWindows() {
    if (process.platform !== 'win32') return Promise.resolve(false);
    return new Promise((resolve) => {
      const psScript = `
        $pids = @(Get-CimInstance Win32_Process -Filter "name='chrome.exe'" | Where-Object { $_.CommandLine -like '*InteractiveLoginProfile*' } | Select-Object -ExpandProperty ProcessId)
        if ($pids.Count -eq 0) { Write-Output "NO_PID"; exit 0 }
        Add-Type @"
        using System;
        using System.Collections.Generic;
        using System.Runtime.InteropServices;
        public class WinFocus {
          public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
          [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
          [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
          [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
          [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
          [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
          [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
          [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
          [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
          [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
          [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
          public static bool FocusPids(uint[] targetPids) {
            var set = new HashSet<uint>(targetPids);
            IntPtr found = IntPtr.Zero;
            EnumWindows((hWnd, l) => {
              if (!IsWindowVisible(hWnd)) return true;
              if (GetWindowTextLength(hWnd) <= 0) return true;
              uint pid = 0;
              GetWindowThreadProcessId(hWnd, out pid);
              if (!set.Contains(pid)) return true;
              RECT r;
              if (GetWindowRect(hWnd, out r) && (r.Right - r.Left) > 200 && (r.Bottom - r.Top) > 200) {
                found = hWnd;
                return false;
              }
              return true;
            }, IntPtr.Zero);
            if (found == IntPtr.Zero) return false;
            ShowWindowAsync(found, 9);
            SetWindowPos(found, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
            SetWindowPos(found, new IntPtr(-2), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
            IntPtr fg = GetForegroundWindow();
            uint fgPid = 0;
            uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
            uint curThread = GetCurrentThreadId();
            if (fgThread != 0 && fgThread != curThread) AttachThreadInput(curThread, fgThread, true);
            BringWindowToTop(found);
            SetForegroundWindow(found);
            SwitchToThisWindow(found, true);
            if (fgThread != 0 && fgThread != curThread) AttachThreadInput(curThread, fgThread, false);
            return true;
          }
        }
"@
        $arr = [uint32[]]$pids
        $ok = [WinFocus]::FocusPids($arr)
        Write-Output $ok
      `;
      const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, timeout: 12000 }, (err, stdout) => {
        if (err) return resolve(false);
        resolve(String(stdout || '').trim().toLowerCase().includes('true'));
      });
    });
  }

  async reopenInteractiveLogin(fallbackOptions = {}) {
    const state = this.activeInteractiveLogin;
    if (!state) {
      const targetUrl = fallbackOptions.url || this.lastInteractiveLogin?.url;
      const platform = fallbackOptions.platform || this.lastInteractiveLogin?.platform || 'external';
      if (targetUrl) {
        this.promptInteractiveLogin({
          platform,
          url: targetUrl,
          message: `Please sign in using the opened Chrome window for ${platform}.`
        }).catch(() => {});
        return { success: true, relaunched: true, url: targetUrl };
      }
      return { success: false, message: 'No active login session to focus.' };
    }

    try {
      if (state.page && !state.page.isClosed()) {
        await state.page.bringToFront().catch(() => {});
        if (state.context) {
          try {
            const cdp = await state.context.newCDPSession(state.page);
            const win = await cdp.send('Browser.getWindowForTarget').catch(() => null);
            if (win && win.windowId) {
              await cdp.send('Browser.setWindowBounds', {
                windowId: win.windowId,
                bounds: { windowState: 'normal' }
              }).catch(() => {});
            }
          } catch (_) {}
        }
        const focused = await this.focusInteractiveWindowOnWindows();
        if (!focused && process.platform === 'win32') {
          state.reopenRequested = true;
        }
        return { success: true, focused, url: state.url };
      }
      if (state.context) {
        const p = await state.context.newPage();
        await p.goto(state.url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await p.bringToFront().catch(() => {});
        state.page = p;
        await this.focusInteractiveWindowOnWindows();
        return { success: true, url: state.url };
      }
    } catch (_) {}
    state.reopenRequested = true;
    return { success: true, reopenRequested: true, url: state.url };
  }

  getDefaultLoginUrl(platform, fallbackUrl = '') {
    const plat = String(platform || '').toLowerCase().trim();
    const map = {
      linkedin: 'https://www.linkedin.com/login',
      wellfound: 'https://wellfound.com/login',
      ycombinator: 'https://account.ycombinator.com/?continue=https%3A%2F%2Fwww.workatastartup.com%2F',
      otta: 'https://app.otta.com/login',
      jobicy: 'https://jobicy.com/login'
    };
    return map[plat] || fallbackUrl || 'https://www.linkedin.com/login';
  }

  normalizePlatformName(platform, url = '') {
    const plat = String(platform || '').toLowerCase().trim();
    if (['linkedin', 'wellfound', 'ycombinator', 'otta', 'jobicy'].includes(plat)) return plat;
    const lowerUrl = String(url || '').toLowerCase();
    if (lowerUrl.includes('linkedin.com')) return 'linkedin';
    if (lowerUrl.includes('wellfound.com')) return 'wellfound';
    if (lowerUrl.includes('workatastartup.com')) return 'ycombinator';
    if (lowerUrl.includes('otta.com')) return 'otta';
    if (lowerUrl.includes('jobicy.com')) return 'jobicy';
    return plat || 'external';
  }

  getFreePort() {
    return new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.listen(0, '127.0.0.1', () => {
        const port = srv.address().port;
        srv.close(() => resolve(port));
      });
      srv.on('error', reject);
    });
  }

  async launchRealLoginBrowser(targetUrl, onCaptureCreds) {
    // Clear any leftover/orphaned InteractiveLoginProfile Chrome so it never locks the profile or steals CDP
    this.cleanupInteractiveProfileChrome();

    const loginUserDataDir = chromeProfileManager.chromeUserDataDir;

    const chromeExe = chromeProfileManager.getChromeExecutable();
    const launchArgs = [
      '--new-window',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1280,860'
    ];

    let context = null;
    let standaloneBrowser = null;
    let isCdpAttached = false;

    // On Windows, launch genuine Chrome via `cmd /c start ""` so it always opens in SW_SHOWNORMAL
    // even if node server.js was started silently (e.g. via start-silent.vbs)
    if (process.platform === 'win32' && chromeExe && fs.existsSync(chromeExe)) {
      try {
        const cdpPort = await this.getFreePort();
        const cmdArgs = [
          `--remote-debugging-port=${cdpPort}`,
          `--user-data-dir="${loginUserDataDir}"`,
          ...launchArgs,
          'about:blank'
        ].join(' ');
        exec(`start "" "${chromeExe}" ${cmdArgs}`, { shell: 'cmd.exe' });

        for (let i = 0; i < 20; i++) {
          await new Promise(r => setTimeout(r, 400));
          try {
            standaloneBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
            break;
          } catch (_) {}
        }

        if (standaloneBrowser) {
          const contexts = standaloneBrowser.contexts();
          context = contexts.length > 0 ? contexts[0] : await standaloneBrowser.newContext({ viewport: null });
          isCdpAttached = true;
        }
      } catch (_) {}
    }

    if (!context) {
      const launchOpts = {
        headless: false,
        ignoreDefaultArgs: ['--enable-automation'],
        args: launchArgs,
        viewport: null
      };
      if (chromeExe && fs.existsSync(chromeExe)) {
        launchOpts.executablePath = chromeExe;
      }

      try {
        context = await chromium.launchPersistentContext(loginUserDataDir, launchOpts);
      } catch (_) {
        try {
          standaloneBrowser = await chromium.launch({
            ...launchOpts,
            executablePath: launchOpts.executablePath || undefined
          });
          context = await standaloneBrowser.newContext({ viewport: null });
        } catch (fallbackErr) {
          standaloneBrowser = await chromium.launch({
            headless: false,
            args: ['--new-window', '--window-size=1280,860']
          });
          context = await standaloneBrowser.newContext({ viewport: null });
        }
      }
    }

    // Capture typed/autofilled email & password in real time before form navigation
    try {
      await context.exposeFunction('__captureAutoApplyLoginCreds', (payload) => {
        if (payload && typeof onCaptureCreds === 'function') {
          onCaptureCreds(payload);
        }
      });

      await context.addInitScript(() => {
        const readAndSend = (rootEl) => {
          try {
            const scope = (rootEl && rootEl.closest && rootEl.closest('form')) || document;
            const pwdInputs = Array.from(scope.querySelectorAll('input[type="password"]'));
            const pwdInput = pwdInputs.find(i => i.value && i.value.length > 0) || pwdInputs[0];
            if (!pwdInput || !pwdInput.value) return;

            const emailSelectors = [
              'input[type="email"]',
              'input[autocomplete*="username" i]',
              'input[autocomplete*="email" i]',
              'input[name*="email" i]',
              'input[id*="email" i]',
              'input[name*="user" i]',
              'input[id*="user" i]',
              'input[name="session_key"]',
              'input[type="text"]'
            ].join(', ');
            const emailCandidates = Array.from(scope.querySelectorAll(emailSelectors));
            const emailInput = emailCandidates.find(i => i !== pwdInput && i.value && i.value.trim().length > 0);

            if (typeof window.__captureAutoApplyLoginCreds === 'function') {
              window.__captureAutoApplyLoginCreds({
                email: emailInput ? emailInput.value.trim() : '',
                password: pwdInput.value,
                host: window.location.hostname || ''
              });
            }
          } catch (_) {}
        };

        document.addEventListener('input', (e) => readAndSend(e.target), true);
        document.addEventListener('change', (e) => readAndSend(e.target), true);
        document.addEventListener('submit', (e) => readAndSend(e.target), true);
        document.addEventListener('click', (e) => {
          const btn = e.target && e.target.closest && e.target.closest('button, input[type="submit"]');
          if (btn) readAndSend(btn);
        }, true);
      });
    } catch (_) {}

    const pages = context.pages().filter(p => !p.isClosed());
    const page = pages.length > 0 ? pages[0] : await context.newPage();

    try {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 35000 }).catch(() => {});
      await page.bringToFront().catch(() => {});
      await this.focusInteractiveWindowOnWindows().catch(() => {});
    } catch (_) {}

    return { context, page, standaloneBrowser, isCdpAttached };
  }

  async checkRealBrowserLoginSuccess(page, context, platform, targetUrl, initialUrl, initialCookieMap, hasCapturedCreds) {
    if (!page || page.isClosed()) return false;
    const currentUrl = (page.url() || '').toLowerCase();
    const cookies = await context.cookies().catch(() => []);

    if (platform === 'linkedin') {
      const hasLiAt = cookies.some(c => c.name === 'li_at' && c.value && c.value.length > 10);
      if (hasLiAt) return true;
      const onAuthedRoute = (currentUrl.includes('linkedin.com/feed') || currentUrl.includes('linkedin.com/jobs') || currentUrl.includes('linkedin.com/in/')) &&
        !/\/login|\/checkpoint|\/authwall|\/uas\/login/.test(currentUrl);
      if (onAuthedRoute) return true;
      return false;
    }

    if (platform === 'wellfound') {
      if (currentUrl.includes('/login') || currentUrl.includes('/join') || currentUrl.includes('accounts.google.com')) return false;
      const domAuthed = await page.$('button[aria-label*="Profile"], [data-test="HeaderUserDropdown"], a[href*="/jobs/applications"], a[href*="/profile"]').catch(() => null);
      if (domAuthed) return true;
      return this.hasNewDomainSessionCookie(cookies, 'wellfound.com', initialCookieMap);
    }

    if (platform === 'ycombinator') {
      if (currentUrl.includes('/sign_in') || currentUrl.includes('/users/sign_in') || currentUrl.includes('account.ycombinator.com')) return false;
      const domAuthed = await page.$('a[href*="/candidate/"], a[href*="/profile"], a:has-text("Profile"), a[href*="/logout"], a:has-text("Log out"), a:has-text("Sign out"), [data-test="user-menu"]').catch(() => null);
      if (domAuthed) return true;
      return this.hasNewDomainSessionCookie(cookies, 'workatastartup.com', initialCookieMap);
    }

    if (platform === 'otta') {
      if (currentUrl.includes('/login') || currentUrl.includes('accounts.google.com')) return false;
      const domAuthed = await page.$('a[href*="/profile"], a[href*="/matches"], a[href*="/applications"], [data-testid*="user-avatar"]').catch(() => null);
      if (domAuthed) return true;
      return this.hasNewDomainSessionCookie(cookies, 'otta.com', initialCookieMap);
    }

    if (platform === 'jobicy') {
      if (currentUrl.includes('/login') || currentUrl.includes('wp-login')) return false;
      const domAuthed = await page.$('a[href*="logout"], a:has-text("Logout"), a:has-text("Log out"), .jv-user-menu').catch(() => null);
      if (domAuthed) return true;
      return this.hasNewDomainSessionCookie(cookies, 'jobicy.com', initialCookieMap);
    }

    // Generic external website / ATS login completion check
    const isOAuthOrAuthRoute = /\/login|\/signin|\/sign-in|\/auth|\/sso|\/oauth|\/checkpoint|accounts\.google\.com|login\.microsoftonline\.com|appleid\.apple\.com/i.test(currentUrl);
    if (isOAuthOrAuthRoute) return false;

    const hasVisiblePwd = await page.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll('input[type="password"]'));
      return inputs.some(el => {
        const r = el.getBoundingClientRect();
        const st = window.getComputedStyle(el);
        return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
      });
    }).catch(() => false);
    if (hasVisiblePwd) return false;

    let host = '';
    try { host = new URL(targetUrl).hostname; } catch (_) {}
    const cookieChanged = host ? this.hasNewDomainSessionCookie(cookies, host, initialCookieMap) : false;
    const urlChanged = currentUrl && initialUrl && currentUrl !== initialUrl.toLowerCase();

    return Boolean(hasCapturedCreds || cookieChanged || urlChanged);
  }

  hasNewDomainSessionCookie(cookies = [], host = '', initialCookieMap = new Map()) {
    const cleanHost = String(host || '').replace(/^www\./, '').toLowerCase();
    return cookies.some(c => {
      if (!c || !c.name || !c.value) return false;
      const domainMatch = !cleanHost || (c.domain || '').toLowerCase().includes(cleanHost);
      if (!domainMatch) return false;
      const prev = initialCookieMap.get(`${c.domain}|${c.name}`);
      return prev !== c.value;
    });
  }

  async saveCapturedAuth({ platform, url, cookies = [], capturedCreds = null, targetPage = null }) {
    let domain = '';
    try { domain = new URL(url).hostname; } catch (_) { domain = platform || 'external'; }

    const cleanDomain = domain.replace(/^www\./, '').toLowerCase();
    const ssoCompanionDomains = {
      ycombinator: ['workatastartup.com', 'ycombinator.com'],
      otta: ['otta.com', 'welcometothejungle.com'],
      wellfound: ['wellfound.com', 'angel.co'],
      linkedin: ['linkedin.com']
    };
    const allowedDomains = [cleanDomain, ...(ssoCompanionDomains[platform] || [])].filter(Boolean);
    const relevantCookies = cookies.filter(c => {
      if (!c || !c.domain || !c.name) return false;
      const cDom = c.domain.replace(/^\./, '').toLowerCase();
      return allowedDomains.some(d => cDom.includes(d) || d.includes(cDom));
    });
    const cookiesToStore = relevantCookies.length > 0 ? relevantCookies : cookies;

    try {
      if (cookiesToStore.length > 0) {
        vaultManager.saveSiteCookies(url, cookiesToStore);
        if (platform && platform !== 'external') {
          vaultManager.saveSiteCookies(platform, cookiesToStore);
        }
      }
    } catch (_) {}

    // Persist LinkedIn li_at cookie to .env if present
    try {
      const liAt = cookies.find(c => c.name === 'li_at' && c.value && c.value.length > 10);
      if (liAt) {
        const envPath = path.join(__dirname, '..', '.env');
        let envText = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
        if (envText.includes('LI_AT_COOKIE=')) {
          envText = envText.replace(/LI_AT_COOKIE=.*/g, `LI_AT_COOKIE=${liAt.value}`);
        } else {
          envText += `${envText.endsWith('\n') || !envText ? '' : '\n'}LI_AT_COOKIE=${liAt.value}\n`;
        }
        fs.writeFileSync(envPath, envText);
        process.env.LI_AT_COOKIE = liAt.value;
      }
    } catch (_) {}

    // Persist captured email & password encrypted in vault
    let savedCreds = false;
    if (capturedCreds && capturedCreds.email && capturedCreds.password) {
      try {
        if (url && url.startsWith('http')) {
          vaultManager.savePendingCredentials(url, {
            email: capturedCreds.email,
            password: capturedCreds.password
          });
          vaultManager.commitCredentials(url);
          savedCreds = true;
        }
        if (platform && ['linkedin', 'wellfound', 'ycombinator', 'otta', 'jobicy'].includes(platform)) {
          vaultManager.savePlatformCredentials(platform, {
            email: capturedCreds.email,
            password: capturedCreds.password
          });
          savedCreds = true;
        }
      } catch (_) {}
    }

    if (platform && ['linkedin', 'wellfound', 'ycombinator', 'otta', 'jobicy'].includes(platform)) {
      this.markVerified(platform, true);
    }

    // Inject cookies into active automation browser context(s)
    try {
      await browserBridge.injectCookies(cookies);
      if (targetPage && !targetPage.isClosed() && targetPage.context() !== browserBridge.context) {
        await browserBridge.injectCookies(cookies, targetPage.context());
      }
    } catch (_) {}

    return { savedCreds, savedCookies: cookiesToStore.length };
  }

  /**
   * Triggers a small dashboard message box and opens a real (non-headless) new Chrome window
   * for the user to log in, then automatically saves session cookies & credentials.
   */
  async promptInteractiveLogin(options = {}) {
    const runTask = async () => {
      const platform = this.normalizePlatformName(options.platform, options.url);
      const targetUrl = options.url || this.getDefaultLoginUrl(platform);
      const job = options.job || null;
      const timeoutMs = options.timeoutMs || 180000;

      let domain = platform;
      try { domain = new URL(targetUrl).hostname; } catch (_) {}

      const id = `login_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const displaySite = platform !== 'external'
        ? platform.charAt(0).toUpperCase() + platform.slice(1)
        : domain;
      const message = options.message ||
        `Not logged in on ${displaySite}. Please sign in using the real Chrome window that just opened — your credentials & session will be saved automatically.`;

      this.emit('log', { text: `🔐 [Interactive Login] ${message}`, type: 'warn' });

      const state = {
        id,
        platform,
        url: targetUrl,
        domain,
        message,
        job: job ? { title: job.title, company: job.company, url: job.url } : null,
        status: 'waiting',
        context: null,
        page: null,
        standaloneBrowser: null,
        isCdpAttached: false,
        manualAction: null,
        reopenRequested: false
      };
      this.activeInteractiveLogin = state;
      this.lastInteractiveLogin = { id, platform, url: targetUrl, domain };
      this.emit('login_required', this.getActiveInteractiveLogin());

      let capturedCreds = null;
      const onCaptureCreds = (payload) => {
        if (payload && payload.password) {
          capturedCreds = {
            email: payload.email || capturedCreds?.email || '',
            password: payload.password,
            host: payload.host || domain
          };
        }
      };

      const closeLoginWindow = async () => {
        try {
          if (state.isCdpAttached && state.context) {
            const p = state.page && !state.page.isClosed() ? state.page : state.context.pages()[0];
            if (p) {
              const cdp = await state.context.newCDPSession(p);
              await cdp.send('Browser.close').catch(() => {});
            }
          }
        } catch (_) {}
        try { if (!state.isCdpAttached && state.context) await state.context.close(); } catch (_) {}
        try { if (state.standaloneBrowser) await state.standaloneBrowser.close(); } catch (_) {}
        await new Promise(r => setTimeout(r, 300));
        this.cleanupInteractiveProfileChrome();
      };

      try {
        const launched = await this.launchRealLoginBrowser(targetUrl, onCaptureCreds);
        state.context = launched.context;
        state.page = launched.page;
        state.standaloneBrowser = launched.standaloneBrowser;
        state.isCdpAttached = launched.isCdpAttached;

        const initialCookies = await state.context.cookies().catch(() => []);
        const initialCookieMap = new Map(initialCookies.map(c => [`${c.domain}|${c.name}`, c.value]));
        const initialUrl = state.page ? state.page.url() : targetUrl;
        let latestCookies = initialCookies;

        const startTime = Date.now();
        let loggedIn = false;

        while (Date.now() - startTime < timeoutMs) {
          if (state.manualAction === 'skip') {
            break;
          }

          if (state.reopenRequested) {
            state.reopenRequested = false;
            try {
              const reopenLaunched = await this.launchRealLoginBrowser(targetUrl, onCaptureCreds);
              state.context = reopenLaunched.context;
              state.page = reopenLaunched.page;
              state.standaloneBrowser = reopenLaunched.standaloneBrowser;
              state.isCdpAttached = reopenLaunched.isCdpAttached;
            } catch (_) {}
          }

          const livePages = state.context ? state.context.pages().filter(p => !p.isClosed()) : [];
          if (livePages.length === 0) {
            // User closed the browser window manually: save if creds or new session cookie appeared
            const hasNewCookie = this.hasNewDomainSessionCookie(latestCookies, domain, initialCookieMap);
            if (state.manualAction === 'complete' || capturedCreds || hasNewCookie) {
              loggedIn = true;
            }
            break;
          }

          latestCookies = await state.context.cookies().catch(() => latestCookies);
          const activePage = livePages.find(p => !p.isClosed() && p === state.page) || livePages[livePages.length - 1];
          state.page = activePage;

          if (state.manualAction === 'complete') {
            loggedIn = true;
            break;
          }

          let detected = false;
          if (typeof options.checkLoggedIn === 'function') {
            try {
              detected = await options.checkLoggedIn(activePage, state.context);
            } catch (_) {}
          }
          if (!detected) {
            detected = await this.checkRealBrowserLoginSuccess(
              activePage,
              state.context,
              platform,
              targetUrl,
              initialUrl,
              initialCookieMap,
              Boolean(capturedCreds)
            );
          }

          if (detected) {
            // Brief settle for post-login cookies/redirects
            await new Promise(r => setTimeout(r, 1200));
            latestCookies = await state.context.cookies().catch(() => latestCookies);
            loggedIn = true;
            break;
          }

          await new Promise(r => setTimeout(r, 1200));
        }

        if (loggedIn) {
          const finalCookies = state.context ? await state.context.cookies().catch(() => latestCookies) : latestCookies;
          const saved = await this.saveCapturedAuth({
            platform,
            url: targetUrl,
            cookies: finalCookies,
            capturedCreds,
            targetPage: options.targetPage
          });

          await closeLoginWindow();
          this.emit('log', {
            text: `✓ [Interactive Login] Authenticated on ${displaySite}! Saved ${saved.savedCookies} cookie(s)${saved.savedCreds ? ' & encrypted credentials' : ''}.`,
            type: 'success'
          });
          this.emit('platform_verified', { platform, verified: true });
          this.emit('login_resolved', {
            id,
            platform,
            domain,
            url: targetUrl,
            status: 'saved',
            savedCreds: saved.savedCreds,
            savedCookies: saved.savedCookies,
            message: `Logged in to ${displaySite} & credentials saved!`
          });

          return {
            status: 'logged_in',
            platform,
            savedCreds: saved.savedCreds,
            savedCookies: saved.savedCookies
          };
        }

        await closeLoginWindow();
        this.emit('log', { text: `ℹ️ [Interactive Login] Login skipped or closed for ${displaySite}.`, type: 'warn' });
        this.emit('login_resolved', {
          id,
          platform,
          domain,
          url: targetUrl,
          status: 'skipped',
          message: `Login skipped for ${displaySite}.`
        });
        return { status: 'skipped', platform };

      } catch (err) {
        await closeLoginWindow();
        this.emit('log', { text: `⚠️ [Interactive Login] Error opening login browser: ${err.message}`, type: 'error' });
        this.emit('login_resolved', {
          id,
          platform,
          domain,
          url: targetUrl,
          status: 'error',
          message: err.message
        });
        return { status: 'error', platform, message: err.message };
      } finally {
        if (this.activeInteractiveLogin && this.activeInteractiveLogin.id === id) {
          this.activeInteractiveLogin = null;
        }
      }
    };

    const next = this._interactiveLock.then(runTask, runTask);
    this._interactiveLock = next.catch(() => {});
    return next;
  }
}

module.exports = new AutoLoginEngine();
