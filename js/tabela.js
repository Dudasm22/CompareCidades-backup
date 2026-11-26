// ===================== TABELA MESTRE =====================
let modoAtual = 1;
const gruposOcultos = {};
let chavesGrupos = [];

const CLASSE_BTN_ATIVO   = "px-4 py-1.5 font-bold rounded-md bg-white text-indigo-600 shadow-sm cursor-pointer transition-all";
const CLASSE_BTN_INATIVO = "px-4 py-1.5 font-bold rounded-md text-slate-300 hover:text-white cursor-pointer transition-all";

function rotuloCidade(c) { return c ? `${c.nome} / ${c.uf}` : ''; }

function linhaAviso(texto, icone = 'fa-location-dot', cor = 'text-slate-400') {
    return `<tr><td colspan="7" class="p-10 text-center ${cor}">
        <i class="fa-solid ${icone} text-2xl mb-3 block opacity-60"></i>
        <span class="text-sm font-semibold">${escaparHtml(texto)}</span></td></tr>`;
}

// Texto de exibição de um valor do banco
function textoDoValor(v, ind) {
    if (v.valor_exibicao != null && v.valor_exibicao !== '') return v.valor_exibicao;
    if (v.valor_texto != null && v.valor_texto !== '') return v.valor_texto;
    if (v.valor_num == null) return '—';
    const n = Number(v.valor_num);
    if (ind.tipo === 'moeda') return formatarReal(n);
    if (ind.tipo === 'percentual') return n.toLocaleString('pt-BR', {maximumFractionDigits:4}) + '%';
    return n.toLocaleString('pt-BR', {maximumFractionDigits:3});
}

// Célula de valor: "—", "em breve", "coletando…" ou valor + ⓘ com fonte e data.
// Indicadores da IA (origem 'ia') sem valor: "em breve" enquanto a coleta com IA estiver
// desligada (configuracoes.coleta_ia_ativa = false); ligada, "coletando…" com a cidade na fila.
// Os de fonte aberta (IBGE, Anatel, TSE, DATASUS, cálculos…) vazios mostram "—".
const CELULA_VAZIA = '<span class="text-slate-300">—</span>';
const CELULA_EM_BREVE = '<span class="text-slate-400 italic font-normal nowrap" title="Este dado ainda não tem fonte pública gratuita; será coletado em breve.">em breve</span>';
function celulaValor(v, ind) {
    const semValor = !v || v.status === 'erro' || v.status === 'coletando';
    if (semValor) {
        if (ind.origem !== 'ia') return CELULA_VAZIA;
        if (!estado.coletaIaAtiva) return CELULA_EM_BREVE;
        if (v && v.status === 'coletando')
            return '<span class="text-slate-400 italic font-normal nowrap"><i class="fa-solid fa-spinner fa-spin mr-1 text-[10px]"></i>coletando…</span>';
        return CELULA_VAZIA;
    }
    const dica = [
        'Fonte: ' + (v.fonte_nome || '—'),
        'Referência: ' + formatarData(v.data_referencia),
        'Atualizado em: ' + formatarData(v.coletado_em)
    ].join('\n');
    const url = /^https?:\/\//i.test(v.fonte_url || '') ? v.fonte_url : null;
    const icone = '<i class="fa-solid fa-circle-info text-[10px]"></i>';
    const info = url
        ? `<a href="${escaparHtml(url)}" target="_blank" rel="noopener noreferrer" title="${escaparHtml(dica)}" class="ml-1 text-slate-300 hover:text-indigo-500 transition">${icone}</a>`
        : `<span title="${escaparHtml(dica)}" class="ml-1 text-slate-300 cursor-help">${icone}</span>`;
    return `${escaparHtml(textoDoValor(v, ind))}${info}`;
}

