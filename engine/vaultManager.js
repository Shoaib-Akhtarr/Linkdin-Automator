const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const DATA_DIR = path.join(__dirname, '..', 'data');

// Store key and vault in LOCALAPPDATA (completely outside of OneDrive to avoid sync conflicts or cloud exposure)
const LOCAL_SECURE_DIR = path.join(
  process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || 'C:\\Users\\mshoa', 'AppData', 'Local'),
  'LinkdinAutomation'
);
const VAULT_FILE = path.join(LOCAL_SECURE_DIR, 'vault.json');
const SECURE_KEY_FILE = path.join(LOCAL_SECURE_DIR, 'vault.key');
const SECURE_DPAPI_KEY_FILE = path.join(LOCAL_SECURE_DIR, 'vault.key.dpapi');

/**
 * Windows DPAPI encryption helpers
 */
function protectWithDpapi(dataBuffer) {
  if (process.platform !== 'win32') return null;
  try {
    const b64Input = dataBuffer.toString('base64');
    const psScript = `
      Add-Type -AssemblyName System.Security
      $raw = [Convert]::FromBase64String('${b64Input}')
      $enc = [System.Security.Cryptography.ProtectedData]::Protect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
      [Convert]::ToBase64String($enc)
    `;
    const stdout = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
      encoding: 'utf8',
      windowsHide: true
    });
    return Buffer.from(stdout.trim().split('\r\n').pop().trim(), 'base64');
  } catch (_) {
    return null;
  }
}

function unprotectWithDpapi(encryptedBuffer) {
  if (process.platform !== 'win32') return null;
  try {
    const b64Input = encryptedBuffer.toString('base64');
    const psScript = `
      Add-Type -AssemblyName System.Security
      $raw = [Convert]::FromBase64String('${b64Input}')
      $dec = [System.Security.Cryptography.ProtectedData]::Unprotect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
      [Convert]::ToBase64String($dec)
    `;
    const stdout = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
      encoding: 'utf8',
      windowsHide: true
    });
    return Buffer.from(stdout.trim().split('\r\n').pop().trim(), 'base64');
  } catch (_) {
    return null;
  }
}

class VaultManager {
  constructor() {
    this.ensureDirs();
    this.key = this.deriveOrCreateKey();
  }

  ensureDirs() {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(LOCAL_SECURE_DIR)) {
      fs.mkdirSync(LOCAL_SECURE_DIR, { recursive: true });
    }

    // Migrate any legacy vault or key from OneDrive data folder to secure machine-isolated directory
    const legacyKeyFile = path.join(DATA_DIR, 'vault.key');
    if (fs.existsSync(legacyKeyFile)) {
      try {
        if (!fs.existsSync(SECURE_KEY_FILE)) {
          fs.copyFileSync(legacyKeyFile, SECURE_KEY_FILE);
        }
        fs.unlinkSync(legacyKeyFile);
      } catch (_) {}
    }

