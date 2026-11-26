// Custo de uma coleta pela tabela de preços editável (configuracoes.precos_ia).
import type { Precos, Uso } from './tipos.ts';

export function somarUso(a: Uso, b: Uso): Uso {
  return {
    buscas: a.buscas + b.buscas,
    tokens_entrada: a.tokens_entrada + b.tokens_entrada,
    tokens_saida: a.tokens_saida + b.tokens_saida,
  };
}

export const USO_ZERO: Uso = { buscas: 0, tokens_entrada: 0, tokens_saida: 0 };

// Falta preço para a combinação? (a coleta não roda sem preço: os limites de gasto dependem dele)
export function precoFaltando(precos: Precos, busca: string, modelo: string): string | null {
  const b = precos.busca?.[busca];
  const m = precos.modelos?.[modelo];
  if (!b || typeof b.usd_por_mil !== 'number') return `preço da busca "${busca}" não cadastrado em precos_ia.busca`;
  if (!m || typeof m.entrada_usd_por_milhao !== 'number' || typeof m.saida_usd_por_milhao !== 'number')
    return `preço do modelo "${modelo}" não cadastrado em precos_ia.modelos`;
  return null;
}

// buscasJaUsadasNoMes: buscas do provedor já feitas no mês (antes desta execução),
// para descontar a cota grátis mensal.
export function calcularCusto(uso: Uso, busca: string, modelo: string, precos: Precos, buscasJaUsadasNoMes = 0): number {
  const b = precos.busca?.[busca] ?? {};
  const m = precos.modelos?.[modelo] ?? {};
  const gratisRestante = Math.max(0, (b.gratis_mes ?? 0) - buscasJaUsadasNoMes);
  const buscasCobradas = Math.max(0, uso.buscas - gratisRestante);
  const custo = buscasCobradas * (b.usd_por_mil ?? 0) / 1000
    + uso.tokens_entrada * (m.entrada_usd_por_milhao ?? 0) / 1e6
    + uso.tokens_saida * (m.saida_usd_por_milhao ?? 0) / 1e6;
  return Math.round(custo * 10000) / 10000;
}
