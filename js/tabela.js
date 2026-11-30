// ===================== TABELA MESTRE =====================
let modoAtual = 1;
const gruposOcultos = {};
let chavesGrupos = [];

// Pílula verde do seletor 1 Cidade / 2 Cidades: vai até o botão sob o mouse (ou com foco)
// e, sem botão indicado, volta para o modo selecionado.
function moverPilulaEscopo(botao) {
    const pilula = document.getElementById('pilulaEscopo');
    if (!pilula) return;
    const alvo = botao || document.getElementById(modoAtual === 2 ? 'btn2Cidades' : 'btn1Cidade');
    pilula.style.left  = alvo.offsetLeft + 'px';
    pilula.style.width = alvo.offsetWidth + 'px';
    document.querySelectorAll('#seletorEscopo .btn-escopo').forEach(b => b.classList.toggle('sob-pilula', b === alvo));
}
// posição inicial e quando a largura muda (fonte carregando, tela girando)
(function () {
    const sel = document.getElementById('seletorEscopo');
    if (!sel) return;
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => moverPilulaEscopo()).observe(sel);
    else window.addEventListener('load', () => moverPilulaEscopo());
})();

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
    return `${escaparHtml(textoDoValor(v, ind))}${info}${avisoPrecoAntigo(v, ind)}`;
}

// Preço (indicador da IA que veio de fonte gratuita) com mais de 6 meses: mostra o mês
// embaixo do valor, ex.: Pouso Alegre saiu da pesquisa da ANP e tem gasolina de jun/2024.
// Dados de censo/anuais (IBGE, IDHM…) não entram: não são preço e mudam devagar.
const MESES_CURTOS = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
function avisoPrecoAntigo(v, ind) {
    if (ind.origem !== 'ia' || !/^\d{4}-\d{2}/.test(v.data_referencia || '')) return '';
    const [ano, mes] = v.data_referencia.slice(0, 7).split('-').map(Number);
    const hoje = new Date();
    const idadeMeses = (hoje.getFullYear() - ano) * 12 + (hoje.getMonth() + 1 - mes);
    if (idadeMeses <= 6) return '';
    const rotulo = `${MESES_CURTOS[mes - 1]}/${ano}`;
    return `<span class="block text-[10px] font-normal text-amber-600" title="Último preço publicado para esta cidade é de ${rotulo}; será atualizado pela coleta.">preço de ${rotulo}</span>`;
}

// Célula dos gastos estimados: undefined = sem parâmetros/cidade; null = falta o preço da
// cidade; faltando > 0 = total parcial (soma só o que tem preço)
function celulaGasto(v, faltando) {
    if (v === undefined) return '<span class="text-slate-300">—</span>';
    if (v === null) return '<span class="text-slate-400 italic font-normal nowrap" title="A cidade ainda não tem esse preço">sem dado</span>';
    if (faltando > 0) {
        const dica = `Parcial: ${faltando} ${faltando === 1 ? 'item ficou' : 'itens ficaram'} sem preço nesta cidade e não entra${faltando === 1 ? '' : 'm'} na soma`;
        return `${formatarReal(v)}<span class="block text-[10px] font-normal text-amber-600" title="${escaparHtml(dica)}">parcial (${faltando} sem dado)</span>`;
    }
    return formatarReal(v);
}

// Resumo ao vivo no fim do questionário: total mensal de cada cidade e o que ficou sem preço.
// (O detalhe item a item fica no bloco "Gastos Estimados", no fim da tabela.)
const NOMES_GASTOS = {
    aluguel: 'aluguel', agua: 'água', energia: 'energia', internet: 'internet',
    comb_carros: 'combustível do carro', ipva_seg: 'IPVA e seguro', comb_motos: 'combustível da moto',
    transp_pub: 'transporte público', escola: 'escola', faculdade: 'faculdade',
    mercado: 'mercado', restaurante: 'restaurante', plano_saude: 'plano de saúde'
};
function atualizarResumoGastos(cidades) {
    const box = document.getElementById('resumoGastos');
    if (!box) return;
    if (!cidades.length) { box.innerHTML = 'Escolha uma cidade no topo da página para ver o total estimado.'; return; }
    if (cidades.some(c => !c.gastos)) { box.innerHTML = 'Os parâmetros do cálculo ainda não foram carregados.'; return; }
    const linhas = cidades.map(({ cidade, gastos }) => {
        const faltam = Object.keys(NOMES_GASTOS).filter(k => gastos[k] === null).map(k => NOMES_GASTOS[k]);
        const aviso = faltam.length
            ? `<span class="block text-[11px] text-amber-700 mt-0.5">Parcial — ainda sem preço nesta cidade: ${escaparHtml(faltam.join(', '))}.</span>`
            : '';
        return `<div><span class="font-bold text-slate-800">${escaparHtml(rotuloCidade(cidade))}:</span>
            <span class="font-black text-indigo-700 text-sm">${formatarReal(gastos.gastoTotal)}</span><span class="text-slate-400"> /mês</span>${aviso}</div>`;
    }).join('');
    box.innerHTML = `<div class="flex items-center justify-between gap-3 mb-2">
            <span class="font-black text-slate-700 uppercase tracking-wide"><i class="fa-solid fa-calculator text-indigo-500 mr-1"></i> Total mensal estimado</span>
            <button type="button" onclick="document.getElementById('blocoGastos')?.scrollIntoView({behavior:'smooth', block:'start'})"
                class="text-indigo-600 font-bold hover:underline cursor-pointer">ver detalhes <i class="fa-solid fa-arrow-down text-[10px]"></i></button>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">${linhas}</div>
        <p class="text-[10px] text-slate-400 mt-2">Atualiza enquanto você preenche. Preços que ainda não temos ficam de fora da soma.</p>`;
}