function inicializarTabelaMestre() {
    const corpo = document.getElementById("tblCorpoMestre");
    const A = estado.cidades.A;
    const B = modoAtual === 2 ? estado.cidades.B : null;

    document.getElementById("lblHeaderA").innerText = A ? rotuloCidade(A) : 'Cidade A';
    document.getElementById("lblHeaderB").innerText = estado.cidades.B ? rotuloCidade(estado.cidades.B) : 'Cidade B';

    if (estado.erro) { corpo.innerHTML = linhaAviso(estado.erro, 'fa-triangle-exclamation', 'text-red-500'); alternarEscopo(modoAtual, false); return; }
    if (!estado.carregado) { corpo.innerHTML = linhaAviso('Carregando dados…', 'fa-spinner fa-spin'); alternarEscopo(modoAtual, false); return; }
    if (!A) { corpo.innerHTML = linhaAviso('Escolha uma cidade no topo da página para ver os dados.'); alternarEscopo(modoAtual, false); return; }

    const valoresA = estado.valores[A.id] || {};
    const valoresB = B ? (estado.valores[B.id] || {}) : {};
    const params = estado.parametros;
    const quest = obterQuestionario();
    const gastosA = params ? calcularGastosEstimados(valoresA, quest, params) : null;
    const gastosB = params && B ? calcularGastosEstimados(valoresB, quest, params) : null;

    const html = [];
    let ultimoBloco = "", ultimoSubbloco = "";
    chavesGrupos = [];

    estado.indicadores.forEach(ind => {
        if (ind.bloco !== ultimoBloco) {
            ultimoBloco = ind.bloco;
            ultimoSubbloco = "";
            const cor = ultimoBloco==="Informações Gerais"?"bg-indigo-950":(ultimoBloco==="Custos"?"bg-amber-700":"bg-emerald-900");
            html.push(`<tr class="${cor} text-white font-black text-xs uppercase tracking-wider"><td colspan="7" class="p-3 pl-6">${escaparHtml(ultimoBloco)}</td></tr>`);
        }
        const chaveGrupo = `${ind.bloco}__${ind.subbloco}`;
        if (ind.subbloco !== ultimoSubbloco) {
            ultimoSubbloco = ind.subbloco;
            if (!gruposOcultos.hasOwnProperty(chaveGrupo)) gruposOcultos[chaveGrupo] = false;
            const idx = chavesGrupos.push(chaveGrupo) - 1;
            const ic = gruposOcultos[chaveGrupo]?'fa-chevron-right':'fa-chevron-down';
            html.push(`<tr onclick="toggleGrupo(${idx})" class="bg-slate-100 font-bold text-slate-800 text-[11px] uppercase tracking-wide cursor-pointer hover:bg-slate-200 transition-all select-none"><td colspan="7" class="p-2 pl-6 flex items-center justify-between"><span>${escaparHtml(ultimoSubbloco)}</span><i class="fa-solid ${ic} text-slate-500 text-[10px] mr-2"></i></td></tr>`);
        }
        const ocultarClasse = gruposOcultos[chaveGrupo] ? 'hidden' : '';

        let celA, celB, difAbs = '-', difPct = '-';
        if (ind.origem === 'calculado') {
            const vA = gastosA ? (gastosA[ind.calculo] ?? 0) : null;
            const vB = gastosB ? (gastosB[ind.calculo] ?? 0) : null;
            celA = vA == null ? '<span class="text-slate-300">—</span>' : formatarReal(vA);
            celB = vB == null ? '<span class="text-slate-300">—</span>' : formatarReal(vB);
            if (vA != null && vB != null) { const d = calcularDiferenca(vA, vB); difAbs = d.dif_abs; difPct = d.dif_pct; }
        } else {
            const vA = valoresA[ind.chave], vB = valoresB[ind.chave];
            celA = celulaValor(vA, ind);
            celB = B ? celulaValor(vB, ind) : '<span class="text-slate-300">—</span>';
            if (ind.comparavel && vA?.status === 'publicado' && vB?.status === 'publicado') {
                const nA = vA.valor_num != null ? Number(vA.valor_num) : paraNumeroGenerico(textoDoValor(vA, ind));
                const nB = vB.valor_num != null ? Number(vB.valor_num) : paraNumeroGenerico(textoDoValor(vB, ind));
                if (!isNaN(nA) && !isNaN(nB)) { const d = calcularDiferenca(nA, nB, formatarNumeroGenerico); difAbs = d.dif_abs; difPct = d.dif_pct; }
            }
        }
        html.push(`<tr class="row-hover transition-colors ${ocultarClasse}"><td class="p-2.5 pl-8 text-slate-400 font-medium">${escaparHtml(ind.subbloco)}</td><td class="p-2.5 font-semibold text-slate-900">${escaparHtml(ind.nome)}</td><td class="p-2.5 text-center text-slate-400">${escaparHtml(ind.unidade)}</td><td class="p-2.5 text-right font-medium">${celA}</td><td class="p-2.5 text-right font-medium colCidadeB">${celB}</td><td class="p-2.5 text-right text-indigo-600 font-bold nowrap colComp">${difAbs}</td><td class="p-2.5 text-right text-indigo-600 font-bold nowrap colComp">${difPct}</td></tr>`);
    });

    corpo.innerHTML = html.join('');
    alternarEscopo(modoAtual, false);
}

