// ===================== EXPORTAR DADOS IA =====================
function exportarDadosIA() {
    const feedbackOk  = document.getElementById('exportFeedback');
    const feedbackErr = document.getElementById('exportErro');
    const errMsg      = document.getElementById('exportErroMsg');
    feedbackOk.classList.add('hidden');
    feedbackErr.classList.add('hidden');

    // Lê e filtra histórico por período
    let hist = [];
    try { hist = JSON.parse(localStorage.getItem('cc_hist_ia')||'[]'); } catch(e) {}
    hist = hist.filter(h => h.snapshot); // apenas entradas com dados reais

    const de  = document.getElementById('filtroExportDe').value;  // "YYYY-MM-DD"
    const ate = document.getElementById('filtroExportAte').value;

    if (de || ate) {
        hist = hist.filter(h => {
            // data salva em "DD/MM/YYYY HH:mm:ss"
            const m = h.data.match(/(\d{2})\/(\d{2})\/(\d{4})/);
            if (!m) return true;
            const d = new Date(`${m[3]}-${m[2]}-${m[1]}`);
            if (de  && d < new Date(de))  return false;
            if (ate && d > new Date(ate)) return false;
            return true;
        });
    }

    if (!hist.length) {
        errMsg.textContent = 'Nenhuma atualização encontrada para o período. Execute ao menos uma atualização antes de exportar.';
        feedbackErr.classList.remove('hidden');
        return;
    }

    // Cidades e UF
    const cidadeKeys = ['ju','ca','so','rp','rb'];
    const UF_PADRAO  = 'SP';

    // Datas para cabeçalho (apenas a parte DD/MM/YYYY)
    const datasCols = hist.map(h => h.data.split(' ')[0]);

    // Linha de cabeçalho
    const header = ['Cidade','UF','Sub Agrupador','Indicador de Campo Oficial','Unid.', ...datasCols];
    const linhas = [header];

    // Itera indicadores × cidades
    dadosPlanilhaCompleta.forEach(dado => {
        // Pula linhas que são separadores de bloco (sem item e sem key)
        const indicador = dado.item || (dado.key ? dado.key : null);
        if (!indicador) return;

        const subAgrupador = dado.subblock || dado.block || '';
        const unid         = dado.unidade  || '';

        cidadeKeys.forEach(cidKey => {
            const cidade = (baseCidades[cidKey]?.nome || cidKey).split('/')[0].trim();

            // Valores por data (coluna de cada snapshot)
            const valores = hist.map(h => {
                const snap = h.snapshot?.[cidKey];
                if (!snap) return '';
                // Tenta key primeiro, depois item (para extras)
                const v = dado.key ? (snap[dado.key] ?? snap[dado.item] ?? '') : (snap[dado.item] ?? '');
                return v !== null && v !== undefined ? v : '';
            });

            linhas.push([cidade, UF_PADRAO, subAgrupador, indicador, unid, ...valores]);
        });
    });

    // Gera .xlsx com SheetJS
    try {
        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.aoa_to_sheet(linhas);

        // Larguras de coluna automáticas (estimativa)
        ws['!cols'] = [
            {wch:18}, {wch:5}, {wch:22}, {wch:38}, {wch:8},
            ...datasCols.map(()=>({wch:14}))
        ];

        // Congela linha de cabeçalho e 5 primeiras colunas
        ws['!freeze'] = {xSplit:5, ySplit:1};

        XLSX.utils.book_append_sheet(wb, ws, 'Dados por Atualização');

        const dataHoje = new Date().toISOString().split('T')[0];
        XLSX.writeFile(wb, `CompareCidades_Dados_IA_${dataHoje}.xlsx`);

        feedbackOk.classList.remove('hidden');
        setTimeout(()=>feedbackOk.classList.add('hidden'), 3000);
    } catch(e) {
        errMsg.textContent = 'Erro ao gerar arquivo: ' + e.message;
        feedbackErr.classList.remove('hidden');
    }
}
