// Provedores de busca e de extração.
//
// Estratégias (configuracoes.coleta_ia.busca):
//   gemini_grounding  → Gemini com Google Search embutido (busca + leitura numa chamada)
//   claude_web_search → Claude com a ferramenta web search (busca + leitura numa chamada)
//   serper | brave | tavily | exa → buscador separado + modelo extrator
//                       (configuracoes.coleta_ia.modelo: claude-* ou gemini-*)
//
// PONTOS DE EXTENSÃO: brave, tavily e exa estão declarados mas ainda não implementados
// (dão erro claro). Para implementar um, escreva uma função no formato de `serper()`
// (recebe a consulta e devolve [{titulo, url, trecho, data}]) e registre em BUSCADORES.
// O preço de cada um já está em configuracoes.precos_ia.busca.
import type { Buscador, Contexto, Estrategia, Extrator, Indicador, ResultadoBusca, RespostaTema } from './tipos.ts';
import { consultaBusca, extrairJson as extrairDoTexto, montarPedido, SISTEMA } from './prompt.ts';
import { fetchComRetry, type OpcoesRetry } from './http.ts';

// Cliente da Anthropic (SDK oficial). Tipado de forma solta para os testes usarem um falso.
// deno-lint-ignore no-explicit-any
export type ClienteAnthropic = { messages: { create(p: any): Promise<any> }; beta: { messages: { create(p: any): Promise<any> } } };

export type Chaves = {
  ANTHROPIC_API_KEY?: string;
  GEMINI_API_KEY?: string;
  SERPER_API_KEY?: string;
  BRAVE_API_KEY?: string;
  TAVILY_API_KEY?: string;
  EXA_API_KEY?: string;
};

export type Dependencias = {
  chaves: Chaves;
  anthropic?: ClienteAnthropic;     // criado no index.ts com o SDK oficial
  retry?: OpcoesRetry;              // fetch e espera (os testes trocam)
  hoje?: () => Date;
  resultadosPorBusca?: number;
  claudeWebSearchVersao?: string;   // força a versão da ferramenta web search
};

function exigir(valor: string | undefined, nome: string): string {
  if (!valor) throw new Error(`secret ${nome} não configurado (Supabase → Edge Functions → Secrets)`);
  return valor;
}

// ---------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------
// Fallback do lado do servidor quando o modelo recusa (só nos modelos que aceitam)
function usaFallback(modelo: string): boolean {
  return /^claude-(sonnet-5-5|opus-5-5|opus-5$|fable-5)/.test(modelo);
}

// Versão da ferramenta web search: a de filtragem dinâmica (20260209) nos modelos
// que a aceitam; a básica (20250305) nos demais (ex.: Haiku).
export function versaoWebSearch(modelo: string, forcada?: string): string {
  if (forcada) return forcada;
  return /^claude-(sonnet-5|sonnet-4-6|opus-|fable-|mythos-)/.test(modelo) ? 'web_search_20260209' : 'web_search_20250305';
}

// deno-lint-ignore no-explicit-any
async function chamarClaude(cli: ClienteAnthropic, params: any): Promise<any> {
  if (usaFallback(params.model)) {
    return cli.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
  }
  return cli.messages.create(params);
}

// deno-lint-ignore no-explicit-any
function textoDaResposta(msg: any): string {
  return (msg?.content ?? []).filter((b: { type: string }) => b.type === 'text').map((b: { text: string }) => b.text).join('\n');
}

// deno-lint-ignore no-explicit-any
function conferirParada(msg: any) {
  if (msg?.stop_reason === 'refusal') {
    throw new Error(`o modelo recusou o pedido (${msg?.stop_details?.category ?? 'sem categoria'})`);
  }
}

export function extratorClaude(modelo: string, d: Dependencias): Extrator {
  const cli = d.anthropic;
  if (!cli) throw new Error('cliente da Anthropic ausente (secret ANTHROPIC_API_KEY)');
  return {
    modelo,
    async extrair(sistema, usuario) {
      const msg = await chamarClaude(cli, {
        model: modelo, max_tokens: 16000, system: sistema,
        output_config: { effort: 'low' },
        messages: [{ role: 'user', content: usuario }],
      });
      conferirParada(msg);
      return {
        texto: textoDaResposta(msg),
        tokens_entrada: msg.usage?.input_tokens ?? 0,
        tokens_saida: msg.usage?.output_tokens ?? 0,
      };
    },
  };
}

