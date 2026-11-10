// ===================== ESTATÍSTICAS =====================
function registrarAcesso() {
    try {
        const stats = JSON.parse(localStorage.getItem('cc_stats')||'{"acessos":0,"pesquisas1":0,"pesquisas2":0,"comparacoes":0,"cidades1":{},"pares2":{}}');
        stats.acessos = (stats.acessos||0)+1;
        localStorage.setItem('cc_stats', JSON.stringify(stats));
    } catch(e) {}
}

let _ultimaPesquisa = null;
function registrarPesquisa(cidA, cidB) {
    try {
        const chave = modoAtual===1 ? cidA : `${cidA}|${cidB}`;
        if (_ultimaPesquisa === chave) return;
        _ultimaPesquisa = chave;
        const stats = JSON.parse(localStorage.getItem('cc_stats')||'{"acessos":0,"pesquisas1":0,"pesquisas2":0,"comparacoes":0,"cidades1":{},"pares2":{}}');
        if (modoAtual===1) {
            stats.pesquisas1 = (stats.pesquisas1||0)+1;
            stats.cidades1 = stats.cidades1||{};
            stats.cidades1[cidA] = (stats.cidades1[cidA]||0)+1;
        } else {
            stats.pesquisas2 = (stats.pesquisas2||0)+1;
            stats.comparacoes = (stats.comparacoes||0)+1;
            stats.pares2 = stats.pares2||{};
            stats.pares2[chave] = (stats.pares2[chave]||0)+1;
        }
        localStorage.setItem('cc_stats', JSON.stringify(stats));
    } catch(e) {}
}

function carregarStatsAdmin() {
    try {
        const stats = JSON.parse(localStorage.getItem('cc_stats')||'{"acessos":0,"pesquisas1":0,"pesquisas2":0,"comparacoes":0,"cidades1":{},"pares2":{}}');
        document.getElementById('statAcessos').innerText = stats.acessos||0;
        document.getElementById('statComparacoes').innerText = stats.comparacoes||0;
        document.getElementById('statPesquisas1').innerText = stats.pesquisas1||0;
        document.getElementById('statPesquisas2').innerText = stats.pesquisas2||0;
        // Ranking 1 cidade
        const c1 = Object.entries(stats.cidades1||{}).sort((a,b)=>b[1]-a[1]).slice(0,5);
        const r1 = document.getElementById('rankingUma');
        r1.innerHTML = c1.length ? c1.map(([k,v],i) => `<div class="flex items-center justify-between py-1.5 text-xs"><div class="flex items-center gap-2"><span class="w-5 h-5 rounded-full ${i===0?'bg-amber-400':i===1?'bg-slate-300':i===2?'bg-amber-600':'bg-slate-100'} text-slate-900 font-black text-[10px] flex items-center justify-center">${i+1}</span><span class="font-semibold text-slate-700">${baseCidades[k]?.nome||k}</span></div><span class="font-black text-slate-900">${v}x</span></div>`).join('') : '<div class="text-xs text-slate-400 text-center italic py-4">Sem dados ainda.</div>';
        // Ranking pares
        const c2 = Object.entries(stats.pares2||{}).sort((a,b)=>b[1]-a[1]).slice(0,5);
        const r2 = document.getElementById('rankingDuas');
        r2.innerHTML = c2.length ? c2.map(([k,v],i) => { const [a,b]=k.split('|'); return `<div class="flex items-center justify-between py-1.5 text-xs"><div class="flex items-center gap-2"><span class="w-5 h-5 rounded-full ${i===0?'bg-amber-400':i===1?'bg-slate-300':i===2?'bg-amber-600':'bg-slate-100'} text-slate-900 font-black text-[10px] flex items-center justify-center">${i+1}</span><span class="font-semibold text-slate-700">${baseCidades[a]?.nome?.split('/')[0]||a} × ${baseCidades[b]?.nome?.split('/')[0]||b}</span></div><span class="font-black text-slate-900">${v}x</span></div>`; }).join('') : '<div class="text-xs text-slate-400 text-center italic py-4">Sem dados ainda.</div>';
    } catch(e) {}
}

function resetarStats() {
    try { localStorage.removeItem('cc_stats'); _ultimaPesquisa=null; carregarStatsAdmin(); } catch(e) {}
}
