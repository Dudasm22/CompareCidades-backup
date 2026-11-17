// ===================== ATUALIZAÇÃO IA (painel) =====================
// Mostra os números reais do banco e o histórico de public.execucoes.
// O disparo da coleta (Edge Function) entra na próxima etapa.
function badgeStatusExecucao(status) {
    const ok = status === 'sucesso';
    const cor = ok ? 'bg-emerald-100 text-emerald-700'
              : status === 'rodando' ? 'bg-indigo-100 text-indigo-700'
              : status === 'parcial' ? 'bg-amber-100 text-amber-700'
              : 'bg-red-100 text-red-700';
    return `<span class="text-[10px] font-black px-2 py-0.5 rounded-full ${cor}">${escaparHtml(status)}</span>`;
}
function dataHoraBR(iso) {
    return iso ? new Date(iso).toLocaleString('pt-BR', {timeZone:'America/Sao_Paulo'}) : '—';
}

async function carregarHistoricoIA() {
    if (!sb) return;
    const cont = document.getElementById('historicoIA');
    const ult  = document.getElementById('ultimaAtualizacao');
    const [mun, ind, exe] = await Promise.all([
        sb.from('municipios').select('id', { count: 'exact', head: true }),
        sb.from('indicadores').select('id', { count: 'exact', head: true }).eq('origem', 'ia'),
        sb.from('execucoes')
          .select('id,origem,status,inicio,municipios,campos_consultados,campos_alterados,custo_usd')
          .order('inicio', { ascending: false }).limit(50)
    ]);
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
    const resumo = h => `${h.municipios||0} cidade(s) • ${h.campos_alterados||0} de ${h.campos_consultados||0} campos alterados • US$ ${Number(h.custo_usd||0).toFixed(4)}`;
    const u = hist[0];
    ult.innerHTML = `<div class="space-y-1"><div class="font-black text-slate-800 text-sm">${dataHoraBR(u.inicio)}</div><div class="flex gap-2 mt-1 items-center">${badgeStatusExecucao(u.status)}<span class="text-[10px] text-slate-500">${resumo(u)}</span></div></div>`;
    cont.innerHTML = hist.map(h => `<div class="px-5 py-3 flex items-center justify-between"><div><div class="text-xs font-bold text-slate-800">${dataHoraBR(h.inicio)} <span class="text-slate-400 font-normal">· ${escaparHtml(h.origem)}</span></div><div class="text-[10px] text-slate-400 mt-0.5">${resumo(h)}</div></div>${badgeStatusExecucao(h.status)}</div>`).join('');
}
