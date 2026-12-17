// Gemini REST 클라이언트 (함수 호출 + JSON 출력). 키는 GEMINI_API_KEY 환경변수에서만 읽고 기록에 남기지 않는다.
export class AiError extends Error {
  constructor(msg, status = 502) { super(msg); this.status = status; }
}

export const DEFAULT_MODEL = 'gemini-3.1-flash-lite';
// 100만 토큰당 달러. 공식 가격이 바뀌면 환경변수로 고친다(PRICE_IN_PER_M / PRICE_OUT_PER_M).
const PRICE_IN = Number(process.env.PRICE_IN_PER_M || 0.1);
const PRICE_OUT = Number(process.env.PRICE_OUT_PER_M || 0.4);
export const costOf = (u) => u ? ((u.promptTokenCount || 0) * PRICE_IN + ((u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0)) * PRICE_OUT) / 1e6 : 0;

export class Gemini {
  constructor({ apiKey = process.env.GEMINI_API_KEY, model = process.env.GEMINI_MODEL || DEFAULT_MODEL, fetchImpl = fetch } = {}) {
    this.apiKey = apiKey;
    this.model = model;
    this.fetch = fetchImpl;
  }
  get ready() { return !!this.apiKey; }

  async #call(body, { model = this.model, timeoutMs = 45000 } = {}) {
    if (!this.apiKey) throw new AiError('AI 키가 없습니다. 서버 환경변수 GEMINI_API_KEY를 넣어 주세요.', 503);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    let res;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await this.fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
      } catch (e) {
        if (attempt === 0) continue;
        throw new AiError(e?.name === 'TimeoutError' ? 'AI 답이 너무 오래 걸립니다.' : 'AI 서버에 연결하지 못했습니다.');
      }
      if ((res.status === 503 || res.status === 500) && attempt === 0) { await new Promise((r) => setTimeout(r, 1500)); continue; }
      break;
    }
    if (res.status === 429) {
      // 분당 한도와 하루 한도를 구분한다 (12/17 평가 뒤 배포본에서 하루 한도인데 "1분 뒤"로 안내한 것을 고침)
      const t = await res.text().catch(() => '');
      const daily = /PerDay/i.test(t);
      throw new AiError(daily ? 'AI 하루 무료 사용량을 다 썼습니다. 내일 다시 시도해 주세요. 판정 표는 코드가 계산해 그대로 정확합니다.' : 'AI 사용량 한도에 걸렸습니다. 1분쯤 뒤 다시 시도해 주세요.', 429);
    }
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new AiError(`AI 서버 오류 (${res.status})${t.includes('API key') ? ': 키를 확인해 주세요' : ''}`);
    }
    const j = await res.json();
    const cand = j?.candidates?.[0];
    return { content: cand?.content || { role: 'model', parts: [] }, finishReason: cand?.finishReason, usage: j.usageMetadata || null, model };
  }

  /** 도구 호출 한 턴. contents는 Gemini 형식 대화. 돌려준 content는 그대로 대화에 붙여야 한다(thoughtSignature 보존). */
  async plan({ system, contents, tools, temperature = 0.2 }) {
    const r = await this.#call({
      systemInstruction: { parts: [{ text: system }] },
      contents,
      tools: [{ functionDeclarations: tools }],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
      generationConfig: { temperature, maxOutputTokens: 1024 },
    });
    const parts = r.content.parts || [];
    return {
      content: r.content,
      calls: parts.filter((p) => p.functionCall).map((p) => ({ id: p.functionCall.id, name: p.functionCall.name, args: p.functionCall.args || {} })),
      text: parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim(),
      usage: r.usage, model: r.model,
    };
  }

  /** JSON 출력 한 번 (Writer·Reviewer) */
  async json({ system, prompt, schema, temperature = 0.3, maxTokens = 2048 }) {
    const r = await this.#call({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature, maxOutputTokens: maxTokens, responseMimeType: 'application/json', responseSchema: schema },
    });
    const text = (r.content.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
    if (!text) throw new AiError(`AI가 빈 답을 보냈습니다 (${r.finishReason || '이유 모름'}).`);
    try { return { data: JSON.parse(text), usage: r.usage, model: r.model }; }
    catch { throw new AiError('AI 답이 정해진 JSON 모양이 아닙니다.'); }
  }
}
