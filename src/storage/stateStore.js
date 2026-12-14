import fs from "node:fs";
import path from "node:path";

/**
 * Atomic JSON-WAL state store for OrbitGuard-402.
 * Persists rolling spend history, seen nonces, multi-agent sessions,
 * human-in-the-loop approval tickets, receipts, and firewall audit entries
 * across process restarts without native binary dependencies.
 */
export class OrbitGuardStateStore {
  constructor(filePath = null) {
    this.filePath = filePath;
    this.data = this._defaultState();
    if (this.filePath) {
      this.load();
    }
  }

  _defaultState() {
    return {
      version: 2,
      updatedAt: new Date().toISOString(),
      spendEvents: [],
      seenNonces: [],
      sessions: {},
      approvals: [],
      receipts: [],
      auditLog: [],
    };
  }

  load() {
    if (!this.filePath || !fs.existsSync(this.filePath)) {
      return this.data;
    }
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      this.data = {
        ...this._defaultState(),
        ...parsed,
      };
    } catch {
      this.data = this._defaultState();
    }
    return this.data;
  }

  save() {
    if (!this.filePath) return;
    this.data.updatedAt = new Date().toISOString();
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), "utf8");
    fs.renameSync(tmpPath, this.filePath);
  }

  getSection(key) {
    return this.data[key];
  }

  setSection(key, value) {
    this.data[key] = value;
    this.save();
  }
}