function toggleGrupo(idx) {
    const chave = chavesGrupos[idx];
    if (chave == null) return;
    gruposOcultos[chave] = !gruposOcultos[chave];
    inicializarTabelaMestre();
}

function toggleQuestionario() {
    const painel = document.getElementById('painelQuestionario');
    const icone  = document.getElementById('iconoQ');
    const aberto = painel.style.display !== 'none';
    painel.style.display = aberto ? 'none' : '';
    icone.style.transform = aberto ? 'rotate(-90deg)' : '';
}

function alternarEscopo(modo, rerender=true) {
    const mudou = modoAtual !== modo;
    modoAtual = modo;
    const boxB   = document.getElementById('boxCidadeB');
    const colsB  = document.querySelectorAll('.colCidadeB');
    const colsComp = document.querySelectorAll('.colComp');
    document.getElementById('btn1Cidade').className  = modo===1 ? CLASSE_BTN_ATIVO : CLASSE_BTN_INATIVO;
    document.getElementById('btn2Cidades').className = modo===2 ? CLASSE_BTN_ATIVO : CLASSE_BTN_INATIVO;
    if (modo===1) {
        if(boxB) boxB.classList.add('hidden');
        colsB.forEach(el=>el.style.display='none'); colsComp.forEach(el=>el.style.display='none');
    } else {
        if(boxB) boxB.classList.remove('hidden');
        colsB.forEach(el=>el.style.display='table-cell'); colsComp.forEach(el=>el.style.display='table-cell');
    }
    if (rerender) {
        if (mudou) aoMudarSelecao();
        else inicializarTabelaMestre();
    }
}

// Cidades que estão na tela agora
function idsSelecionados() {
    const ids = [];
    if (estado.cidades.A) ids.push(estado.cidades.A.id);
    if (modoAtual === 2 && estado.cidades.B && !ids.includes(estado.cidades.B.id)) ids.push(estado.cidades.B.id);
    return ids;
}

// Chamado quando muda Cidade A, Cidade B ou o modo 1/2 cidades
async function aoMudarSelecao() {
    if (!sb || !estado.carregado) return;
    const ids = idsSelecionados();
    sincronizarAssinaturas(ids);
    try {
        await Promise.all(ids.filter(id => !estado.valores[id]).map(carregarValores));
    } catch (e) {
        console.warn('CompareCidades: falha ao carregar valores', e);
    }
    inicializarTabelaMestre();

    // Conta a pesquisa e coloca na fila de coleta quem precisa;
    // recarrega para mostrar os campos que passaram a "coletando…"
    const r = await registrarPesquisa();
    if (r && ((r.sob_demanda || 0) + (r.rotina || 0)) > 0) {
        try { await Promise.all(ids.map(carregarValores)); } catch (e) { console.warn(e); }
        inicializarTabelaMestre();
    }
}

function exportarTabelaParaExcel() {
    const tabela = document.getElementById("tabelaMestreDados");
    const blob = new Blob([tabela.outerHTML],{type:"application/vnd.ms-excel;charset=utf-8;"});
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.setAttribute("download","Comparativo_Mestre_Cidades.xls");
    document.body.appendChild(link); link.click(); document.body.removeChild(link);
}
