// ===================== ESTATÍSTICAS (no banco, de todos os visitantes) =====================
// Identificador aleatório da sessão do navegador (sem dados pessoais).
let _sessaoMemoria = null;
function idSessao() {
    const gerar = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
        : Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    try {
        let s = sessionStorage.getItem('cc_sessao');
        if (!s) { s = gerar(); sessionStorage.setItem('cc_sessao', s); }
        return s;
    } catch (e) {
        return _sessaoMemoria || (_sessaoMemoria = gerar());
    }
}

// Uma vez por sessão do navegador
async function registrarAcesso() {
    if (!sb) return;
    try { if (sessionStorage.getItem('cc_acesso_registrado')) return; } catch (e) {}
    const { error } = await sb.rpc('registrar_acesso', { p_sessao: idSessao() });
    if (error) { console.warn('CompareCidades: falha ao registrar acesso', error.message); return; }
    try { sessionStorage.setItem('cc_acesso_registrado', '1'); } catch (e) {}
}

// Conta a pesquisa e dispara a coleta sob demanda. Retorna o resultado de registrar_pesquisa.
let _ultimaPesquisa = null;
async function registrarPesquisa() {
    if (!sb) return null;
    const A = estado.cidades.A, B = estado.cidades.B;
    if (!A) return null;
    let idB = null;
    if (modoAtual === 2) {
        if (!B) return null;              // comparação só conta com as duas cidades
        if (B.id !== A.id) idB = B.id;
    }
    const chave = `${A.id}|${idB}`;
    if (_ultimaPesquisa === chave) return null;
    _ultimaPesquisa = chave;
    const { data, error } = await sb.rpc('registrar_pesquisa', {
        p_municipio_a: A.id, p_municipio_b: idB, p_sessao: idSessao()
    });
    if (error) { console.warn('CompareCidades: falha ao registrar pesquisa', error.message); return null; }
    return data;
}

// ---------- Painel ----------
function itemRanking(i, texto, total) {
    const cor = i===0?'bg-amber-400':i===1?'bg-slate-300':i===2?'bg-amber-600':'bg-slate-100';
    return `<div class="flex items-center justify-between py-1.5 text-xs"><div class="flex items-center gap-2"><span class="w-5 h-5 rounded-full ${cor} text-slate-900 font-black text-[10px] flex items-center justify-center">${i+1}</span><span class="font-semibold text-slate-700">${escaparHtml(texto)}</span></div><span class="font-black text-slate-900">${total}x</span></div>`;
}
const SEM_DADOS_RANKING = '<div class="text-xs text-slate-400 text-center italic py-4">Sem dados ainda.</div>';

async function carregarStatsAdmin() {
    if (!sb) return;
    const { data, error } = await sb.rpc('estatisticas', { p_de: '2000-01-01' });
    if (error) { console.warn('CompareCidades: falha ao carregar estatísticas', error.message); return; }
    const s = data || {};
    document.getElementById('statAcessos').innerText     = s.acessos || 0;
    document.getElementById('statComparacoes').innerText = s.comparacoes || 0;
    document.getElementById('statPesquisas1').innerText  = s.pesquisas1 || 0;
    document.getElementById('statPesquisas2').innerText  = s.pesquisas2 || 0;
    const c1 = (s.top_cidades || []).slice(0, 5);
    document.getElementById('rankingUma').innerHTML = c1.length
        ? c1.map((c, i) => itemRanking(i, c.nome, c.total)).join('') : SEM_DADOS_RANKING;
    const c2 = (s.top_pares || []).slice(0, 5);
    document.getElementById('rankingDuas').innerHTML = c2.length
        ? c2.map((p, i) => itemRanking(i, `${p.nome_a} × ${p.nome_b}`, p.total)).join('') : SEM_DADOS_RANKING;
}

async function resetarStats() {
    if (!sb) return;
    const { error } = await sb.from('eventos_uso').delete().gt('id', 0);
    if (error) { alert('Não foi possível zerar as estatísticas: ' + error.message); return; }
    _ultimaPesquisa = null;
    carregarStatsAdmin();
}
