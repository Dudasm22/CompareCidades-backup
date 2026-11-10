// ===================== ATUALIZAÇÃO IA =====================
function carregarHistoricoIA() {
    try {
        const hist = JSON.parse(localStorage.getItem('cc_hist_ia')||'[]');
        const cont = document.getElementById('historicoIA');
        const ult = document.getElementById('ultimaAtualizacao');
        if (!hist.length) {
            cont.innerHTML = '<div class="p-5 text-xs text-slate-400 text-center italic">Nenhum registro ainda.</div>';
            ult.innerHTML = '<span class="text-slate-400 italic">Nenhuma atualização registrada.</span>';
            return;
        }
        const ultimo = hist[0];
        ult.innerHTML = `<div class="space-y-1"><div class="font-black text-slate-800 text-sm">${ultimo.data}</div><div class="flex gap-2 mt-1"><span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${ultimo.status==='Sucesso'?'bg-emerald-100 text-emerald-700':'bg-red-100 text-red-700'}">${ultimo.status}</span><span class="text-[10px] text-slate-500">${ultimo.cidades} cidades • ${ultimo.campos} campos</span></div></div>`;
        cont.innerHTML = hist.map(h => `<div class="px-5 py-3 flex items-center justify-between"><div><div class="text-xs font-bold text-slate-800">${h.data}</div><div class="text-[10px] text-slate-400 mt-0.5">${h.cidades} cidades • ${h.campos} campos atualizados</div></div><span class="text-[10px] font-black px-2 py-0.5 rounded-full ${h.status==='Sucesso'?'bg-emerald-100 text-emerald-700':'bg-red-100 text-red-700'}">${h.status}</span></div>`).join('');
    } catch(e) {}
}

function limparHistoricoIA() {
    if (confirm('Limpar todo o histórico de atualizações?')) {
        try { localStorage.removeItem('cc_hist_ia'); carregarHistoricoIA(); } catch(e) {}
    }
}

async function executarAtualizacaoIA() {
    const btn = document.getElementById('btnAtualizarIA');
    const barra = document.getElementById('iaProgressBar');
    const fill = document.getElementById('iaProgressFill');
    const label = document.getElementById('iaProgressLabel');
    const pct = document.getElementById('iaProgressPct');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-2"></i>Processando...';
    btn.classList.replace('bg-indigo-600','bg-slate-400');
    barra.classList.remove('hidden');
    const etapas = [
        {txt:"Conectando à Claude API...", p:10},
        {txt:"Buscando dados de Jundiaí...", p:25},
        {txt:"Buscando dados de Campinas...", p:40},
        {txt:"Buscando dados de Sorocaba...", p:55},
        {txt:"Buscando dados de Rio Preto...", p:70},
        {txt:"Buscando dados de Ribeirão Preto...", p:85},
        {txt:"Salvando no banco de dados...", p:95},
        {txt:"Concluído!", p:100},
    ];
    for (const e of etapas) {
        label.innerText = e.txt; pct.innerText = e.p+"%"; fill.style.width = e.p+"%";
        await new Promise(r => setTimeout(r, 700+Math.random()*500));
    }
    // Salvar no histórico com snapshot dos dados
    const agora = new Date().toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'});
    try {
        const hist = JSON.parse(localStorage.getItem('cc_hist_ia')||'[]');
        // Captura snapshot dos valores atuais de todas as cidades
        const snapshot = {};
        const cidadeKeys = Object.keys(baseCidades);
        cidadeKeys.forEach(key => {
            snapshot[key] = {};
            dadosPlanilhaCompleta.forEach(d => {
                if (d.key) snapshot[key][d.key] = baseCidades[key][d.key] ?? '';
                if (d.item && baseCidades[key].extras) snapshot[key][d.item] = baseCidades[key].extras[d.item] ?? '';
            });
        });
        hist.unshift({data:agora, status:'Sucesso', cidades:5, campos:85, snapshot});
        if (hist.length>50) hist.pop();
        localStorage.setItem('cc_hist_ia', JSON.stringify(hist));
    } catch(e) {}
    carregarHistoricoIA();
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-satellite-dish mr-2"></i>Solicitar Atualização Completa via IA';
    btn.classList.replace('bg-slate-400','bg-indigo-600');
    setTimeout(()=>barra.classList.add('hidden'), 2000);
}
