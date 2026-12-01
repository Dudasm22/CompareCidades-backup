// Lógica da coleta (sem Deno nem SDK: testável no Node com banco e provedores falsos).
//
// processarFila: pega um lote da fila_coleta, abre uma execução por grupo, coleta cada
//   cidade tema a tema e grava pelo banco (coleta_gravar_itens valida, manda para revisão
//   ou publica). Para com status 'limite_atingido' quando o gasto da execução chega em
//   grupos.limite_gasto_usd (ou o mês chega em coleta_ia.limite_gasto_mensal_usd) e
//   devolve o resto à fila.
// processarPiloto: roda tarefas de uma rodada do piloto e grava em piloto_resultados.
import type { Banco, ConfigBanco, Contexto, Estrategia, ItemColetado, Uso } from './tipos.ts';
import { agruparPorTema, normalizarItens } from './prompt.ts';
import { calcularCusto, precoFaltando, somarUso, USO_ZERO } from './custo.ts';

export type DepsNucleo = {
  banco: Banco;
  criarEstrategia: (busca: string, modelo: string) => Estrategia;
  agora?: () => number;
  log?: (msg: string) => void;
};

type ResultadoCidade = {
  itens: ItemColetado[];
  ausentes: string[];
  uso: Uso;
  interrompido: null | 'gasto' | 'tempo';
  erros: string[];
  pulados: string[];      // temas sem busca (máximo por cidade atingido)
};

// Executa funções assíncronas com no máximo N ao mesmo tempo, na ordem
async function emParalelo<T>(tarefas: (() => Promise<T>)[], n: number): Promise<T[]> {
  const res: T[] = new Array(tarefas.length);
  let prox = 0;
  const trabalhador = async () => {
    while (prox < tarefas.length) {
      const i = prox++;
      res[i] = await tarefas[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, tarefas.length)) }, trabalhador));
  return res;
}

