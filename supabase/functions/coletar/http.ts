// fetch com novas tentativas para erro de rede, 429 e 5xx (respeita Retry-After).
export type OpcoesRetry = {
  tentativas?: number;        // total de tentativas (padrão 3)
  esperaBaseMs?: number;      // espera inicial; dobra a cada tentativa (padrão 1000)
  esperaMaxMs?: number;       // teto de espera (padrão 30000)
  timeoutMs?: number;         // tempo máximo de cada chamada (padrão 60000)
  dormir?: (ms: number) => Promise<void>;
  fetch?: typeof fetch;
};

export class ErroHttp extends Error {
  status: number;
  constructor(status: number, mensagem: string) {
    super(mensagem);
    this.status = status;
  }
}

const dormirPadrao = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export async function fetchComRetry(url: string, init: RequestInit, op: OpcoesRetry = {}): Promise<Response> {
  const total = Math.max(1, op.tentativas ?? 3);
  const base = op.esperaBaseMs ?? 1000;
  const teto = op.esperaMaxMs ?? 30000;
  const dormir = op.dormir ?? dormirPadrao;
  const f = op.fetch ?? fetch;
  let ultimoErro: unknown = null;

  for (let t = 1; t <= total; t++) {
    let resp: Response | null = null;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), op.timeoutMs ?? 60000);
      try {
        resp = await f(url, { ...init, signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      ultimoErro = e;               // erro de rede ou timeout
    }

    if (resp) {
      if (resp.ok) return resp;
      const corpo = await resp.text().catch(() => '');
      ultimoErro = new ErroHttp(resp.status, `HTTP ${resp.status}: ${corpo.slice(0, 300)}`);
      if (resp.status !== 429 && resp.status < 500) throw ultimoErro;   // 4xx: não adianta repetir
      if (t < total) {
        const ra = Number(resp.headers.get('retry-after'));
        await dormir(Math.min(teto, Number.isFinite(ra) && ra > 0 ? ra * 1000 : base * 2 ** (t - 1)));
        continue;
      }
    } else if (t < total) {
      await dormir(Math.min(teto, base * 2 ** (t - 1)));
      continue;
    }
  }
  throw ultimoErro instanceof Error ? ultimoErro : new Error(String(ultimoErro));
}
