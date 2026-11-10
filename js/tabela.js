// ===================== TABELA MESTRE =====================
let modoAtual = 1;
const gruposOcultos = {};

function inicializarTabelaMestre() {
    const corpo = document.getElementById("tblCorpoMestre");
    corpo.innerHTML = "";
    let ultimoSubbloco = "", ultimoBloco = "";
    const cidadeAKey = document.getElementById("selCidadeA").value;
    const cidadeBKey = document.getElementById("selCidadeB").value;
    document.getElementById("lblHeaderA").innerText = baseCidades[cidadeAKey].nome;
    document.getElementById("lblHeaderB").innerText = baseCidades[cidadeBKey].nome;
    // labels removidos (painel antigo substituído pelo questionário)
    const quest = obterQuestionario();
    const gastosA = calcularGastosEstimados(cidadeAKey, quest);
    const gastosB = calcularGastosEstimados(cidadeBKey, quest);
    dadosPlanilhaCompleta.forEach(dado => {
        const _ = false; // removido toggle antigo
        if (dado.block !== ultimoBloco) {
            ultimoBloco = dado.block;
            const cor = ultimoBloco==="Informações Gerais"?"bg-indigo-950":(ultimoBloco==="Custos"?"bg-amber-700":"bg-emerald-900");
            corpo.innerHTML += `<tr class="${cor} text-white font-black text-xs uppercase tracking-wider"><td colspan="7" class="p-3 pl-6">${ultimoBloco}</td></tr>`;
        }
        const chaveGrupo = `${dado.block}__${dado.subblock}`;
        if (dado.subblock !== ultimoSubbloco) {
            ultimoSubbloco = dado.subblock;
            if (!gruposOcultos.hasOwnProperty(chaveGrupo)) gruposOcultos[chaveGrupo] = false;
            const ic = gruposOcultos[chaveGrupo]?'fa-chevron-right':'fa-chevron-down';
            corpo.innerHTML += `<tr onclick="toggleGrupo('${chaveGrupo}')" class="bg-slate-100 font-bold text-slate-800 text-[11px] uppercase tracking-wide cursor-pointer hover:bg-slate-200 transition-all select-none"><td colspan="7" class="p-2 pl-6 flex items-center justify-between"><span>${ultimoSubbloco}</span><i class="fa-solid ${ic} text-slate-500 text-[10px] mr-2"></i></td></tr>`;
        }
        const ocultarClasse = gruposOcultos[chaveGrupo] ? 'hidden' : '';
        let estiloExtra = "row-hover transition-colors";
        if (dado.subblock==="Receita") estiloExtra = "bg-blue-50/60 font-semibold text-blue-950";
        if (dado.item.startsWith("Resultado Absoluto")) estiloExtra = "bg-emerald-50 font-bold text-emerald-950 text-xs";
        if (dado.item.startsWith("Valor Final")) estiloExtra = "bg-indigo-50 font-bold text-indigo-950";
        let exibicaoA, exibicaoB, difAbs, difPct;
        if (dado.isCalc) {
            const vA = gastosA[dado.calc]??0, vB = gastosB[dado.calc]??0;
            exibicaoA = formatarReal(vA); exibicaoB = formatarReal(vB);
            const d = calcularDiferenca(vA,vB); difAbs=d.dif_abs; difPct=d.dif_pct;
        } else {
            exibicaoA = dado.key ? baseCidades[cidadeAKey][dado.key] : (baseCidades[cidadeAKey].extras?.[dado.item] ?? "-");
            exibicaoB = dado.key ? baseCidades[cidadeBKey][dado.key] : (baseCidades[cidadeBKey].extras?.[dado.item] ?? "-");
            const ehComp = !UNIDADES_SEM_DIFF.has(dado.unit) && !ITENS_SEM_DIFF.has(dado.item);
            const nA = ehComp ? paraNumeroGenerico(exibicaoA) : NaN;
            const nB = ehComp ? paraNumeroGenerico(exibicaoB) : NaN;
            if (!isNaN(nA) && !isNaN(nB)) { const d=calcularDiferenca(nA,nB,formatarNumeroGenerico); difAbs=d.dif_abs; difPct=d.dif_pct; }
            else { difAbs="-"; difPct="-"; }
        }
        corpo.innerHTML += `<tr class="${estiloExtra} ${ocultarClasse}"><td class="p-2.5 pl-8 text-slate-400 font-medium">${dado.subblock}</td><td class="p-2.5 font-semibold text-slate-900">${dado.item}</td><td class="p-2.5 text-center text-slate-400">${dado.unit}</td><td class="p-2.5 text-right font-medium">${exibicaoA||'-'}</td><td class="p-2.5 text-right font-medium colCidadeB">${exibicaoB||'-'}</td><td class="p-2.5 text-right text-indigo-600 font-bold nowrap colComp">${difAbs||'-'}</td><td class="p-2.5 text-right text-indigo-600 font-bold nowrap colComp">${difPct||'-'}</td></tr>`;
    });
    alternarEscopo(modoAtual, false);
    registrarPesquisa(cidadeAKey, cidadeBKey);
}

function toggleGrupo(chave) { gruposOcultos[chave]=!gruposOcultos[chave]; inicializarTabelaMestre(); }

function toggleQuestionario() {
    const painel = document.getElementById('painelQuestionario');
    const icone  = document.getElementById('iconoQ');
    const aberto = painel.style.display !== 'none';
    painel.style.display = aberto ? 'none' : '';
    icone.style.transform = aberto ? 'rotate(-90deg)' : '';
}

function alternarEscopo(modo, rerender=true) {
    modoAtual = modo;
    const boxB   = document.getElementById('boxCidadeB');
    const colsB  = document.querySelectorAll('.colCidadeB');
    const colsComp = document.querySelectorAll('.colComp');
    document.getElementById('btn1Cidade').className   = modo===1?"px-4 py-1.5 font-bold rounded-md bg-white text-indigo-600 shadow-sm cursor-pointer transition-all":"px-4 py-1.5 font-bold rounded-md text-slate-300 hover:text-white cursor-pointer transition-all";
    document.getElementById('btn2Cidades').className  = modo===2?"px-4 py-1.5 font-bold rounded-md bg-white text-indigo-600 shadow-sm cursor-pointer transition-all":"px-4 py-1.5 font-bold rounded-md text-slate-300 hover:text-white cursor-pointer transition-all";
    if (modo===1) {
        if(boxB) boxB.classList.add('hidden');
        colsB.forEach(el=>el.style.display='none'); colsComp.forEach(el=>el.style.display='none');
    } else {
        if(boxB) boxB.classList.remove('hidden');
        colsB.forEach(el=>el.style.display='table-cell'); colsComp.forEach(el=>el.style.display='table-cell');
    }
    if (rerender) inicializarTabelaMestre();
}

function exportarTabelaParaExcel() {
    const tabela = document.getElementById("tabelaMestreDados");
    const blob = new Blob([tabela.outerHTML],{type:"application/vnd.ms-excel;charset=utf-8;"});
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.setAttribute("download","Comparativo_Mestre_Cidades.xls");
    document.body.appendChild(link); link.click(); document.body.removeChild(link);
}
