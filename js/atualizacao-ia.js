// ===================== ATUALIZAÇÃO IA (painel) =====================
// Mostra os números reais do banco e o histórico de public.execucoes.
// A coleta com IA (Edge Function "coletar") e seus controles ficam em js/coleta-admin.js.
function badgeStatusExecucao(status) {
    const ok = status === 'sucesso';
    const cor = ok ? 'bg-emerald-100 text-emerald-700'
              : status === 'sem_novidade' ? 'bg-slate-100 text-slate-600'
              : status === 'rodando' ? 'bg-indigo-100 text-indigo-700'
              : status === 'parcial' || status === 'limite_atingido' ? 'bg-amber-100 text-amber-700'
              : 'bg-red-100 text-red-700';
    const texto = status === 'sem_novidade' ? 'sem novidade' : status === 'limite_atingido' ? 'limite atingido' : status;
    return `<span class="text-[10px] font-black px-2 py-0.5 rounded-full nowrap ${cor}">${escaparHtml(texto)}</span>`;
}
function dataHoraBR(iso) {
    return iso ? new Date(iso).toLocaleString('pt-BR', {timeZone:'America/Sao_Paulo'}) : '—';
}

async function carregarHistoricoIA() {
    if (!sb) return;
    const cont = document.getElementById('historicoIA');
    const ult  = document.getElementById('ultimaAtualizacao');
    const [mun, ind, exe, fon] = await Promise.all([
        sb.from('municipios').select('id', { count: 'exact', head: true }),
        sb.from('indicadores').select('id', { count: 'exact', head: true }).eq('origem', 'ia'),
        sb.from('execucoes')
          .select('id,origem,fonte,status,inicio,municipios,campos_consultados,campos_alterados,campos_revisao,campos_invalidos,variacao_media_pct,buscas,tokens_entrada,tokens_saida,modelo,provedor_busca,grupo_id,custo_usd,erro')
          .order('inicio', { ascending: false }).limit(50),
        sb.from('fontes_dados')
          .select('id,nome,indicadores,modo,frequencia,como_rodar,ultimo_periodo,ultima_verificacao,ultima_atualizacao,ultimo_status,ultimo_resumo')
          .order('ordem')
    ]);
    renderizarFontesDados(fon);
    document.getElementById('iaQtdCidades').innerText     = mun.error ? '—' : (mun.count || 0).toLocaleString('pt-BR') + ' municípios';
    document.getElementById('iaQtdIndicadores').innerText = ind.error ? '—' : (ind.count || 0) + ' campos';

    if (exe.error) { console.warn('CompareCidades: falha ao ler execuções', exe.error.message); return; }
    const hist = exe.data || [];
    const trintaDias = Date.now() - 30*24*3600*1000;
    const custo30 = hist.filter(h => new Date(h.inicio).getTime() >= trintaDias)
                        .reduce((s, h) => s + Number(h.custo_usd || 0), 0);
    document.getElementById('iaCusto30').innerText = 'US$ ' + custo30.toLocaleString('pt-BR', {minimumFractionDigits:2, maximumFractionDigits:2});

    if (!hist.length) {
        cont.innerHTML = '<div class="p-5 text-xs text-slate-400 text-center italic">Nenhum registro ainda.</div>';
        ult.innerHTML  = '<span class="text-slate-400 italic">Nenhuma atualização registrada.</span>';
        return;
    }
    // execuções da IA (sem fonte) mostram buscas, tokens, revisão, inválidos e variação média
    const resumo = h => `${h.municipios||0} cidade(s) • ${h.campos_alterados||0} de ${h.campos_consultados||0} campos alterados`
                      + (h.fonte ? '' : ` • ${h.campos_revisao||0} p/ revisão • ${h.campos_invalidos||0} inválido(s)`
                          + (h.variacao_media_pct != null ? ` • variação média ${Number(h.variacao_media_pct).toLocaleString('pt-BR')}%` : '')
                          + ` • ${h.buscas||0} busca(s) • ${Number(h.tokens_entrada||0).toLocaleString('pt-BR')}/${Number(h.tokens_saida||0).toLocaleString('pt-BR')} tokens`)
                      + ` • US$ ${Number(h.custo_usd||0).toFixed(4)}`
                      + (h.erro ? ` • ${escaparHtml(h.erro)}` : '');
    const rotulo = h => escaparHtml(h.fonte ? `${nomeFonte(h.fonte)} · ${h.origem}`
                                            : `IA · grupo ${h.grupo_id ?? '—'} · ${h.origem} · ${h.provedor_busca || '—'} + ${h.modelo || '—'}`);
    const u = hist[0];
    ult.innerHTML = `<div class="space-y-1"><div class="font-black text-slate-800 text-sm">${dataHoraBR(u.inicio)}</div><div class="text-[10px] text-slate-500">${rotulo(u)}</div><div class="flex gap-2 mt-1 items-center">${badgeStatusExecucao(u.status)}<span class="text-[10px] text-slate-500">${resumo(u)}</span></div></div>`;
    cont.innerHTML = hist.map(h => `<div class="px-5 py-3 flex items-center justify-between"><div><div class="text-xs font-bold text-slate-800">${dataHoraBR(h.inicio)} <span class="text-slate-400 font-normal">· ${rotulo(h)}</span></div><div class="text-[10px] text-slate-400 mt-0.5">${resumo(h)}</div></div>${badgeStatusExecucao(h.status)}</div>`).join('');
}