export function estrategiaClaudeWebSearch(modelo: string, d: Dependencias): Estrategia {
  const cli = d.anthropic;
  if (!cli) throw new Error('cliente da Anthropic ausente (secret ANTHROPIC_API_KEY)');
  const hoje = d.hoje ?? (() => new Date());
  return {
    busca: 'claude_web_search',
    modelo,
    async coletarTema(ctx: Contexto, inds: Indicador[], maxBuscas: number): Promise<RespostaTema> {
      // deno-lint-ignore no-explicit-any
      const mensagens: any[] = [{ role: 'user', content: montarPedido(ctx, inds, hoje()) }];
      const uso = { buscas: 0, tokens_entrada: 0, tokens_saida: 0 };
      // deno-lint-ignore no-explicit-any
      let msg: any = null;
      // pause_turn: o servidor parou o laço de busca; reenviar para continuar (até 3 vezes)
      for (let volta = 0; volta < 4; volta++) {
        msg = await chamarClaude(cli, {
          model: modelo, max_tokens: 16000, system: SISTEMA,
          output_config: { effort: 'low' },
          tools: [{
            type: versaoWebSearch(modelo, d.claudeWebSearchVersao), name: 'web_search',
            max_uses: Math.max(1, maxBuscas),
            user_location: { type: 'approximate', country: 'BR', timezone: 'America/Sao_Paulo' },
          }],
          messages: mensagens,
        });
        uso.buscas += msg.usage?.server_tool_use?.web_search_requests ?? 0;
        uso.tokens_entrada += (msg.usage?.input_tokens ?? 0) + (msg.usage?.cache_read_input_tokens ?? 0)
                            + (msg.usage?.cache_creation_input_tokens ?? 0);
        uso.tokens_saida += msg.usage?.output_tokens ?? 0;
        if (msg.stop_reason !== 'pause_turn') break;
        mensagens.push({ role: 'assistant', content: msg.content });
      }
      conferirParada(msg);
      const texto = textoDaResposta(msg);
      return { itens: extrairDoTexto(texto), uso, texto_bruto: texto };
    },
  };
}

