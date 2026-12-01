// Testes da Edge Function "coletar" com respostas SIMULADAS (nenhum provedor pago é chamado).
// Rodar (Node 23.6+ lê TypeScript direto):
//   node --test supabase/functions/coletar/testes/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dataIso, extrairJson, normalizarItens, numeroBr, agruparPorTema, montarPedido } from '../prompt.ts';
import { calcularCusto, precoFaltando } from '../custo.ts';
import { fetchComRetry, ErroHttp } from '../http.ts';
import { criarEstrategia, versaoWebSearch, type ClienteAnthropic, type Dependencias } from '../provedores.ts';
import { coletarCidade, processarFila, processarPiloto } from '../nucleo.ts';
import type { Banco, ConfigBanco, Contexto, Estrategia, Indicador, Uso } from '../tipos.ts';

// ---------------------------------------------------------------- dados
const ind = (chave: string, tema: string, tipo: Indicador['tipo'] = 'moeda'): Indicador => ({
  chave, nome: chave, unidade: tipo === 'moeda' ? 'R$' : 'Texto', tipo, instrucao: null, fonte_sugerida: null,
  faixa_min: null, faixa_max: null, tema, valor_atual: null, fonte_gratuita: false,
});
const CTX: Contexto = {
  municipio: { id: 3525904, nome: 'Jundiaí', uf: 'SP', estado: 'São Paulo', populacao: 450000, capital: false },
  grupo: { id: 5, chave: 'mensal', nome: 'Custos mensais', limite_gasto_usd: 1, limite_variacao_pct: 15 },
  indicadores: [
    ind('cCasa2', 'aluguel'), ind('cApto2', 'aluguel'),
    ind('cAgua', 'contas'), ind('cEnergia', 'contas'),
    ind('cGas', 'combustivel'), ind('cCesta', 'cesta'),
  ],
};
const PRECOS = {
  busca: { claude_web_search: { usd_por_mil: 10, gratis_mes: 0 }, serper: { usd_por_mil: 1, gratis_mes: 100 }, gemini_grounding: { usd_por_mil: 35, gratis_mes: 0 } },
  modelos: { 'claude-haiku-5-5': { entrada_usd_por_milhao: 0.1, saida_usd_por_milhao: 0.5 }, 'gemini-2.5-flash': { entrada_usd_por_milhao: 0.3, saida_usd_por_milhao: 2.5 } },
};
const semEspera = { dormir: async () => {}, esperaBaseMs: 1 };

