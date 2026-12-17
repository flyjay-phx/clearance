// 저장소: runs · steps · approvals · briefs · profiles (PRD 5-2).
// 기본은 JSON 파일(로컬·Render 디스크 없이도 동작), SUPABASE_URL이 있으면 Supabase로 바꿔 끼울 수 있게 같은 메서드만 쓴다.
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const newId = (p) => `${p}_${randomBytes(6).toString('base64url')}`;

export class FileStore {
  constructor(dir) {
    this.dir = dir;
    for (const sub of ['runs', 'briefs', 'profiles']) mkdirSync(join(dir, sub), { recursive: true });
    this.mem = new Map();
  }
  #path(kind, id) {
    if (!/^[\w-]+$/.test(id)) throw new Error('잘못된 id');
    return join(this.dir, kind, `${id}.json`);
  }
  #read(kind, id) {
    const key = `${kind}/${id}`;
    if (this.mem.has(key)) return this.mem.get(key);
    const p = this.#path(kind, id);
    if (!existsSync(p)) return null;
    const v = JSON.parse(readFileSync(p, 'utf8'));
    this.mem.set(key, v);
    return v;
  }
  #write(kind, id, v) {
    this.mem.set(`${kind}/${id}`, v);
    const p = this.#path(kind, id);
    writeFileSync(p + '.tmp', JSON.stringify(v));
    renameSync(p + '.tmp', p); // 쓰다가 꺼져도 파일이 깨지지 않게
  }

  getRun(id) { return this.#read('runs', id); }
  saveRun(run) { run.updatedAt = new Date().toISOString(); this.#write('runs', run.id, run); return run; }
  listRuns(limit = 50) {
    return readdirSync(join(this.dir, 'runs')).filter((f) => f.endsWith('.json')).map((f) => this.#read('runs', f.slice(0, -5)))
      .filter(Boolean).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, limit);
  }
  getBrief(id) { return this.#read('briefs', id); }
  saveBrief(b) { this.#write('briefs', b.id, b); return b; }
  findBriefByToken(token) {
    for (const f of readdirSync(join(this.dir, 'briefs'))) {
      if (!f.endsWith('.json')) continue;
      const b = this.#read('briefs', f.slice(0, -5));
      if (b?.sign?.token === token) return b;
    }
    return null;
  }
  getProfile(pilotId) { return this.#read('profiles', pilotId); }
  saveProfile(p) { this.#write('profiles', p.pilotId, p); return p; }
}
