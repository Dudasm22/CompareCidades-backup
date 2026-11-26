// Prompt pedido à IA e leitura da resposta (JSON estrito por indicador).
import type { Contexto, Indicador, ItemColetado, ResultadoBusca } from './tipos.ts';

export const SISTEMA = `Você pesquisa dados públicos de municípios brasileiros para um site que compara cidades.

Regras:
- Responda APENAS com um objeto JSON, sem texto antes ou depois, no formato:
  {"itens":[{"chave":"...","valor_num":null,"valor_texto":null,"unidade":"...","fonte_nome":"...","fonte_url":"https://...","data_referencia":"AAAA-MM-DD","confianca":0.0}]}
- Um item para cada chave pedida, usando exatamente a chave informada.
- Só informe um valor que você encontrou numa fonte. Se não encontrar, devolva valor_num e valor_texto null e confianca 0. Nunca invente nem estime sem fonte.
- Dados do município pedido; use outra cidade (ex.: capital do estado) só quando a instrução do indicador permitir, e diga isso em fonte_nome.
- valor_num: número puro com ponto decimal, sem "R$", sem separador de milhar e sem "%" (ex.: 2350.5), na unidade pedida. Use valor_num para indicadores numéricos e valor_texto para os de texto.
- fonte_url: o endereço (http/https) da página onde o valor aparece. fonte_nome: nome do site ou órgão.
- data_referencia: a data (ou mês, AAAA-MM) a que o dado se refere ou da publicação. Prefira os dados mais recentes.
- confianca: de 0 a 1, o quanto a fonte é confiável e específica para este município.`;

// Agrupa indicadores pelo tema de busca, mantendo a ordem do catálogo
export function agruparPorTema(indicadores: Indicador[]): [string, Indicador[]][] {
  const mapa = new Map<string, Indicador[]>();
  for (const ind of indicadores) {
    const tema = (ind.tema || ind.nome).trim();
    if (!mapa.has(tema)) mapa.set(tema, []);
    mapa.get(tema)!.push(ind);
  }
  return [...mapa.entries()];
}

export function nomeCidade(ctx: Contexto): string {
  return `${ctx.municipio.nome} (${ctx.municipio.uf})`;
}

// Consulta para provedores só de busca (Serper etc.)
export function consultaBusca(ctx: Contexto, tema: string, ano: number): string {
  return `${tema} ${ctx.municipio.nome} ${ctx.municipio.uf} ${ano}`;
}

function linhaIndicador(ind: Indicador): string {
  const partes = [`- chave "${ind.chave}": ${ind.nome} (unidade: ${ind.unidade}; tipo: ${ind.tipo === 'texto' || ind.tipo === 'faixa' ? 'texto' : 'número'})`];
  if (ind.instrucao) partes.push(`  instrução: ${ind.instrucao}`);
  if (ind.faixa_min != null || ind.faixa_max != null) partes.push(`  faixa plausível: ${ind.faixa_min ?? '—'} a ${ind.faixa_max ?? '—'}`);
  if (ind.fonte_sugerida) partes.push(`  fontes sugeridas: ${ind.fonte_sugerida}`);
  if (ind.valor_atual) partes.push(`  valor que temos hoje (pode estar desatualizado): ${ind.valor_atual}`);
  return partes.join('\n');
}

export function montarPedido(ctx: Contexto, indicadores: Indicador[], hoje: Date, resultados?: ResultadoBusca[]): string {
  const cab = `Município: ${ctx.municipio.nome}, ${ctx.municipio.estado} (${ctx.municipio.uf}). Data de hoje: ${hoje.toISOString().slice(0, 10)}.`;
  const lista = indicadores.map(linhaIndicador).join('\n');
  if (!resultados) {
    return `${cab}\n\nPesquise na web e preencha estes indicadores:\n${lista}`;
  }
  const trechos = resultados.length
    ? resultados.map((r, i) => `[${i + 1}] ${r.titulo}\nURL: ${r.url}${r.data ? `\nData: ${r.data}` : ''}\n${r.trecho}`).join('\n\n')
    : '(a busca não trouxe resultados)';
  return `${cab}\n\nUse SOMENTE os resultados de busca abaixo (fonte_url deve ser uma das URLs listadas) e preencha estes indicadores:\n${lista}\n\nResultados da busca:\n${trechos}`;
}