// ---------------------------------------------------------------------
// Gemini (Google AI Studio — generativelanguage.googleapis.com)
// ---------------------------------------------------------------------
const GEMINI_URL = (modelo: string) => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent`;

// deno-lint-ignore no-explicit-any
async function chamarGemini(modelo: string, chave: string, corpo: any, d: Dependencias): Promise<any> {
  const resp = await fetchComRetry(GEMINI_URL(modelo), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': chave },
    body: JSON.stringify(corpo),
  }, d.retry);
  return await resp.json();
}

// deno-lint-ignore no-explicit-any
function usoGemini(r: any) {
  const u = r?.usageMetadata ?? {};
  return {
    tokens_entrada: (u.promptTokenCount ?? 0) + (u.toolUsePromptTokenCount ?? 0),
    tokens_saida: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
  };
}

// deno-lint-ignore no-explicit-any
function textoGemini(r: any): string {
  const c = r?.candidates?.[0];
  if (!c) throw new Error(`Gemini sem resposta (${r?.promptFeedback?.blockReason ?? 'motivo desconhecido'})`);
  return (c.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('');
}

export function extratorGemini(modelo: string, d: Dependencias): Extrator {
  const chave = exigir(d.chaves.GEMINI_API_KEY, 'GEMINI_API_KEY');
  return {
    modelo,
    async extrair(sistema, usuario) {
      const r = await chamarGemini(modelo, chave, {
        systemInstruction: { parts: [{ text: sistema }] },
        contents: [{ role: 'user', parts: [{ text: usuario }] }],
        generationConfig: { responseMimeType: 'application/json' },
      }, d);
      return { texto: textoGemini(r), ...usoGemini(r) };
    },
  };
}

export function estrategiaGeminiGrounding(modelo: string, d: Dependencias): Estrategia {
  const chave = exigir(d.chaves.GEMINI_API_KEY, 'GEMINI_API_KEY');
  const hoje = d.hoje ?? (() => new Date());
  return {
    busca: 'gemini_grounding',
    modelo,
    async coletarTema(ctx, inds, _maxBuscas) {
      // O Gemini decide quantas consultas faz; contamos as que ele informa.
      const r = await chamarGemini(modelo, chave, {
        systemInstruction: { parts: [{ text: SISTEMA }] },
        contents: [{ role: 'user', parts: [{ text: montarPedido(ctx, inds, hoje()) }] }],
        tools: [{ google_search: {} }],
      }, d);
      const texto = textoGemini(r);
      const meta = r?.candidates?.[0]?.groundingMetadata;
      const buscas = Array.isArray(meta?.webSearchQueries) ? meta.webSearchQueries.length : (meta ? 1 : 0);
      return { itens: extrairDoTexto(texto), uso: { buscas, ...usoGemini(r) }, texto_bruto: texto };
    },
  };
}

// ---------------------------------------------------------------------
// Buscadores separados
// ---------------------------------------------------------------------
export function buscadorSerper(d: Dependencias): Buscador {
  const chave = exigir(d.chaves.SERPER_API_KEY, 'SERPER_API_KEY');
  return {
    nome: 'serper',
    async buscar(consulta, quantidade) {
      const resp = await fetchComRetry('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-KEY': chave },
        body: JSON.stringify({ q: consulta, gl: 'br', hl: 'pt-br', num: quantidade }),
      }, d.retry);
      const j = await resp.json();
      return (j.organic ?? []).slice(0, quantidade).map((o: { title?: string; link?: string; snippet?: string; date?: string }) => ({
        titulo: o.title ?? '', url: o.link ?? '', trecho: o.snippet ?? '', data: o.date ?? null,
      })).filter((r: ResultadoBusca) => /^https?:\/\//.test(r.url));
    },
  };
}

function naoImplementado(nome: string): Buscador {
  return {
    nome,
    buscar() {
      return Promise.reject(new Error(`o provedor de busca "${nome}" ainda não foi implementado — veja o comentário no topo de provedores.ts`));
    },
  };
}

const BUSCADORES: Record<string, (d: Dependencias) => Buscador> = {
  serper: buscadorSerper,
  brave: () => naoImplementado('brave'),
  tavily: () => naoImplementado('tavily'),
  exa: () => naoImplementado('exa'),
};

export function criarExtrator(modelo: string, d: Dependencias): Extrator {
  if (modelo.startsWith('claude-')) return extratorClaude(modelo, d);
  if (modelo.startsWith('gemini-')) return extratorGemini(modelo, d);
  throw new Error(`modelo "${modelo}" não suportado (use claude-* ou gemini-*)`);
}

// Buscador + extrator: uma busca por tema, o extrator lê os resultados
export function estrategiaBuscaExtracao(buscador: Buscador, extrator: Extrator, d: Dependencias): Estrategia {
  const hoje = d.hoje ?? (() => new Date());
  return {
    busca: buscador.nome,
    modelo: extrator.modelo,
    async coletarTema(ctx, inds, maxBuscas) {
      if (maxBuscas < 1) return { itens: [], uso: { buscas: 0, tokens_entrada: 0, tokens_saida: 0 } };
      const tema = inds[0]?.tema || inds[0]?.nome || '';
      const resultados = await buscador.buscar(consultaBusca(ctx, tema, hoje().getFullYear()), d.resultadosPorBusca ?? 6);
      const r = await extrator.extrair(SISTEMA, montarPedido(ctx, inds, hoje(), resultados));
      return {
        itens: extrairDoTexto(r.texto),
        uso: { buscas: 1, tokens_entrada: r.tokens_entrada, tokens_saida: r.tokens_saida },
        texto_bruto: r.texto,
      };
    },
  };
}

export function criarEstrategia(busca: string, modelo: string, d: Dependencias): Estrategia {
  if (busca === 'gemini_grounding') {
    if (!modelo.startsWith('gemini-')) throw new Error('gemini_grounding precisa de um modelo gemini-*');
    return estrategiaGeminiGrounding(modelo, d);
  }
  if (busca === 'claude_web_search') {
    if (!modelo.startsWith('claude-')) throw new Error('claude_web_search precisa de um modelo claude-*');
    return estrategiaClaudeWebSearch(modelo, d);
  }
  const fabrica = BUSCADORES[busca];
  if (!fabrica) throw new Error(`provedor de busca "${busca}" desconhecido`);
  return estrategiaBuscaExtracao(fabrica(d), criarExtrator(modelo, d), d);
}
