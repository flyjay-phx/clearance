// MCP stdio 클라이언트: faa-regs 서버를 자식 프로세스로 띄우고 JSON-RPC로 도구를 부른다.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
export const FAA_REGS_SERVER = join(here, '..', 'mcp', 'faa-regs', 'server.js');

export class McpClient {
  constructor({ command = process.execPath, args = [FAA_REGS_SERVER], timeoutMs = 8000 } = {}) {
    this.command = command;
    this.args = args;
    this.timeoutMs = timeoutMs;
    this.seq = 0;
    this.pending = new Map();
    this.ready = null;
  }

  start() {
    if (this.ready) return this.ready;
    this.proc = spawn(this.command, this.args, { stdio: ['pipe', 'pipe', 'inherit'] });
    this.proc.on('exit', () => {
      for (const p of this.pending.values()) p.reject(new Error('MCP 서버가 종료됨'));
      this.pending.clear();
      this.ready = null;
    });
    createInterface({ input: this.proc.stdout }).on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    });
    this.ready = this.#request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'clearance', version: '0.1.0' } })
      .then((r) => { this.#notify('notifications/initialized'); this.serverInfo = r.serverInfo; return r; });
    return this.ready;
  }

  #notify(method, params) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  #request(method, params) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`MCP ${method} 시간 초과`)); }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async listTools() {
    await this.start();
    return (await this.#request('tools/list', {})).tools;
  }

  async callTool(name, args) {
    await this.start();
    const r = await this.#request('tools/call', { name, arguments: args });
    if (r.isError) throw new Error(r.content?.[0]?.text || 'MCP 도구 오류');
    return r.structuredContent ?? JSON.parse(r.content?.[0]?.text || '{}');
  }

  close() {
    this.proc?.kill();
    this.ready = null;
  }
}
