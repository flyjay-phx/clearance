// aviationweather.gov Data API (공개, 키 없음). 재시도·캐시·녹화(평가 재현용)를 여기서 한다.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

const BASE = 'https://aviationweather.gov/api/data';
const UA = 'clearance (student project)';

export class InputError extends Error {}

export function cleanIcao(s) {
  const v = String(s || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]{3}$/.test(v)) throw new InputError(`공항 코드 "${s}"가 올바르지 않습니다. KDVT처럼 4글자로 넣어 주세요.`);
  return v;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * mode: 'live'(기본) | 'record'(받으면서 파일에 저장) | 'replay'(파일에서만 읽음, 평가용)
 */
export class WxService {
  constructor({ fetchImpl = fetch, ttlMs = 5 * 60e3, mode = 'live', fixtureFile = null, retryDelays = [1000, 3000] } = {}) {
    this.fetch = fetchImpl;
    this.ttl = ttlMs;
    this.cache = new Map();
    this.mode = mode;
    this.fixtureFile = fixtureFile;
    this.retryDelays = retryDelays;
    this.tape = fixtureFile && existsSync(fixtureFile) ? JSON.parse(readFileSync(fixtureFile, 'utf8')) : {};
    this.log = []; // 이번 실행에서 부른 주소와 결과(재시도 포함) — 실행 기록에 붙인다
  }

  async getJson(path) {
    if (this.mode === 'replay') {
      if (!(path in this.tape)) throw new Error(`녹화본에 없는 요청: ${path}`);
      return this.tape[path];
    }
    const ttl = path.startsWith('/airport') ? 24 * 3600e3 : this.ttl;
    const hit = this.cache.get(path);
    if (hit && Date.now() - hit.t < ttl) return hit.v;
    let lastErr;
    for (let i = 0; i <= this.retryDelays.length; i++) {
      try {
        const res = await this.fetch(BASE + path, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
        if (res.status === 204) return this.#keep(path, []);
        if (res.status >= 500 || res.status === 429) throw new Error(`기상 서버 응답 ${res.status}`);
        if (!res.ok) throw Object.assign(new Error(`기상 서버 응답 ${res.status}`), { fatal: true });
        const v = await res.json();
        if (i > 0) this.log.push({ path, retries: i });
        return this.#keep(path, v);
      } catch (e) {
        lastErr = e;
        if (e.fatal || i === this.retryDelays.length) break;
        await sleep(this.retryDelays[i]);
      }
    }
    this.log.push({ path, error: lastErr?.message });
    throw lastErr;
  }

  #keep(path, v) {
    this.cache.set(path, { t: Date.now(), v });
    if (this.mode === 'record' && this.fixtureFile) {
      this.tape[path] = v;
      mkdirSync(dirname(this.fixtureFile), { recursive: true });
      writeFileSync(this.fixtureFile, JSON.stringify(this.tape));
    }
    return v;
  }

  metars(ids) { return this.getJson(`/metar?ids=${ids.join(',')}&format=json`); }
  tafs(ids) { return this.getJson(`/taf?ids=${ids.join(',')}&format=json`); }
  airports(ids) { return this.getJson(`/airport?ids=${ids.join(',')}&format=json`); }
  // 사각형 범위 (minLat,minLon,maxLat,maxLon)
  // metar·airport의 bbox 검색은 일부만 돌려줘서(12/17 확인) 관측소 목록을 먼저 받고 코드로 다시 조회한다
  stationsInBox(b) { return this.getJson(`/stationinfo?bbox=${fmtBox(b)}&format=json`); }
  tafsInBox(b) { return this.getJson(`/taf?bbox=${fmtBox(b)}&format=json`); }
  sigmets() { return this.getJson('/airsigmet?format=json'); }
  gairmets() { return this.getJson('/gairmet?format=json'); }
  pireps(b) { return this.getJson(`/pirep?bbox=${fmtBox(b)}&age=3&format=json`); }
}

function fmtBox(b) {
  const r = (x) => Math.round(x * 100) / 100;
  return [r(b.minLat), r(b.minLon), r(b.maxLat), r(b.maxLon)].join(',');
}