function respostaJson(corpo: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

// ---------------------------------------------------------------- prompt / leitura
test('extrairJson aceita cerca de código e texto em volta', () => {
  assert.deepEqual(extrairJson('Aqui está:\n```json\n{"itens":[{"chave":"a"}]}\n```'), [{ chave: 'a' }]);
  assert.deepEqual(extrairJson('blá {"itens":[{"chave":"b"}]} fim'), [{ chave: 'b' }]);
  assert.deepEqual(extrairJson('sem json'), []);
  assert.deepEqual(extrairJson('{quebrado'), []);
});

test('numeroBr e dataIso convertem formatos brasileiros', () => {
  assert.equal(numeroBr('R$ 2.350,50'), 2350.5);
  assert.equal(numeroBr('6,45'), 6.45);
  assert.equal(numeroBr('1,234,567'), 1234567);
  assert.equal(numeroBr('2.500'), 2500);
  assert.equal(numeroBr('12%'), 12);
  assert.equal(numeroBr(1865), 1865);
  assert.equal(numeroBr('n/d'), null);
  assert.equal(dataIso('10/2026'), '2026-10');
  assert.equal(dataIso('15/10/2026'), '2026-10-15');
  assert.equal(dataIso('2026-10-01T12:00:00Z'), '2026-10-01');
  assert.equal(dataIso('2025'), '2025-01');
});

test('normalizarItens: só chaves pedidas, tipos certos e ausentes', () => {
  const inds = [ind('cApto2', 'aluguel'), ind('atracoes', 'tur', 'texto'), ind('cCasa2', 'aluguel')];
  const r = normalizarItens([
    { chave: 'cApto2', valor_num: 'R$ 2.500,00', fonte_url: 'https://a.com', confianca: 90 },
    { chave: 'atracoes', valor_texto: ' Serra do Japi ', valor_num: null },
    { chave: 'cCasa2', valor_num: null, valor_texto: null },
    { chave: 'intrusa', valor_num: 1 },
  ], inds);
  assert.equal(r.itens.length, 2);
  assert.equal(r.itens[0].valor_num, 2500);
  assert.equal(r.itens[0].confianca, 0.9);
  assert.equal(r.itens[1].valor_texto, 'Serra do Japi');
  assert.deepEqual(r.ausentes, ['cCasa2']);
});

test('agruparPorTema junta indicadores da mesma busca', () => {
  const g = agruparPorTema(CTX.indicadores);
  assert.deepEqual(g.map(([t, i]) => [t, i.length]), [['aluguel', 2], ['contas', 2], ['combustivel', 1], ['cesta', 1]]);
});

test('montarPedido com resultados de busca lista as URLs', () => {
  const p = montarPedido(CTX, CTX.indicadores.slice(0, 2), new Date('2026-11-26'), [{ titulo: 'Zap', url: 'https://zap.com', trecho: 'R$ 2.500' }]);
  assert.match(p, /Jundiaí, São Paulo \(SP\)/);
  assert.match(p, /URL: https:\/\/zap\.com/);
  assert.match(p, /chave "cApto2"/);
});

// ---------------------------------------------------------------- custo
test('calcularCusto: buscas, tokens e cota grátis do mês', () => {
  const uso: Uso = { buscas: 10, tokens_entrada: 1_000_000, tokens_saida: 100_000 };
  // 10 buscas × 10/1000 + 1M × 0,10/1M + 100k × 0,50/1M = 0,10 + 0,10 + 0,05
  assert.equal(calcularCusto(uso, 'claude_web_search', 'claude-haiku-5-5', PRECOS), 0.25);
  // serper: 100 grátis no mês; já usou 95 → 5 grátis, 5 cobradas a 1/1000
  assert.equal(calcularCusto({ buscas: 10, tokens_entrada: 0, tokens_saida: 0 }, 'serper', 'claude-haiku-5-5', PRECOS, 95), 0.005);
  assert.match(precoFaltando(PRECOS, 'serper', 'claude-sonnet-5-5') ?? '', /modelo "claude-sonnet-5-5"/);
  assert.equal(precoFaltando(PRECOS, 'serper', 'claude-haiku-5-5'), null);
});

// ---------------------------------------------------------------- http
test('fetchComRetry repete 429 (Retry-After) e erro de rede; não repete 400', async () => {
  let n = 0;
  const esperas: number[] = [];
  const f = async () => {
    n++;
    if (n === 1) throw new TypeError('falha de rede');
    if (n === 2) return new Response('devagar', { status: 429, headers: { 'retry-after': '2' } });
    return new Response('ok');
  };
  const r = await fetchComRetry('https://x', {}, { fetch: f as typeof fetch, dormir: async ms => { esperas.push(ms); }, tentativas: 3 });
  assert.equal(await r.text(), 'ok');
  assert.deepEqual(esperas, [1000, 2000]);

  let m = 0;
  const f400 = async () => { m++; return new Response('ruim', { status: 400 }); };
  await assert.rejects(fetchComRetry('https://x', {}, { fetch: f400 as typeof fetch, ...semEspera }), (e: unknown) => e instanceof ErroHttp && e.status === 400);
  assert.equal(m, 1);
});

// ---------------------------------------------------------------- provedores
test('Serper + Claude: busca no Brasil e extrai JSON', async () => {
  const chamadas: { url: string; corpo: unknown; chave: string | null }[] = [];
  const f = async (url: string, init: RequestInit) => {
    chamadas.push({ url, corpo: JSON.parse(String(init.body)), chave: new Headers(init.headers).get('x-api-key') });
    return respostaJson({ organic: [{ title: 'Aluguel Jundiaí', link: 'https://zap.com/j', snippet: 'R$ 2.500', date: 'out 2026' }, { title: 'x', link: 'javascript:1' }] });
  };
  const criados: unknown[] = [];
  const anthropic: ClienteAnthropic = {
    messages: { create: async (p: unknown) => { criados.push(p); return {
      stop_reason: 'end_turn', usage: { input_tokens: 800, output_tokens: 120 },
      content: [{ type: 'text', text: '{"itens":[{"chave":"cApto2","valor_num":2500,"fonte_url":"https://zap.com/j","confianca":0.8}]}' }],
    }; } },
    beta: { messages: { create: async () => { throw new Error('não deveria usar beta no Haiku'); } } },
  };
  const d: Dependencias = { chaves: { SERPER_API_KEY: 'k-serper' }, anthropic, retry: { fetch: f as typeof fetch, ...semEspera }, hoje: () => new Date('2026-11-26') };
  const e = criarEstrategia('serper', 'claude-haiku-5-5', d);
  const r = await e.coletarTema(CTX, CTX.indicadores.slice(0, 2), 3);
  assert.equal(chamadas[0].url, 'https://google.serper.dev/search');
  assert.equal(chamadas[0].chave, 'k-serper');
  assert.deepEqual(chamadas[0].corpo, { q: 'aluguel Jundiaí SP 2026', gl: 'br', hl: 'pt-br', num: 6 });
  assert.deepEqual(r.uso, { buscas: 1, tokens_entrada: 800, tokens_saida: 120 });
  assert.equal((r.itens[0] as { valor_num: number }).valor_num, 2500);
  const p = criados[0] as { model: string; output_config: unknown; tools?: unknown; messages: { content: string }[] };
  assert.equal(p.model, 'claude-haiku-5-5');
  assert.deepEqual(p.output_config, { effort: 'low' });
  assert.equal(p.tools, undefined);
  assert.match(p.messages[0].content, /https:\/\/zap\.com\/j/);
  assert.doesNotMatch(p.messages[0].content, /javascript:/);
});

test('Claude web search: versão da ferramenta, max_uses, pause_turn e soma de uso', async () => {
  const pedidos: { tools: { type: string; max_uses: number }[]; messages: unknown[] }[] = [];
  let volta = 0;
  const anthropic: ClienteAnthropic = {
    messages: { create: async (p: { tools: { type: string; max_uses: number }[]; messages: unknown[] }) => {
      pedidos.push(structuredClone(p));
      volta++;
      if (volta === 1) return { stop_reason: 'pause_turn', content: [{ type: 'server_tool_use' }], usage: { input_tokens: 1000, output_tokens: 50, server_tool_use: { web_search_requests: 2 } } };
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"itens":[{"chave":"cGas","valor_num":5.99,"fonte_url":"https://anp.gov.br"}]}' }],
               usage: { input_tokens: 3000, output_tokens: 200, cache_read_input_tokens: 500, server_tool_use: { web_search_requests: 1 } } };
    } },
    beta: { messages: { create: async () => { throw new Error('Haiku não usa beta'); } } },
  };
  const e = criarEstrategia('claude_web_search', 'claude-haiku-5-5', { chaves: {}, anthropic });
  const r = await e.coletarTema(CTX, [CTX.indicadores[4]], 2);
  assert.equal(pedidos.length, 2);
  assert.equal(pedidos[0].tools[0].type, 'web_search_20250305');
  assert.equal(pedidos[0].tools[0].max_uses, 2);
  assert.equal(pedidos[1].messages.length, 2);                 // reenviou com o turno do assistente
  assert.deepEqual(r.uso, { buscas: 3, tokens_entrada: 4500, tokens_saida: 250 });
  assert.equal(versaoWebSearch('claude-sonnet-5-5'), 'web_search_20260209');
  assert.equal(versaoWebSearch('claude-haiku-5-5', 'web_search_20260318'), 'web_search_20260318');
});