// ---------- Fontes de dados abertos (public.fontes_dados) ----------
let _nomesFontes = {};
function nomeFonte(id) { return _nomesFontes[id] || id; }

function renderizarFontesDados(res) {
    const corpo = document.getElementById('fontesDados');
    if (!corpo) return;
    if (res.error) {
        corpo.innerHTML = `<tr><td colspan="6" class="p-5 text-slate-400 text-center italic">Tabela fontes_dados indisponível (rode a migration 7).</td></tr>`;
        return;
    }
    const fontes = res.data || [];
    _nomesFontes = Object.fromEntries(fontes.map(f => [f.id, f.nome.split(' (')[0]]));
    if (!fontes.length) { corpo.innerHTML = `<tr><td colspan="6" class="p-5 text-slate-400 text-center italic">Nenhuma fonte cadastrada.</td></tr>`; return; }
    corpo.innerHTML = fontes.map(f => {
        const auto = f.modo === 'automatica';
        const modo = `<span class="text-[10px] font-black px-2 py-0.5 rounded-full ${auto ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}">${auto ? 'Automática' : 'Manual'}</span>
                      <div class="text-[10px] text-slate-400 mt-1">${escaparHtml(f.frequencia || '')}</div>
                      ${auto ? '' : `<div class="text-[10px] text-slate-500 mt-0.5 font-mono">${escaparHtml(f.como_rodar || '')}</div>`}`;
        const status = f.ultimo_status ? badgeStatusExecucao(f.ultimo_status) : '<span class="text-slate-300">nunca rodou</span>';
        const erro = f.ultimo_resumo && f.ultimo_resumo.erro ? `<div class="text-[10px] text-red-500 mt-1">${escaparHtml(f.ultimo_resumo.erro)}</div>` : '';
        const qtd = f.ultimo_resumo && f.ultimo_resumo.alterados != null ? `<div class="text-[10px] text-slate-400 mt-1">${f.ultimo_resumo.alterados} valores gravados</div>` : '';
        return `<tr class="align-top">
            <td class="px-4 py-3 font-semibold text-slate-800">${escaparHtml(f.nome)}</td>
            <td class="px-4 py-3 text-slate-500 font-mono text-[10px]">${escaparHtml((f.indicadores || []).join(', '))}</td>
            <td class="px-4 py-3">${modo}</td>
            <td class="px-4 py-3 font-bold text-slate-800">${escaparHtml(f.ultimo_periodo || '—')}</td>
            <td class="px-4 py-3 text-slate-500 nowrap">${dataHoraBR(f.ultima_verificacao)}</td>
            <td class="px-4 py-3">${status}${qtd}${erro}</td>
        </tr>`;
    }).join('');
}