    const legacyVaultFile = path.join(DATA_DIR, 'vault.json');
    if (fs.existsSync(legacyVaultFile)) {
      try {
        if (!fs.existsSync(VAULT_FILE)) {
          fs.copyFileSync(legacyVaultFile, VAULT_FILE);
        }
        fs.unlinkSync(legacyVaultFile);
      } catch (_) {}
    }
  }

  /**
   * Derive key from environment passphrase or Windows DPAPI machine-isolated keyfile
   */
  deriveOrCreateKey() {
    // 1. Environment Passphrase Priority (VAULT_PASSPHRASE)
    if (process.env.VAULT_PASSPHRASE && process.env.VAULT_PASSPHRASE.trim().length >= 8) {
      return crypto.pbkdf2Sync(process.env.VAULT_PASSPHRASE.trim(), 'LinkdinAutomationVaultSalt', 100000, 32, 'sha256');
    }

    // 2. Windows DPAPI-protected key file in %LOCALAPPDATA%
    if (fs.existsSync(SECURE_DPAPI_KEY_FILE)) {
      try {
        const encrypted = fs.readFileSync(SECURE_DPAPI_KEY_FILE);
        const decrypted = unprotectWithDpapi(encrypted);
        if (decrypted && decrypted.length === 32) return decrypted;
      } catch (_) {}
    }

    // 3. Fallback to standard local machine key in %LOCALAPPDATA%
    if (fs.existsSync(SECURE_KEY_FILE)) {
      try {
        const stored = fs.readFileSync(SECURE_KEY_FILE);
        if (stored.length === 32) {
          // Opportunistically upgrade to DPAPI if on Windows
          const dpapiEnc = protectWithDpapi(stored);
          if (dpapiEnc) {
            try {
              fs.writeFileSync(SECURE_DPAPI_KEY_FILE, dpapiEnc);
              fs.unlinkSync(SECURE_KEY_FILE);
            } catch (_) {}
          }
          return stored;
        }
      } catch (_) {}
    }

    // 4. Generate fresh 32-byte machine key and store protected with DPAPI in %LOCALAPPDATA%
    const newKey = crypto.randomBytes(32);
    const dpapiEnc = protectWithDpapi(newKey);
    if (dpapiEnc) {
      try {
        fs.writeFileSync(SECURE_DPAPI_KEY_FILE, dpapiEnc);
        return newKey;
      } catch (_) {}
    }

    try {
      fs.writeFileSync(SECURE_KEY_FILE, newKey, { mode: 0o600 });
    } catch (_) {}
    return newKey;
  }

  encrypt(text) {
    if (!text) return '';
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    let encrypted = cipher.update(text, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const tag = cipher.getAuthTag().toString('hex');
    return `${iv.toString('hex')}:${tag}:${encrypted}`;
  }

  decrypt(ciphertext) {
    if (!ciphertext || !ciphertext.includes(':')) return ciphertext;
    try {
      const [ivHex, tagHex, dataHex] = ciphertext.split(':');
      const iv = Buffer.from(ivHex, 'hex');
      const tag = Buffer.from(tagHex, 'hex');
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
      decipher.setAuthTag(tag);
      let decrypted = decipher.update(dataHex, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      return decrypted;
    } catch (e) {
      return '';
    }
  }

  loadRawVault() {
    if (!fs.existsSync(VAULT_FILE)) {
      return {};
    }
    try {
      return JSON.parse(fs.readFileSync(VAULT_FILE, 'utf8'));
    } catch (_) {
      return {};
    }
  }

  saveRawVault(vaultData) {
    try {
      fs.writeFileSync(VAULT_FILE, JSON.stringify(vaultData, null, 2), { mode: 0o600 });
      return true;
    } catch (err) {
      console.error('[VaultManager] Failed to save vault.json:', err.message);
      return false;
    }
  }

  /**
   * Extract standardized tenant key from any URL
   */
  getTenantKey(url) {
    if (!url) return 'generic';
    try {
      const parsed = new URL(url);
      return parsed.hostname.toLowerCase();
    } catch (_) {
      return String(url).toLowerCase().split('/')[0];
    }
  }

  /**
   * Lookup active credentials for a given portal tenant
   */
  getCredentials(url) {
    const tenant = this.getTenantKey(url);
    const vault = this.loadRawVault();
    const entry = vault[tenant];
    if (!entry) return null;

    return {
      tenant,
      email: entry.email,
      password: this.decrypt(entry.passwordEncrypted),
      status: entry.status,
      totpSecret: entry.totpSecretEncrypted ? this.decrypt(entry.totpSecretEncrypted) : null,
      updatedAt: entry.updatedAt
    };
  }

  /**
   * Phase 1 of 2PC: Write pending credential intent before clicking Register
   */
  savePendingCredentials(url, { email, password, totpSecret = null }) {
    const tenant = this.getTenantKey(url);
    const vault = this.loadRawVault();
    vault[tenant] = {
      tenant,
      email,
      passwordEncrypted: this.encrypt(password),
      totpSecretEncrypted: totpSecret ? this.encrypt(totpSecret) : null,
      status: 'PENDING_REGISTRATION',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    return this.saveRawVault(vault);
  }

  /**
   * Phase 2 of 2PC: Confirm credential activation after registration or successful sign-in
   */
  commitCredentials(url) {
    const tenant = this.getTenantKey(url);
    const vault = this.loadRawVault();
    if (vault[tenant]) {
      vault[tenant].status = 'ACTIVE_CREDENTIAL';
      vault[tenant].confirmedAt = new Date().toISOString();
      vault[tenant].updatedAt = new Date().toISOString();
      return this.saveRawVault(vault);
    }
    return false;
  }

  /**
   * Purge pending registration if policy or validation permanently rejected it
   */
  purgePendingCredentials(url) {
    const tenant = this.getTenantKey(url);
    const vault = this.loadRawVault();
    if (vault[tenant] && vault[tenant].status === 'PENDING_REGISTRATION') {
      delete vault[tenant];
      return this.saveRawVault(vault);
    }
    return false;
  }

  /**
   * Generate high-entropy policy-compliant password
   */
  generateCompliantPassword(customRequirements = {}) {
    const length = Math.max(14, customRequirements.minLength || 16);
    const uppers = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lowers = 'abcdefghijkmnopqrstuvwxyz';
    const digits = '23456789';
    const specials = '!@#$%&*';

    let pwd = [
      uppers[crypto.randomInt(0, uppers.length)],
      lowers[crypto.randomInt(0, lowers.length)],
      digits[crypto.randomInt(0, digits.length)],
      specials[crypto.randomInt(0, specials.length)]
    ];

    const allChars = uppers + lowers + digits + specials;
    while (pwd.length < length) {
      pwd.push(allChars[crypto.randomInt(0, allChars.length)]);
    }

    // Shuffle
    for (let i = pwd.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      [pwd[i], pwd[j]] = [pwd[j], pwd[i]];
    }

    return pwd.join('');
  }

  /**
   * Compute RFC-6238 6-digit TOTP from base32 secret
   */
  generateTOTP(base32Secret) {
    if (!base32Secret) return null;
    try {
      const base32 = base32Secret.replace(/\s+/g, '').toUpperCase();
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
      let bits = '';
      for (let i = 0; i < base32.length; i++) {
        const val = alphabet.indexOf(base32.charAt(i));
        if (val === -1) continue;
        bits += val.toString(2).padStart(5, '0');
      }

      const bytes = [];
      for (let i = 0; i + 8 <= bits.length; i += 8) {
        bytes.push(parseInt(bits.substr(i, 8), 2));
      }
      const keyBuffer = Buffer.from(bytes);

      const epochSeconds = Math.floor(Date.now() / 1000);
      const timeStep = Math.floor(epochSeconds / 30);
      const timeBuffer = Buffer.alloc(8);
      timeBuffer.writeBigInt64BE(BigInt(timeStep));

      const hmac = crypto.createHmac('sha1', keyBuffer);
      hmac.update(timeBuffer);
      const digest = hmac.digest();

      const offset = digest[digest.length - 1] & 0xf;
      const code = (
        ((digest[offset] & 0x7f) << 24) |
        ((digest[offset + 1] & 0xff) << 16) |
        ((digest[offset + 2] & 0xff) << 8) |
        (digest[offset + 3] & 0xff)
      ) % 1000000;

      return String(code).padStart(6, '0');
    } catch (_) {
      return null;
    }
  }

  /**
   * Export all credentials and TOTP seeds to a portable encrypted backup file.
   * Can be restored on any machine or after Windows reinstall using the user passphrase.
   */
  exportOfflineBackup(passphrase, outputPath) {
    if (!passphrase || passphrase.trim().length < 8) {
      throw new Error('Passphrase must be at least 8 characters long.');
    }
    const rawVault = this.loadRawVault();
    // Decrypt all secrets before packaging into backup payload
    const decryptedPayload = {};
    for (const [tenant, entry] of Object.entries(rawVault)) {
      decryptedPayload[tenant] = {
        tenant: entry.tenant,
        email: entry.email,
        password: entry.passwordEncrypted ? this.decrypt(entry.passwordEncrypted) : '',
        totpSecret: entry.totpSecretEncrypted ? this.decrypt(entry.totpSecretEncrypted) : null,
        status: entry.status,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt
      };
    }

    const salt = crypto.randomBytes(16);
    const backupKey = crypto.pbkdf2Sync(passphrase.trim(), salt, 100000, 32, 'sha256');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', backupKey, iv);
    let ciphertext = cipher.update(JSON.stringify(decryptedPayload, null, 2), 'utf8', 'hex');
    ciphertext += cipher.final('hex');
    const tag = cipher.getAuthTag().toString('hex');

    const envelope = {
      version: 1,
      format: 'LinkdinAutomation-PortableVaultBackup',
      exportedAt: new Date().toISOString(),
      salt: salt.toString('hex'),
      iv: iv.toString('hex'),
      tag: tag,
      data: ciphertext
    };

    const targetFile = outputPath || path.join(LOCAL_SECURE_DIR, 'vault_offline_recovery.enc');
    fs.writeFileSync(targetFile, JSON.stringify(envelope, null, 2), { mode: 0o600 });
    return targetFile;
  }

  /**
   * Import and restore credentials from a portable encrypted backup file.
   */
  importOfflineBackup(passphrase, inputPath) {
    if (!passphrase || passphrase.trim().length < 8) {
      throw new Error('Passphrase must be at least 8 characters long.');
    }
    const targetFile = inputPath || path.join(LOCAL_SECURE_DIR, 'vault_offline_recovery.enc');
    if (!fs.existsSync(targetFile)) {
      throw new Error(`Backup file not found at: ${targetFile}`);
    }

    const envelope = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
    const salt = Buffer.from(envelope.salt, 'hex');
    const iv = Buffer.from(envelope.iv, 'hex');
    const tag = Buffer.from(envelope.tag, 'hex');

    const backupKey = crypto.pbkdf2Sync(passphrase.trim(), salt, 100000, 32, 'sha256');
    const decipher = crypto.createDecipheriv('aes-256-gcm', backupKey, iv);
    decipher.setAuthTag(tag);
    let decrypted = decipher.update(envelope.data, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    const importedPayload = JSON.parse(decrypted);
    const currentVault = this.loadRawVault();

    // Re-encrypt each entry using the current machine/environment key
    let restoredCount = 0;
    for (const [tenant, entry] of Object.entries(importedPayload)) {
      currentVault[tenant] = {
        tenant: entry.tenant,
        email: entry.email,
        passwordEncrypted: entry.password ? this.encrypt(entry.password) : '',
        totpSecretEncrypted: entry.totpSecret ? this.encrypt(entry.totpSecret) : null,
        status: entry.status || 'ACTIVE_CREDENTIAL',
        createdAt: entry.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      restoredCount++;
    }

    this.saveRawVault(currentVault);
    return { restoredCount, totalEntries: Object.keys(currentVault).length };
  }

  /**
   * Platform-specific Credential Accessors (Otta, LinkedIn, Wellfound, YCombinator, Email, Groq)
   */
  getPlatformCredentials(platform) {
    const plat = String(platform || '').toLowerCase().trim();
    const vault = this.loadRawVault();
    const entry = vault[`platform_${plat}`];
    
    // Check .env fallbacks for email & groq
    let email = entry?.email || '';
    let password = entry?.passwordEncrypted ? this.decrypt(entry.passwordEncrypted) : '';
    let apiKey = entry?.apiKeyEncrypted ? this.decrypt(entry.apiKeyEncrypted) : '';
    let extra = entry?.extra || {};

    if (plat === 'email') {
      if (!email && process.env.EMAIL_USER) email = process.env.EMAIL_USER;
      if (!password && process.env.EMAIL_PASS) password = process.env.EMAIL_PASS;
    }
    if (plat === 'groq') {
      if (!apiKey && process.env.GROQ_API_KEY) apiKey = process.env.GROQ_API_KEY;
    }

    if (!entry && !email && !password && !apiKey) return null;

    return {
      platform: plat,
      email,
      password,
      apiKey,
      extra,
      status: entry?.status || (email || apiKey ? 'CONFIGURED' : 'NOT_CONFIGURED'),
      updatedAt: entry?.updatedAt || null
    };
  }

  savePlatformCredentials(platform, { email, password, apiKey, extra = {} }) {
    const plat = String(platform || '').toLowerCase().trim();
    const vault = this.loadRawVault();
    const key = `platform_${plat}`;
    
    const current = vault[key] || {};
    vault[key] = {
      tenant: key,
      platform: plat,
      email: email !== undefined ? email : (current.email || ''),
      passwordEncrypted: password ? this.encrypt(password) : (current.passwordEncrypted || ''),
      apiKeyEncrypted: apiKey ? this.encrypt(apiKey) : (current.apiKeyEncrypted || ''),
      extra: { ...(current.extra || {}), ...extra },
      status: 'CONFIGURED',
      updatedAt: new Date().toISOString()
    };

    return this.saveRawVault(vault);
  }

  getAllPlatformCredentials() {
    const vault = this.loadRawVault();
    const platforms = ['otta', 'linkedin', 'wellfound', 'ycombinator', 'email', 'groq'];
    const result = {};

    for (const plat of platforms) {
      const entry = vault[`platform_${plat}`];
      let configured = Boolean(entry);
      let email = entry?.email || '';
      let hasPassword = Boolean(entry?.passwordEncrypted);
      let hasApiKey = Boolean(entry?.apiKeyEncrypted);
      let extra = entry?.extra || {};
      let updatedAt = entry?.updatedAt || null;

      // Environment overrides/fallbacks
      if (plat === 'email') {
        if (process.env.EMAIL_USER) { email = process.env.EMAIL_USER; configured = true; }
        if (process.env.EMAIL_PASS) { hasPassword = true; configured = true; }
      }
      if (plat === 'groq') {
        if (process.env.GROQ_API_KEY) { hasApiKey = true; configured = true; }
      }

      result[plat] = {
        platform: plat,
        configured,
        email,
        hasPassword,
        hasApiKey,
        extra,
        status: configured ? 'CONFIGURED' : 'NOT_CONFIGURED',
        updatedAt
      };
    }

    return result;
  }

  /**
   * Persist encrypted session cookies for a website domain or platform
   */
  saveSiteCookies(urlOrPlatform, cookies = []) {
    if (!urlOrPlatform || !Array.isArray(cookies) || cookies.length === 0) return false;
    const cleanCookies = cookies
      .filter(c => c && c.name && c.value !== undefined && c.domain)
      .map(c => ({
        name: String(c.name),
        value: String(c.value),
        domain: String(c.domain),
        path: c.path || '/',
        expires: (typeof c.expires === 'number' && Number.isFinite(c.expires) && c.expires > 0) ? c.expires : -1,
        httpOnly: Boolean(c.httpOnly),
        secure: Boolean(c.secure),
        sameSite: ['Strict', 'Lax', 'None'].includes(c.sameSite) ? c.sameSite : 'Lax'
      }));
    if (cleanCookies.length === 0) return false;

    const tenant = this.getTenantKey(urlOrPlatform);
    const key = `cookies_${tenant}`;
    const vault = this.loadRawVault();
    vault[key] = {
      tenant: key,
      domain: tenant,
      cookiesEncrypted: this.encrypt(JSON.stringify(cleanCookies)),
      count: cleanCookies.length,
      updatedAt: new Date().toISOString()
    };
    return this.saveRawVault(vault);
  }

  /**
   * Retrieve decrypted session cookies for a specific website domain or platform
   */
  getSiteCookies(urlOrPlatform) {
    if (!urlOrPlatform) return [];
    const tenant = this.getTenantKey(urlOrPlatform);
    const vault = this.loadRawVault();
    const entry = vault[`cookies_${tenant}`];
    if (!entry || !entry.cookiesEncrypted) return [];
    try {
      const json = this.decrypt(entry.cookiesEncrypted);
      const parsed = json ? JSON.parse(json) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  /**
   * Retrieve all saved site cookies across domains/platforms (deduplicated, newest first)
   */
  getAllSiteCookies() {
    const vault = this.loadRawVault();
    const entries = Object.entries(vault)
      .filter(([key, entry]) => key.startsWith('cookies_') && entry && entry.cookiesEncrypted)
      .sort((a, b) => String(b[1].updatedAt || '').localeCompare(String(a[1].updatedAt || '')));

    const dedup = new Map();
    for (const [, entry] of entries) {
      try {
        const json = this.decrypt(entry.cookiesEncrypted);
        const list = json ? JSON.parse(json) : [];
        if (!Array.isArray(list)) continue;
        for (const c of list) {
          if (!c || !c.name || !c.domain) continue;
          const k = `${c.domain}|${c.path || '/'}|${c.name}`;
          if (!dedup.has(k)) dedup.set(k, c);
        }
      } catch (_) {}
    }
    return Array.from(dedup.values());
  }
}

module.exports = new VaultManager();
