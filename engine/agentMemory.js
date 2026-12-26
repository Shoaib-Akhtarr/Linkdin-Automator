/**
 * Agent Learning & Resolution Memory Store
 * 
 * Provides persistent memory of past obstacles and working fixes.
 * - Caches successful multi-agent resolution plans by domain + error signature.
 * - Allows instant 0ms, 0-token replay of proven solutions.
 * - Learns from new Groq-discovered fixes and reinforces successful patterns.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MEMORY_FILE = path.join(__dirname, '..', 'data', 'agent_memory.json');

class AgentMemory {
  constructor() {
    this.memory = this.loadMemory();
  }

  loadMemory() {
    try {
      if (fs.existsSync(MEMORY_FILE)) {
        const raw = fs.readFileSync(MEMORY_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      }
    } catch (err) {
      console.warn('[AgentMemory] Could not load memory file, initializing fresh:', err.message);
    }
    return {
      version: '1.0',
      lastUpdated: new Date().toISOString(),
      resolutions: {}
    };
  }

  saveMemory() {
    try {
      this.memory.lastUpdated = new Date().toISOString();
      const dir = path.dirname(MEMORY_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(MEMORY_FILE, JSON.stringify(this.memory, null, 2), 'utf8');
    } catch (err) {
      console.warn('[AgentMemory] Could not persist memory file:', err.message);
    }
  }

  /**
   * Generates a normalized signature key for an obstacle on a domain
   */
  generateSignature(domain = '', errorType = '', contextSnippet = '') {
    const cleanDomain = String(domain || 'generic').toLowerCase().replace(/^www\./, '').trim();
    const cleanError = String(errorType || 'unknown_error').toLowerCase().replace(/\s+/g, '_').slice(0, 50);
    return `${cleanDomain}::${cleanError}`;
  }

  /**
   * Query memory for a verified resolution plan
   * Returns plan array if successCount > failureCount, otherwise null
   */
  getKnownSolution(domain, errorType, contextSnippet = '') {
    const sig = this.generateSignature(domain, errorType, contextSnippet);
    const entry = this.memory.resolutions[sig];

    if (entry && Array.isArray(entry.solutionPlan) && entry.solutionPlan.length > 0) {
      const netSuccess = (entry.successCount || 0) - (entry.failureCount || 0);
      if (netSuccess > 0) {
        console.log(`🧠 [AgentMemory] Hit! Recalled verified resolution plan for "${sig}" (Score: +${netSuccess})`);
        return {
          signature: sig,
          strategy: entry.strategy || 'Replayed from verified agent memory',
          plan: entry.solutionPlan,
          proven: true,
          successCount: entry.successCount
        };
      }
    }
    return null;
  }

  /**
   * Record a successful resolution plan into persistent memory
   */
  recordSuccess(domain, errorType, solutionPlan, strategy = '') {
    if (!Array.isArray(solutionPlan) || solutionPlan.length === 0) return;

    const sig = this.generateSignature(domain, errorType);
    const existing = this.memory.resolutions[sig] || {
      signature: sig,
      domain: String(domain || '').toLowerCase().replace(/^www\./, ''),
      errorType: String(errorType || '').toUpperCase(),
      successCount: 0,
      failureCount: 0,
      firstDiscoveredAt: new Date().toISOString()
    };

    existing.solutionPlan = solutionPlan;
    existing.strategy = strategy || existing.strategy || 'Multi-agent AI verified resolution';
    existing.successCount = (existing.successCount || 0) + 1;
    existing.lastResolvedAt = new Date().toISOString();

    this.memory.resolutions[sig] = existing;
    this.saveMemory();
    console.log(`💾 [AgentMemory] Learned & persisted new fix for "${sig}" (Total successes: ${existing.successCount})`);
  }

  /**
   * Record a failed resolution attempt to downgrade unhelpful plans
   */
  recordFailure(domain, errorType) {
    const sig = this.generateSignature(domain, errorType);
    const existing = this.memory.resolutions[sig];
    if (existing) {
      existing.failureCount = (existing.failureCount || 0) + 1;
      this.saveMemory();
      console.log(`⚠️ [AgentMemory] Downgraded plan for "${sig}" (Failures: ${existing.failureCount})`);
    }
  }

  /**
   * Get all learned signatures and their stats
   */
  getStats() {
    const total = Object.keys(this.memory.resolutions || {}).length;
    let successfulFixes = 0;
    for (const key of Object.keys(this.memory.resolutions)) {
      successfulFixes += this.memory.resolutions[key].successCount || 0;
    }
    return {
      totalSignaturesLearned: total,
      totalSuccessfulReplays: successfulFixes,
      lastUpdated: this.memory.lastUpdated
    };
  }
}

module.exports = new AgentMemory();