// Coleta todos os temas de uma cidade × grupo.
// podeContinuar(uso) é consultado antes de cada tema (gasto e tempo).
export async function coletarCidade(
  ctx: Contexto,
  estrategia: Estrategia,
  opcoes: { maxBuscasCidade: number; maxBuscasTema: number; paralelo: number },
  podeContinuar: (usoAteAgora: Uso) => null | 'gasto' | 'tempo',
): Promise<ResultadoCidade> {
  const r: ResultadoCidade = { itens: [], ausentes: [], uso: { ...USO_ZERO }, interrompido: null, erros: [], pulados: [] };
  let buscasReservadas = 0;

  const tarefas = agruparPorTema(ctx.indicadores).map(([tema, inds]) => async () => {
    if (r.interrompido) return;
    const motivo = podeContinuar(r.uso);
    if (motivo) { r.interrompido = motivo; return; }
    const disponiveis = opcoes.maxBuscasCidade - buscasReservadas;
    if (disponiveis <= 0) { r.pulados.push(tema); return; }
    const max = Math.min(opcoes.maxBuscasTema, disponiveis);
    buscasReservadas += max;
    try {
      const resp = await estrategia.coletarTema(ctx, inds, max);
      r.uso = somarUso(r.uso, resp.uso);
      buscasReservadas += resp.uso.buscas - max;          // devolve a sobra da reserva
      const n = normalizarItens(resp.itens, inds);
      r.itens.push(...n.itens);
      r.ausentes.push(...n.ausentes);
    } catch (e) {
      buscasReservadas -= max;
      r.erros.push(`${tema}: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
  await emParalelo(tarefas, opcoes.paralelo);
  return r;
}

function opcoesColeta(cfg: ConfigBanco) {
  const c = cfg.coleta_ia;
  return {
    maxBuscasCidade: Math.max(0, Number(c.max_buscas_por_cidade ?? 10)),
    maxBuscasTema: Math.max(1, Number(c.max_buscas_por_tema ?? 3)),
    paralelo: Math.max(1, Number(c.temas_em_paralelo ?? 3)),
    lote: Math.max(1, Number(c.itens_por_execucao ?? 3)),
    limiteMensal: Number(c.limite_gasto_mensal_usd ?? 20),
    tempoMaxMs: Math.max(10, Number(c.tempo_max_execucao_s ?? 120)) * 1000,
  };
}

const ORIGEM: Record<string, string> = { pesquisa: 'sob_demanda', agendada: 'agendada', manual: 'manual' };

type ItemFila = { fila_id: number; municipio_id: number; grupo_id: number; motivo: string };

export type ResumoFila = {
  status: 'desligada' | 'sem_provedor' | 'limite_mensal' | 'sem_preco' | 'fila_vazia' | 'ok' | 'erro';
  mensagem?: string;
  execucoes: { execucao_id: number; grupo_id: number; status: string; cidades: number; custo_usd: number; buscas: number }[];
};

export async function processarFila(deps: DepsNucleo): Promise<ResumoFila> {
  const agora = deps.agora ?? Date.now;
  const inicio = agora();
  const log = deps.log ?? (() => {});
  const cfg = await deps.banco.rpc<ConfigBanco>('coleta_config');
  const resumo: ResumoFila = { status: 'ok', execucoes: [] };
  if (!cfg.ativa) return { ...resumo, status: 'desligada', mensagem: 'configuracoes.coleta_ia_ativa = false' };

  const op = opcoesColeta(cfg);
  const { busca, modelo } = cfg.coleta_ia;
  // provedor ainda não escolhido no painel: não pega nada da fila
  if (!busca || !modelo) return { ...resumo, status: 'sem_provedor', mensagem: 'escolha a busca e o modelo no cartão Provedor de IA' };
  const semPreco = precoFaltando(cfg.precos, busca, modelo);
  if (semPreco) return { ...resumo, status: 'sem_preco', mensagem: semPreco };
  if (cfg.gasto_mes_usd >= op.limiteMensal)
    return { ...resumo, status: 'limite_mensal', mensagem: `gasto do mês US$ ${cfg.gasto_mes_usd} ≥ limite US$ ${op.limiteMensal}` };

  const lote = await deps.banco.rpc<ItemFila[]>('coleta_pegar_lote', { p_limite: op.lote });
  if (!lote.length) return { ...resumo, status: 'fila_vazia' };

  let estrategia: Estrategia;
  try {
    estrategia = deps.criarEstrategia(busca, modelo);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    for (const it of lote) await deps.banco.rpc('coleta_concluir_item', { p_fila_id: it.fila_id, p_status: 'devolver', p_erro: msg });
    return { ...resumo, status: 'erro', mensagem: msg };
  }

  let gastoMes = Number(cfg.gasto_mes_usd) || 0;
  let buscasMes = Number(cfg.buscas_mes?.[busca] ?? 0);
  const grupos = [...new Set(lote.map(i => i.grupo_id))];
  let pararTudo: null | 'gasto' | 'tempo' = null;

  for (const grupoId of grupos) {
    const itens = lote.filter(i => i.grupo_id === grupoId);
    if (pararTudo) {
      for (const it of itens) await deps.banco.rpc('coleta_concluir_item', { p_fila_id: it.fila_id, p_status: 'devolver', p_erro: `parado: ${pararTudo}` });
      continue;
    }
    const execId = await deps.banco.rpc<number>('coleta_iniciar_execucao', {
      p_grupo: grupoId, p_origem: ORIGEM[itens[0].motivo] ?? 'agendada', p_modelo: modelo, p_provedor: busca,
    });
    let usoExec: Uso = { ...USO_ZERO };
    let cidades = 0, consultados = 0, falhas = 0, parciais = 0;
    let limiteExec = Infinity;
    const erros: string[] = [];
    let status = 'sucesso';

    for (const it of itens) {
      if (pararTudo) {
        await deps.banco.rpc('coleta_concluir_item', { p_fila_id: it.fila_id, p_status: 'devolver', p_execucao: execId, p_erro: `parado: ${pararTudo}` });
        continue;
      }
      try {
        const ctx = await deps.banco.rpc<Contexto>('coleta_contexto', {
          p_municipio: it.municipio_id, p_grupo: grupoId, p_incluir_gratuitos: false, p_pular_recentes_horas: 6,
        });
        limiteExec = Number(ctx.grupo?.limite_gasto_usd ?? 1);
        if (!ctx.indicadores.length) {
          await deps.banco.rpc('coleta_concluir_item', { p_fila_id: it.fila_id, p_status: 'concluida', p_execucao: execId });
          continue;
        }
        const usoAntes = usoExec;
        const r = await coletarCidade(ctx, estrategia, op, (usoCidade) => {
          const custoExec = calcularCusto(somarUso(usoAntes, usoCidade), busca, modelo, cfg.precos, buscasMes);
          if (custoExec >= limiteExec || gastoMes + custoExec >= op.limiteMensal) return 'gasto';
          if (agora() - inicio >= op.tempoMaxMs) return 'tempo';
          return null;
        });
        usoExec = somarUso(usoExec, r.uso);
        consultados += ctx.indicadores.length;
        if (r.itens.length || r.ausentes.length) {
          const g = await deps.banco.rpc('coleta_gravar_itens', {
            p_execucao: execId, p_municipio: it.municipio_id, p_itens: r.itens, p_ausentes: r.ausentes,
          });
          log(`cidade ${it.municipio_id} grupo ${grupoId}: ${JSON.stringify(g)}`);
          cidades++;
        }
        if (r.erros.length) erros.push(...r.erros.map(e => `${it.municipio_id} ${e}`));

        if (r.interrompido) {
          pararTudo = r.interrompido;
          status = 'limite_atingido';
          await deps.banco.rpc('coleta_concluir_item', {
            p_fila_id: it.fila_id, p_status: 'devolver', p_execucao: execId,
            p_erro: r.interrompido === 'gasto' ? 'limite de gasto atingido' : 'tempo máximo da execução',
          });
        } else if (r.erros.length && !r.itens.length && !r.ausentes.length) {
          falhas++;
          await deps.banco.rpc('coleta_concluir_item', { p_fila_id: it.fila_id, p_status: 'erro', p_execucao: execId, p_erro: r.erros.join(' | ') });
        } else {
          if (r.erros.length) parciais++;
          await deps.banco.rpc('coleta_concluir_item', { p_fila_id: it.fila_id, p_status: 'concluida', p_execucao: execId });
        }
      } catch (e) {
        falhas++;
        const msg = e instanceof Error ? e.message : String(e);
        erros.push(`${it.municipio_id}: ${msg}`);
        await deps.banco.rpc('coleta_concluir_item', { p_fila_id: it.fila_id, p_status: 'erro', p_execucao: execId, p_erro: msg });
      }
    }

    const custo = calcularCusto(usoExec, busca, modelo, cfg.precos, buscasMes);
    gastoMes += custo;
    buscasMes += usoExec.buscas;
    if (status !== 'limite_atingido') {
      status = falhas === itens.length ? 'erro' : (falhas || parciais ? 'parcial' : 'sucesso');
    }
    await deps.banco.rpc('coleta_finalizar_execucao', {
      p_execucao: execId, p_status: status,
      p_metricas: { municipios: cidades, campos_consultados: consultados, ...usoExec, custo_usd: custo, erro: erros.join(' | ') || null },
    });
    resumo.execucoes.push({ execucao_id: execId, grupo_id: grupoId, status, cidades, custo_usd: custo, buscas: usoExec.buscas });
  }
  return resumo;
}

// ---------------------------------------------------------------------
// Piloto: não publica; grava em piloto_resultados para comparar combinações
// ---------------------------------------------------------------------
type TarefaPiloto = { tarefa_id: number; rotulo: string; busca: string; modelo: string; municipio_id: number; grupo_id: number };

export async function processarPiloto(deps: DepsNucleo, rodada: number, tempoMaxMs = 100_000):
    Promise<{ processadas: number; fim: boolean; mensagem?: string }> {
  const agora = deps.agora ?? Date.now;
  const inicio = agora();
  const cfg = await deps.banco.rpc<ConfigBanco>('coleta_config');
  const op = opcoesColeta(cfg);
  let gastoMes = Number(cfg.gasto_mes_usd) || 0;
  let processadas = 0;

  while (agora() - inicio < tempoMaxMs) {
    if (gastoMes >= op.limiteMensal) return { processadas, fim: false, mensagem: 'limite de gasto do mês atingido' };
    const tarefas = await deps.banco.rpc<TarefaPiloto[]>('piloto_pegar_tarefas', { p_rodada: rodada, p_limite: 1 });
    if (!tarefas.length) return { processadas, fim: true };
    const t = tarefas[0];
    const t0 = agora();
    let erro: string | null = null;
    let uso: Uso = { ...USO_ZERO };
    let itens: ItemColetado[] = [];
    let ausentes: string[] = [];
    try {
      const semPreco = precoFaltando(cfg.precos, t.busca, t.modelo);
      if (semPreco) throw new Error(semPreco);
      const estrategia = deps.criarEstrategia(t.busca, t.modelo);
      const ctx = await deps.banco.rpc<Contexto>('coleta_contexto', {
        p_municipio: t.municipio_id, p_grupo: t.grupo_id, p_incluir_gratuitos: true, p_pular_recentes_horas: 0,
      });
      const r = await coletarCidade(ctx, estrategia, op, () => null);
      uso = r.uso; itens = r.itens; ausentes = r.ausentes;
      if (r.erros.length) erro = r.erros.join(' | ');
    } catch (e) {
      erro = e instanceof Error ? e.message : String(e);
    }
    const custo = calcularCusto(uso, t.busca, t.modelo, cfg.precos, Number(cfg.buscas_mes?.[t.busca] ?? 0));
    gastoMes += custo;
    await deps.banco.rpc('piloto_gravar', {
      p_tarefa: t.tarefa_id, p_itens: itens, p_ausentes: ausentes,
      p_metricas: { ...uso, custo_usd: custo, tempo_ms: agora() - t0 },
      p_erro: erro && !itens.length ? erro : null,
    });
    processadas++;
  }
  return { processadas, fim: false };
}