// Extrai o primeiro objeto JSON da resposta (aceita ```json ... ``` e texto em volta)
export function extrairJson(texto: string): unknown[] {
  if (!texto) return [];
  let t = texto.trim();
  const cerca = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (cerca) t = cerca[1].trim();
  const ini = t.indexOf('{');
  const fim = t.lastIndexOf('}');
  if (ini < 0 || fim <= ini) return [];
  try {
    const obj = JSON.parse(t.slice(ini, fim + 1));
    if (Array.isArray(obj)) return obj;
    if (obj && Array.isArray(obj.itens)) return obj.itens;
  } catch { /* resposta fora do formato */ }
  return [];
}

// "R$ 2.350,50" → 2350.5 · "1,234.5" → 1234.5 · "12%" → 12 · 1865 → 1865
export function numeroBr(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.replace(/[^\d.,-]/g, '');
  if (!/\d/.test(s)) return null;
  const virg = s.lastIndexOf(','), ponto = s.lastIndexOf('.');
  if (virg > -1 && ponto > -1) {
    s = virg > ponto ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (virg > -1) {
    // padrão brasileiro: uma vírgula = decimal ("6,45"); várias = milhar ("1,234,567")
    s = (s.match(/,/g) || []).length > 1 ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if ((s.match(/\./g) || []).length > 1 || /^\d{1,3}\.\d{3}$/.test(s)) {
    s = s.replace(/\./g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// "10/2026" → "2026-10" · "15/10/2026" → "2026-10-15" · "2026-10-01T..." → "2026-10-01"
export function dataIso(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const s = v.trim();
  let m = s.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?/);
  if (m) return m[3] ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}-${m[2]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[2]}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{4})$/);
  if (m) return `${m[1]}-01`;
  return s; // o banco recusa (historico 'invalido') o que não for data
}

function textoOuNulo(v: unknown, max = 1000): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

// Mantém só as chaves pedidas e padroniza tipos. Devolve os itens com valor e as
// chaves que vieram vazias ou não vieram ("ausentes").
export function normalizarItens(brutos: unknown[], indicadores: Indicador[]): { itens: ItemColetado[]; ausentes: string[] } {
  const porChave = new Map(indicadores.map(i => [i.chave, i]));
  const itens = new Map<string, ItemColetado>();
  for (const b of brutos) {
    if (!b || typeof b !== 'object') continue;
    const o = b as Record<string, unknown>;
    const ind = porChave.get(String(o.chave ?? ''));
    if (!ind || itens.has(ind.chave)) continue;
    const ehTexto = ind.tipo === 'texto' || ind.tipo === 'faixa';
    const valor_num = ehTexto ? null : numeroBr(o.valor_num ?? o.valor_texto);
    const valor_texto = ehTexto ? textoOuNulo(o.valor_texto ?? o.valor_num, 500) : null;
    if (valor_num == null && valor_texto == null) continue;
    let conf = numeroBr(o.confianca);
    if (conf != null && conf > 1 && conf <= 100) conf = conf / 100;
    itens.set(ind.chave, {
      chave: ind.chave,
      valor_num,
      valor_texto,
      unidade: textoOuNulo(o.unidade, 50),
      fonte_nome: textoOuNulo(o.fonte_nome, 300),
      fonte_url: textoOuNulo(o.fonte_url, 1000),
      data_referencia: dataIso(o.data_referencia),
      confianca: conf,
    });
  }
  return {
    itens: [...itens.values()],
    ausentes: indicadores.filter(i => !itens.has(i.chave)).map(i => i.chave),
  };
}