test('Claude Sonnet 5.5 usa o fallback do servidor e recusa vira erro', async () => {
  let pedido: Record<string, unknown> = {};
  const anthropic: ClienteAnthropic = {
    messages: { create: async () => { throw new Error('deveria usar beta'); } },
    beta: { messages: { create: async (p: Record<string, unknown>) => { pedido = p; return { stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [], usage: {} }; } } },
  };
  const e = criarEstrategia('claude_web_search', 'claude-sonnet-5-5', { chaves: {}, anthropic });
  await assert.rejects(e.coletarTema(CTX, [CTX.indicadores[0]], 1), /recusou/);
  assert.deepEqual(pedido.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(pedido.fallbacks, 'default');
});

test('Gemini com Google Search: conta consultas e tokens', async () => {
  let corpo: Record<string, unknown> = {};
  let url = '';
  const f = async (u: string, init: RequestInit) => {
    url = u; corpo = JSON.parse(String(init.body));
    return respostaJson({
      candidates: [{ content: { parts: [{ text: '```json\n{"itens":[{"chave":"cCesta","valor_num":"R$ 812,30","fonte_url":"https://dieese.org.br"}]}\n```' }] },
                     groundingMetadata: { webSearchQueries: ['cesta básica jundiaí', 'dieese cesta sp'] } }],
      usageMetadata: { promptTokenCount: 500, toolUsePromptTokenCount: 1500, candidatesTokenCount: 100, thoughtsTokenCount: 300 },
    });
  };
  const e = criarEstrategia('gemini_grounding', 'gemini-2.5-flash', { chaves: { GEMINI_API_KEY: 'g' }, retry: { fetch: f as typeof fetch, ...semEspera } });
  const r = await e.coletarTema(CTX, [CTX.indicadores[5]], 3);
  assert.match(url, /models\/gemini-2\.5-flash:generateContent$/);
  assert.deepEqual(corpo.tools, [{ google_search: {} }]);
  assert.deepEqual(r.uso, { buscas: 2, tokens_entrada: 2000, tokens_saida: 400 });
  assert.equal(normalizarItens(r.itens, [CTX.indicadores[5]]).itens[0].valor_num, 812.3);
});

test('combinações inválidas e provedores não implementados dão erro claro', async () => {
  assert.throws(() => criarEstrategia('gemini_grounding', 'claude-haiku-5-5', { chaves: { GEMINI_API_KEY: 'g' } }), /modelo gemini/);
  assert.throws(() => criarEstrategia('serper', 'claude-haiku-5-5', { chaves: {} }), /SERPER_API_KEY/);
  const e = criarEstrategia('brave', 'gemini-2.5-flash', { chaves: { GEMINI_API_KEY: 'g' } });
  await assert.rejects(e.coletarTema(CTX, [CTX.indicadores[0]], 1), /ainda não foi implementado/);
});

// ---------------------------------------------------------------- núcleo
// Estratégia falsa: responde todos os indicadores do tema com 100 e gasta o informado
function estrategiaFalsa(usoPorTema: Uso, opcoes: { falharTema?: string; atrasoMs?: number } = {}) {
  const temas: string[] = [];
  const e: Estrategia = {
    busca: 'claude_web_search', modelo: 'claude-haiku-5-5',
    async coletarTema(_ctx, inds, maxBuscas) {
      temas.push(`${inds[0].tema}:${maxBuscas}`);
      if (opcoes.atrasoMs) await new Promise(r => setTimeout(r, opcoes.atrasoMs));
      if (inds[0].tema === opcoes.falharTema) throw new Error('HTTP 503');
      return { itens: inds.slice(0, 1).map(i => ({ chave: i.chave, valor_num: 100, fonte_url: 'https://a.com' })), uso: usoPorTema };
    },
  };
  return { e, temas };
}

function bancoFalso(cfgExtra: Partial<ConfigBanco> = {}, lote = [{ fila_id: 1, municipio_id: 3525904, grupo_id: 5, motivo: 'pesquisa' }]) {
  const chamadas: { f: string; a: Record<string, unknown> }[] = [];
  const cfg: ConfigBanco = {
    ativa: true,
    coleta_ia: { busca: 'claude_web_search', modelo: 'claude-haiku-5-5', max_buscas_por_cidade: 10, max_buscas_por_tema: 3, temas_em_paralelo: 1, limite_gasto_mensal_usd: 20 },
    precos: PRECOS, fila: {}, buscas_mes: {}, gasto_mes_usd: 0, ...cfgExtra,
  };
  let execId = 100;
  const banco: Banco = {
    async rpc<T>(f: string, a: Record<string, unknown> = {}): Promise<T> {
      chamadas.push({ f, a });
      switch (f) {
        case 'coleta_config': return cfg as T;
        case 'coleta_pegar_lote': return lote as T;
        case 'coleta_iniciar_execucao': return (++execId) as T;
        case 'coleta_contexto': return structuredClone(CTX) as T;
        case 'coleta_gravar_itens': return { publicados: (a.p_itens as unknown[]).length } as T;
        case 'piloto_pegar_tarefas': {
          const feitas = chamadas.filter(c => c.f === 'piloto_pegar_tarefas').length;
          return (feitas <= 2 ? [{ tarefa_id: feitas, rotulo: 'Claude', busca: 'claude_web_search', modelo: 'claude-haiku-5-5', municipio_id: 3525904, grupo_id: 5 }] : []) as T;
        }
        default: return null as T;
      }
    },
  };
  return { banco, chamadas, cfg };
}
const de = (ch: { f: string; a: Record<string, unknown> }[], f: string) => ch.filter(c => c.f === f).map(c => c.a);

test('processarFila: coleta desligada não pega a fila', async () => {
  const { banco, chamadas } = bancoFalso({ ativa: false });
  const r = await processarFila({ banco, criarEstrategia: () => { throw new Error('não deveria criar'); } });
  assert.equal(r.status, 'desligada');
  assert.equal(de(chamadas, 'coleta_pegar_lote').length, 0);
});

test('processarFila: provedor não escolhido não pega a fila', async () => {
  for (const coleta_ia of [{ busca: null, modelo: null }, { busca: 'serper', modelo: null }]) {
    const { banco, chamadas } = bancoFalso({ coleta_ia });
    const r = await processarFila({ banco, criarEstrategia: () => { throw new Error('não deveria criar'); } });
    assert.equal(r.status, 'sem_provedor');
    assert.equal(de(chamadas, 'coleta_pegar_lote').length, 0);
  }
});

test('processarFila: sem preço do modelo não roda; limite do mês não roda', async () => {
  const a = bancoFalso({ coleta_ia: { busca: 'claude_web_search', modelo: 'claude-opus-5-5' } });
  assert.equal((await processarFila({ banco: a.banco, criarEstrategia: () => estrategiaFalsa({ buscas: 1, tokens_entrada: 0, tokens_saida: 0 }).e })).status, 'sem_preco');
  const b = bancoFalso({ gasto_mes_usd: 25 });
  assert.equal((await processarFila({ banco: b.banco, criarEstrategia: () => estrategiaFalsa({ buscas: 1, tokens_entrada: 0, tokens_saida: 0 }).e })).status, 'limite_mensal');
  assert.equal(de(b.chamadas, 'coleta_pegar_lote').length, 0);
});

test('processarFila: grava itens e ausentes, conclui e finaliza com custo', async () => {
  const { banco, chamadas } = bancoFalso();
  const { e, temas } = estrategiaFalsa({ buscas: 2, tokens_entrada: 1000, tokens_saida: 100 });
  const r = await processarFila({ banco, criarEstrategia: () => e });
  assert.deepEqual(temas, ['aluguel:3', 'contas:3', 'combustivel:3', 'cesta:3']);
  const g = de(chamadas, 'coleta_gravar_itens')[0];
  assert.deepEqual((g.p_itens as { chave: string }[]).map(i => i.chave), ['cCasa2', 'cAgua', 'cGas', 'cCesta']);
  assert.deepEqual(g.p_ausentes, ['cApto2', 'cEnergia']);
  assert.deepEqual(de(chamadas, 'coleta_concluir_item')[0], { p_fila_id: 1, p_status: 'concluida', p_execucao: 101 });
  const fim = de(chamadas, 'coleta_finalizar_execucao')[0];
  assert.equal(fim.p_status, 'sucesso');
  // 8 buscas × 0,01 + 4000 × 0,1/1M + 400 × 0,5/1M = 0,08 + 0,0004 + 0,0002
  assert.deepEqual(fim.p_metricas, { municipios: 1, campos_consultados: 6, buscas: 8, tokens_entrada: 4000, tokens_saida: 400, custo_usd: 0.0806, erro: null });
  assert.equal(r.execucoes[0].status, 'sucesso');
  assert.deepEqual(de(chamadas, 'coleta_iniciar_execucao')[0], { p_grupo: 5, p_origem: 'sob_demanda', p_modelo: 'claude-haiku-5-5', p_provedor: 'claude_web_search' });
});

test('processarFila: máximo de buscas por cidade', async () => {
  const { banco, chamadas } = bancoFalso({ coleta_ia: { busca: 'claude_web_search', modelo: 'claude-haiku-5-5', max_buscas_por_cidade: 5, max_buscas_por_tema: 3, temas_em_paralelo: 1 } });
  const { e, temas } = estrategiaFalsa({ buscas: 3, tokens_entrada: 0, tokens_saida: 0 });
  await processarFila({ banco, criarEstrategia: () => e });
  assert.deepEqual(temas, ['aluguel:3', 'contas:2']);           // 3 + 2 = 5; os outros temas ficam sem busca
  const g = de(chamadas, 'coleta_gravar_itens')[0];
  assert.ok(!(g.p_ausentes as string[]).includes('cGas'), 'tema pulado não conta como "não encontrado"');
});

test('processarFila: limite de gasto da execução para e devolve à fila', async () => {
  const lote = [{ fila_id: 1, municipio_id: 3525904, grupo_id: 5, motivo: 'agendada' }, { fila_id: 2, municipio_id: 3550308, grupo_id: 5, motivo: 'agendada' }];
  const { banco, chamadas } = bancoFalso({}, lote);
  // cada tema custa 3M tokens × 0,10/1M = US$ 0,30; limite do grupo = US$ 1 → para depois do 4º tema
  const { e, temas } = estrategiaFalsa({ buscas: 0, tokens_entrada: 3_000_000, tokens_saida: 0 });
  const r = await processarFila({ banco, criarEstrategia: () => e });
  assert.equal(temas.length, 4);
  const conc = de(chamadas, 'coleta_concluir_item');
  assert.deepEqual(conc.map(c => [c.p_fila_id, c.p_status]), [[1, 'concluida'], [2, 'devolver']]);
  assert.equal(r.execucoes[0].status, 'limite_atingido');
  assert.equal(de(chamadas, 'coleta_finalizar_execucao')[0].p_status, 'limite_atingido');
});

test('processarFila: limite do mês interrompe no meio da cidade', async () => {
  const { banco, chamadas } = bancoFalso({ gasto_mes_usd: 19.5 });
  const { e, temas } = estrategiaFalsa({ buscas: 0, tokens_entrada: 3_000_000, tokens_saida: 0 });
  await processarFila({ banco, criarEstrategia: () => e });
  assert.equal(temas.length, 2);                                  // 19,5 + 0,30 + 0,30 ≥ 20
  assert.equal(de(chamadas, 'coleta_concluir_item')[0].p_status, 'devolver');
  assert.equal(de(chamadas, 'coleta_gravar_itens').length, 1, 'o que já veio é gravado');
});

test('processarFila: erro num tema não perde os outros; erro em todos volta para a fila', async () => {
  const a = bancoFalso();
  await processarFila({ banco: a.banco, criarEstrategia: () => estrategiaFalsa({ buscas: 1, tokens_entrada: 0, tokens_saida: 0 }, { falharTema: 'contas' }).e });
  assert.equal(de(a.chamadas, 'coleta_concluir_item')[0].p_status, 'concluida');
  const fim = de(a.chamadas, 'coleta_finalizar_execucao')[0];
  assert.equal(fim.p_status, 'parcial');
  assert.match(String((fim.p_metricas as { erro: string }).erro), /contas: HTTP 503/);

  const b = bancoFalso();
  const sempreFalha: Estrategia = { busca: 'claude_web_search', modelo: 'claude-haiku-5-5', coletarTema: async () => { throw new Error('HTTP 529'); } };
  await processarFila({ banco: b.banco, criarEstrategia: () => sempreFalha });
  assert.equal(de(b.chamadas, 'coleta_concluir_item')[0].p_status, 'erro');
  assert.equal(de(b.chamadas, 'coleta_finalizar_execucao')[0].p_status, 'erro');
});

test('processarFila: tempo máximo devolve o item', async () => {
  const { banco, chamadas } = bancoFalso({ coleta_ia: { busca: 'claude_web_search', modelo: 'claude-haiku-5-5', tempo_max_execucao_s: 10 } });
  let t = 0;
  const { e } = estrategiaFalsa({ buscas: 1, tokens_entrada: 0, tokens_saida: 0 });
  const lenta: Estrategia = { ...e, coletarTema: async (...a) => { t += 6000; return e.coletarTema(...a); } };
  await processarFila({ banco, criarEstrategia: () => lenta, agora: () => t });
  assert.equal(de(chamadas, 'coleta_concluir_item')[0].p_status, 'devolver');
  assert.match(String(de(chamadas, 'coleta_concluir_item')[0].p_erro), /tempo/);
});

test('coletarCidade em paralelo respeita o máximo de buscas', async () => {
  const { e, temas } = estrategiaFalsa({ buscas: 2, tokens_entrada: 0, tokens_saida: 0 }, { atrasoMs: 5 });
  const r = await coletarCidade(CTX, e, { maxBuscasCidade: 6, maxBuscasTema: 2, paralelo: 3 }, () => null);
  assert.equal(temas.length, 3);
  assert.equal(r.uso.buscas, 6);
  assert.equal(r.pulados.length, 1);
});

test('processarPiloto: grava resultados e métricas sem publicar', async () => {
  const { banco, chamadas } = bancoFalso();
  const { e } = estrategiaFalsa({ buscas: 1, tokens_entrada: 100, tokens_saida: 10 });
  const r = await processarPiloto({ banco, criarEstrategia: () => e }, 7);
  assert.deepEqual(r, { processadas: 2, fim: true });
  assert.equal(de(chamadas, 'coleta_gravar_itens').length, 0, 'piloto não grava em valores');
  const g = de(chamadas, 'piloto_gravar');
  assert.equal(g.length, 2);
  assert.equal((g[0].p_metricas as { buscas: number }).buscas, 4);
  assert.deepEqual(de(chamadas, 'coleta_contexto')[0], { p_municipio: 3525904, p_grupo: 5, p_incluir_gratuitos: true, p_pular_recentes_horas: 0 });
});