function inicializarTabelaMestre() {
    const corpo = document.getElementById("tblCorpoMestre");
    const A = estado.cidades.A;
    const B = modoAtual === 2 ? estado.cidades.B : null;
    if (!A || !estado.carregado || estado.erro) atualizarResumoGastos([]);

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
    atualizarResumoGastos([{ cidade: A, gastos: gastosA }].concat(B ? [{ cidade: B, gastos: gastosB }] : []));

    const html = [];
    let ultimoBloco = "", ultimoSubbloco = "";
    chavesGrupos = [];

    estado.indicadores.forEach(ind => {
        if (ind.bloco !== ultimoBloco) {
            ultimoBloco = ind.bloco;
            ultimoSubbloco = "";
            const cor = ultimoBloco==="Informações Gerais"?"bg-indigo-950":(ultimoBloco==="Custos"?"bg-amber-700":"bg-emerald-900");
            const idBloco = ultimoBloco === "Gastos Estimados" ? ' id="blocoGastos" style="scroll-margin-top:7rem"' : '';
            html.push(`<tr${idBloco} class="${cor} text-white font-black text-xs uppercase tracking-wider"><td colspan="7" class="p-3 pl-6">${escaparHtml(ultimoBloco)}</td></tr>`);
        }
        const chaveGrupo = `${ind.bloco}__${ind.subbloco}`;
        if (ind.subbloco !== ultimoSubbloco) {
            ultimoSubbloco = ind.subbloco;
            if (!gruposOcultos.hasOwnProperty(chaveGrupo)) gruposOcultos[chaveGrupo] = false;
            const idx = chavesGrupos.push(chaveGrupo) - 1;
            const ic = gruposOcultos[chaveGrupo]?'fa-chevron-right':'fa-chevron-down';
            html.push(`<tr onclick="toggleGrupo(${idx})" class="bg-slate-100 font-bold text-slate-800 text-[11px] uppercase tracking-wide cursor-pointer hover:bg-slate-200 transition-all select-none"><td colspan="7" class="p-2 pl-6"><div class="flex items-center justify-between"><span>${escaparHtml(ultimoSubbloco)}</span><i class="fa-solid ${ic} text-slate-500 text-[10px] mr-2"></i></div></td></tr>`);
        }
        const ocultarClasse = gruposOcultos[chaveGrupo] ? 'hidden' : '';

        let celA, celB, difAbs = '-', difPct = '-';
        if (ind.origem === 'calculado') {
            // null = falta o preço da cidade para esse item ("sem dado", não R$ 0,00);
            // total parcial = somou só os itens que têm preço (não dá para comparar)
            const ehTotal = ind.calculo === 'gastoTotal';
            const vA = gastosA ? gastosA[ind.calculo] : undefined;
            const vB = gastosB ? gastosB[ind.calculo] : undefined;
            const parcialA = ehTotal && gastosA?.gastoFaltando > 0;
            const parcialB = ehTotal && gastosB?.gastoFaltando > 0;
            celA = celulaGasto(vA, parcialA ? gastosA.gastoFaltando : 0);
            celB = celulaGasto(vB, parcialB ? gastosB.gastoFaltando : 0);
            if (vA != null && vB != null && !parcialA && !parcialB) { const d = calcularDiferenca(vA, vB); difAbs = d.dif_abs; difPct = d.dif_pct; }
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
    document.getElementById('btn1Cidade').classList.toggle('ativo', modo===1);
    document.getElementById('btn2Cidades').classList.toggle('ativo', modo===2);
    moverPilulaEscopo();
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

// ===================== EXPORTAR (.xlsx) =====================
// Gera um .xlsx de verdade com o SheetJS (carregado no index.html). Antes era o HTML da
// tabela salvo como .xls, e o Excel avisava "formato e extensão não correspondem".
// Monta a planilha a partir dos dados (não da tela): inclui grupos recolhidos, sai sem
// ícones e com números de verdade (dá para somar/ordenar no Excel).

// Valor de uma célula: número quando o banco tem número puro; senão o texto exibido; vazio sem valor
function valorPlanilha(v, ind) {
    if (!v || v.status !== 'publicado') return '';
    if ((v.valor_exibicao == null || v.valor_exibicao === '') && v.valor_num != null && v.valor_num !== '') {
        const n = Number(v.valor_num);
        if (!isNaN(n)) return n;
    }
    const t = textoDoValor(v, ind);
    return t === '—' ? '' : t;
}

function exportarTabelaParaExcel() {
    if (typeof XLSX === 'undefined') { alert('Não foi possível carregar o gerador de Excel. Recarregue a página e tente de novo.'); return; }
    const A = estado.cidades.A;
    if (!estado.carregado || !A) { alert('Escolha uma cidade no topo da página antes de exportar.'); return; }
    const B = modoAtual === 2 ? estado.cidades.B : null;

    const valoresA = estado.valores[A.id] || {};
    const valoresB = B ? (estado.valores[B.id] || {}) : {};
    const params = estado.parametros;
    const quest = obterQuestionario();
    const gastosA = params ? calcularGastosEstimados(valoresA, quest, params) : null;
    const gastosB = params && B ? calcularGastosEstimados(valoresB, quest, params) : null;

    const cab = ['Bloco', 'Grupo', 'Indicador', 'Unidade', rotuloCidade(A)];
    if (B) cab.push(rotuloCidade(B), 'Diferença (B − A)', 'Diferença %');
    cab.push(`Fonte — ${A.nome}`, `Referência — ${A.nome}`);
    if (B) cab.push(`Fonte — ${B.nome}`, `Referência — ${B.nome}`);
    const linhas = [cab];
    const colDif = B ? 6 : -1, colPct = B ? 7 : -1;

    const fonte = v => (v && v.status === 'publicado') ? (v.fonte_nome || '') : '';
    const refer = v => (v && v.status === 'publicado' && v.data_referencia) ? formatarData(v.data_referencia) : '';

    estado.indicadores.forEach(ind => {
        let a, b, vA = null, vB = null, notaA = '', notaB = '', parcial = false;
        if (ind.origem === 'calculado') {
            // null = falta o preço da cidade ("sem dado"); total parcial não entra na diferença
            const gasto = g => !g ? '' : (g[ind.calculo] === null ? 'sem dado' : g[ind.calculo]);
            const nota  = g => (g && ind.calculo === 'gastoTotal' && g.gastoFaltando > 0)
                ? `parcial: ${g.gastoFaltando} ${g.gastoFaltando === 1 ? 'item' : 'itens'} sem dado` : '';
            a = gasto(gastosA); b = B ? gasto(gastosB) : '';
            notaA = nota(gastosA); notaB = B ? nota(gastosB) : '';
            parcial = !!(notaA || notaB);
        } else {
            vA = valoresA[ind.chave]; vB = valoresB[ind.chave];
            a = valorPlanilha(vA, ind);
            b = B ? valorPlanilha(vB, ind) : '';
        }
        const linha = [ind.bloco, ind.subbloco, ind.nome, ind.unidade || '', a];
        if (B) {
            let dif = '', pct = '';
            const nA = typeof a === 'number' ? a : paraNumeroGenerico(a);
            const nB = typeof b === 'number' ? b : paraNumeroGenerico(b);
            if ((ind.origem === 'calculado' || ind.comparavel) && !parcial && a !== '' && b !== '' && !isNaN(nA) && !isNaN(nB)) {
                dif = Math.round((nB - nA) * 100) / 100;
                if (nA !== 0) pct = (nB - nA) / Math.abs(nA);
            }
            linha.push(b, dif, pct);
        }
        linha.push(notaA || fonte(vA), refer(vA));
        if (B) linha.push(notaB || fonte(vB), refer(vB));
        linhas.push(linha);
    });

    const ws = XLSX.utils.aoa_to_sheet(linhas);
    // formatos: números com separador de milhar; diferença % como porcentagem
    const faixa = XLSX.utils.decode_range(ws['!ref']);
    for (let r = 1; r <= faixa.e.r; r++) {
        for (let c = 4; c <= (B ? 7 : 4); c++) {
            const cel = ws[XLSX.utils.encode_cell({ r, c })];
            if (!cel || cel.t !== 'n') continue;
            cel.z = c === colPct ? '0.00%' : (c === colDif ? '+#,##0.00;-#,##0.00;0' : '#,##0.##');
        }
    }
    const larguras = [14, 22, 34, 10, 18];
    if (B) larguras.push(18, 16, 12);
    larguras.push(30, 12);
    if (B) larguras.push(30, 12);
    ws['!cols'] = larguras.map(wch => ({ wch }));
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 0, c: cab.length - 1 } }) };

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Comparativo');
    const nomeArq = (B ? `Comparativo_${A.nome}_x_${B.nome}` : `Dados_${A.nome}`)
        .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_]+/g, '_') + '.xlsx';
    XLSX.writeFile(wb, nomeArq);
}
