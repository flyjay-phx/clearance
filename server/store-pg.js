// Supabase(Postgres) 저장소. FileStore와 같은 동기 메서드를 쓰도록
// 시작할 때 표 전체를 메모리로 읽고, 저장은 메모리에 바로 반영한 뒤 DB에 순서대로 쓴다(write-through).
// 서버는 한 대(Render 무료)만 돌기 때문에 메모리가 기준이 되어도 어긋나지 않는다.
// 표 이름은 다른 과제와 같은 DB를 쓰므로 cl_ 접두사.

export const SCHEMA = `
create table if not exists cl_runs (
  id text primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create table if not exists cl_briefs (
  id text primary key,
  token text unique,
  created_at timestamptz not null default now(),
  data jsonb not null
);
create table if not exists cl_profiles (
  pilot_id text primary key,
  updated_at timestamptz not null default now(),
  data jsonb not null
);`;

const SQL = {
  runs: 'insert into cl_runs (id, created_at, updated_at, data) values ($1, $2, now(), $3) on conflict (id) do update set data = excluded.data, updated_at = now()',
  briefs: 'insert into cl_briefs (id, token, created_at, data) values ($1, $2, $3, $4) on conflict (id) do update set data = excluded.data, token = excluded.token',
  profiles: 'insert into cl_profiles (pilot_id, updated_at, data) values ($1, now(), $2) on conflict (pilot_id) do update set data = excluded.data, updated_at = now()',
};

export class PgStore {
  // pool: pg.Pool과 같은 query(text, params) 를 가진 객체 (테스트는 pg-mem)
  constructor(pool, { log = console } = {}) {
    this.pool = pool;
    this.log = log;
    this.runs = new Map();
    this.briefs = new Map();
    this.profiles = new Map();
    this.chain = new Map(); // key → 마지막 쓰기 Promise (같은 행은 순서대로)
    this.failures = 0;
  }

  static async open(urlOrPool, opts) {
    let pool = urlOrPool;
    if (typeof urlOrPool === 'string') {
      const pg = (await import('pg')).default;
      pool = new pg.Pool({ connectionString: urlOrPool, ssl: { rejectUnauthorized: false }, max: 3 });
    }
    const s = new PgStore(pool, opts);
    await s.load();
    return s;
  }

  async load() {
    await this.pool.query(SCHEMA);
    for (const r of (await this.pool.query('select data from cl_runs')).rows) this.runs.set(r.data.id, r.data);
    for (const r of (await this.pool.query('select data from cl_briefs')).rows) this.briefs.set(r.data.id, r.data);
    for (const r of (await this.pool.query('select data from cl_profiles')).rows) this.profiles.set(r.data.pilotId, r.data);
  }

  #persist(kind, key, params) {
    const k = `${kind}/${key}`;
    const prev = this.chain.get(k) || Promise.resolve();
    const next = prev.then(() => this.pool.query(SQL[kind], params)).catch((e) => {
      this.failures++;
      this.log.error?.(`[db] ${kind} ${key} 저장 실패: ${e.message}`);
    });
    this.chain.set(k, next);
    next.then(() => { if (this.chain.get(k) === next) this.chain.delete(k); });
  }

  // 테스트·종료 시: 밀린 쓰기를 모두 기다린다
  async flush() { await Promise.all([...this.chain.values()]); }

  getRun(id) { return this.runs.get(id) || null; }
  saveRun(run) {
    run.updatedAt = new Date().toISOString();
    this.runs.set(run.id, run);
    this.#persist('runs', run.id, [run.id, run.createdAt || new Date().toISOString(), JSON.stringify(run)]);
    return run;
  }
  listRuns(limit = 50) {
    return [...this.runs.values()].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, limit);
  }
  getBrief(id) { return this.briefs.get(id) || null; }
  saveBrief(b) {
    this.briefs.set(b.id, b);
    this.#persist('briefs', b.id, [b.id, b.sign?.token || null, b.createdAt || new Date().toISOString(), JSON.stringify(b)]);
    return b;
  }
  findBriefByToken(token) {
    for (const b of this.briefs.values()) if (b.sign?.token === token) return b;
    return null;
  }
  getProfile(pilotId) { return this.profiles.get(pilotId) || null; }
  saveProfile(p) {
    this.profiles.set(p.pilotId, p);
    this.#persist('profiles', p.pilotId, [p.pilotId, JSON.stringify(p)]);
    return p;
  }
}
