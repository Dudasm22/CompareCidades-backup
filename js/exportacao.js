// ===================== EXPORTAR HISTÓRICO (.xlsx) — painel admin =====================
// O admin escolhe as cidades e o período; o arquivo sai com duas abas:
//   "Histórico": Cidade | UF | Sub Agrupador | Indicador Oficial | Unid. | uma coluna por
//                data de atualização (o valor que entrou naquele dia);
//   "Detalhes":  uma linha por atualização, com valor anterior, variação, data de
//                referência, fonte e origem.
// Dados: public.historico (atualizações publicadas/aprovadas — só admin lê) + o valor
// atual de public.valores quando a cidade ainda não tem histórico daquele indicador
// (ex.: primeira carga do IBGE). Indicadores calculados (Gastos Estimados) não entram:
// dependem do questionário de cada visitante.
// A planilha formatada usa o ExcelJS, carregado só quando o admin clica em exportar.
// (O botão "Exportar (.xlsx)" do topo do site continua exportando a tabela da tela.)

const EXP_MAX_CIDADES = 30;
const EXP_URL_EXCELJS = 'https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js';
const expCidades = [];              // [{ id, nome, uf }]
let expSugestoes = [];
let expRealce = -1;
let expTimer = null;
let expSeq = 0;

// ── Escolha das cidades ──
function prepararExportacao() {
    const sel = document.getElementById('expUf');
    if (sel && sel.options.length <= 1 && estado.estados.length) {
        sel.innerHTML = '<option value="">UF</option>' +
            estado.estados.map(e => `<option value="${escaparHtml(e.sigla)}">${escaparHtml(e.sigla)}</option>`).join('');
    }
    if (!expCidades.length) usarCidadesDaTelaExp(true);
    renderizarCidadesExp();
}

function usarCidadesDaTelaExp(silencioso) {
    const tela = [estado.cidades.A, modoAtual === 2 ? estado.cidades.B : null].filter(Boolean);
    if (!tela.length && !silencioso) return mostrarErroExp('Nenhuma cidade escolhida no topo do site.');
    tela.forEach(adicionarCidadeExp);
}

function limparCidadesExp() {
    expCidades.length = 0;
    renderizarCidadesExp();
}

function adicionarCidadeExp(m) {
    if (!m || expCidades.some(c => c.id === m.id)) return;
    if (expCidades.length >= EXP_MAX_CIDADES) return mostrarErroExp(`No máximo ${EXP_MAX_CIDADES} cidades por arquivo.`);
    expCidades.push({ id: m.id, nome: m.nome, uf: m.uf });
    renderizarCidadesExp();
}

function removerCidadeExp(id) {
    const i = expCidades.findIndex(c => c.id === id);
    if (i >= 0) expCidades.splice(i, 1);
    renderizarCidadesExp();
}

function renderizarCidadesExp() {
    const box = document.getElementById('expCidadesEscolhidas');
    if (!box) return;
    box.innerHTML = expCidades.length
        ? expCidades.map(c => `
            <span class="inline-flex items-center gap-1.5 bg-white border border-emerald-200 text-emerald-800 rounded-full pl-3 pr-1.5 py-1 text-[11px] font-bold">
                ${escaparHtml(c.nome)} <span class="text-emerald-500">${escaparHtml(c.uf)}</span>
                <button type="button" onclick="removerCidadeExp(${Number(c.id)})" title="Tirar" class="w-4 h-4 rounded-full hover:bg-emerald-100 text-emerald-600 cursor-pointer leading-none">×</button>
            </span>`).join('')
        : '<span class="text-[11px] text-slate-400 italic">Nenhuma cidade escolhida.</span>';
}

function aoMudarUfExp() {
    const inp = document.getElementById('expCidadeBusca');
    inp.focus();
    atualizarSugestoesExp();
}

function aoDigitarCidadeExp() {
    clearTimeout(expTimer);
    expTimer = setTimeout(atualizarSugestoesExp, 250);
}

// Mesma regra do topo do site: só cidades que COMEÇAM com o texto (sem acento);
// com UF a partir da 1ª letra, sem UF a partir da 2ª.
async function atualizarSugestoesExp() {
    const termo = document.getElementById('expCidadeBusca').value.trim();
    const uf = document.getElementById('expUf').value;
    const t = normalizarBusca(termo);
    const seq = ++expSeq;
    if (t.length < (uf ? 1 : 2)) { expSugestoes = []; fecharSugestoesExp(); return; }
    let lista = [];
    try {
        const base = uf ? await listarMunicipiosDaUF(uf) : await buscarMunicipios(termo, null);
        lista = base.filter(m => normalizarBusca(m.nome).startsWith(t)).slice(0, 50);
    } catch (e) { lista = []; }
    if (seq !== expSeq) return;
    expSugestoes = lista;
    expRealce = lista.length ? 0 : -1;
    renderizarSugestoesExp(t.length);
}

function renderizarSugestoesExp(tamanhoDigitado = 0) {
    const ul = document.getElementById('expSugestoes');
    if (!expSugestoes.length) { fecharSugestoesExp(); return; }
    ul.innerHTML = expSugestoes.map((m, i) => {
        const ja = expCidades.some(c => c.id === m.id);
        return `<li onmousedown="event.preventDefault(); escolherCidadeExp(${i})"
                    class="px-3 py-1.5 cursor-pointer flex justify-between gap-3 text-xs ${i === expRealce ? 'bg-emerald-50 text-emerald-700' : 'hover:bg-slate-50'} ${ja ? 'opacity-50' : ''}">
                    <span class="truncate"><b>${escaparHtml(m.nome.slice(0, tamanhoDigitado))}</b>${escaparHtml(m.nome.slice(tamanhoDigitado))}${ja ? ' (já escolhida)' : ''}</span>
                    <span class="text-slate-400 font-bold">${escaparHtml(m.uf)}</span>
                </li>`;
    }).join('');
    ul.classList.remove('hidden');
    ul.children[expRealce]?.scrollIntoView({ block: 'nearest' });
}

function fecharSugestoesExp() {
    document.getElementById('expSugestoes')?.classList.add('hidden');
}

function escolherCidadeExp(i) {
    const m = expSugestoes[i];
    if (!m) return;
    adicionarCidadeExp(m);
    const inp = document.getElementById('expCidadeBusca');
    inp.value = '';
    expSugestoes = [];
    fecharSugestoesExp();
    inp.focus();
}

function aoTeclaCidadeExp(ev) {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        if (!expSugestoes.length) return;
        ev.preventDefault();
        expRealce = (expRealce + (ev.key === 'ArrowDown' ? 1 : -1) + expSugestoes.length) % expSugestoes.length;
        renderizarSugestoesExp(normalizarBusca(ev.target.value).length);
    } else if (ev.key === 'Enter') {
        ev.preventDefault();
        if (expRealce >= 0) escolherCidadeExp(expRealce);
    } else if (ev.key === 'Escape') {
        fecharSugestoesExp();
    }
}

// ── Mensagens ──
function mostrarErroExp(texto) {
    document.getElementById('exportFeedback').classList.add('hidden');
    document.getElementById('exportErroMsg').textContent = texto;
    document.getElementById('exportErro').classList.remove('hidden');
}
function mostrarOkExp(texto) {
    document.getElementById('exportErro').classList.add('hidden');
    document.getElementById('exportFeedbackMsg').textContent = texto;
    document.getElementById('exportFeedback').classList.remove('hidden');
}

// ── Leitura do banco ──
// PostgREST devolve no máximo 1000 linhas por vez: lê em páginas.
async function lerTudoPaginado(montarConsulta) {
    const PASSO = 1000;
    const todas = [];
    for (let de = 0; ; de += PASSO) {
        const { data, error } = await montarConsulta().range(de, de + PASSO - 1);
        if (error) throw new Error(error.message);
        todas.push(...(data || []));
        if (!data || data.length < PASSO) return todas;
    }
}

// Data local (aaaa-mm-dd) de um timestamp
function diaLocal(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function diaBr(iso) {
    const [a, m, d] = iso.split('-');
    return `${d}/${m}/${a}`;
}

// Valor para a planilha: número de verdade quando o indicador é numérico; senão o texto exibido no site
function valorExp(ind, num, txt, exib) {
    if (['numero', 'moeda', 'percentual', 'posicao'].includes(ind.tipo) && num != null && num !== '' && !isNaN(Number(num))) return Number(num);
    if (exib != null && exib !== '') return exib;
    if (txt != null && txt !== '') return txt;
    return num != null && num !== '' ? Number(num) : '';
}

// Formato do número no Excel: inteiro sem casas, decimal com até 3 casas, código sem separador
function formatoNumeroExp(ind, valor) {
    if (ind.tipo === 'moeda') return '"R$" #,##0.00';
    if (ind.tipo === 'posicao') return '0"º"';
    if (/codigo|ddd|cep|fundacao/i.test(ind.chave)) return '0';
    return Number.isInteger(valor) ? '#,##0' : '#,##0.0##';
}

// O Excel não tem fuso: grava a data/hora já no horário local (senão sai em UTC)
function dataLocalExp(d) {
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000);
}

// Junta histórico + valor atual numa lista de pontos { cidade, ind, dia, ... } sem repetir dia
async function montarPontosExp(cidades, de, ate) {
    const ids = cidades.map(c => c.id);
    const inicio = de ? new Date(`${de}T00:00:00`).toISOString() : null;
    const fim    = ate ? new Date(new Date(`${ate}T00:00:00`).getTime() + 86400000).toISOString() : null;

    const [hist, atuais] = await Promise.all([
        lerTudoPaginado(() => {
            let q = sb.from('historico')
                .select('id,municipio_id,indicador_id,valor_novo_num,valor_novo_texto,valor_novo_exibicao,valor_anterior_num,valor_anterior_texto,valor_anterior_exibicao,variacao_pct,fonte_nome,fonte_url,data_referencia,status,motivo,criado_em')
                .in('municipio_id', ids).in('status', ['publicado', 'aprovado']);
            if (inicio) q = q.gte('criado_em', inicio);
            if (fim) q = q.lt('criado_em', fim);
            return q.order('criado_em').order('id');
        }),
        lerTudoPaginado(() => sb.from('valores')
            .select('municipio_id,indicador_id,valor_num,valor_texto,valor_exibicao,fonte_nome,fonte_url,data_referencia,coletado_em,atualizado_em')
            .in('municipio_id', ids).eq('status', 'publicado')
            .order('municipio_id').order('indicador_id'))
    ]);

    const pontos = new Map();               // "mun|ind|dia" → ponto (o mais recente do dia)
    const comHistorico = new Set();          // "mun|ind" com histórico no período
    for (const h of hist) {
        const ind = indicadorPorId.get(h.indicador_id);
        if (!ind || ind.origem === 'calculado') continue;
        const dia = diaLocal(h.criado_em);
        comHistorico.add(`${h.municipio_id}|${h.indicador_id}`);
        pontos.set(`${h.municipio_id}|${h.indicador_id}|${dia}`, {
            mun: h.municipio_id, ind, dia, quando: h.criado_em,
            valor: valorExp(ind, h.valor_novo_num, h.valor_novo_texto, h.valor_novo_exibicao),
            anterior: valorExp(ind, h.valor_anterior_num, h.valor_anterior_texto, h.valor_anterior_exibicao),
            variacao: h.variacao_pct != null ? Number(h.variacao_pct) / 100 : '',
            referencia: h.data_referencia, fonte: h.fonte_nome || '', url: h.fonte_url || '',
            origem: h.status === 'aprovado' ? 'aprovado na revisão' : (h.motivo || 'atualização')
        });
    }
    // valor atual sem histórico no período (ex.: carga inicial do IBGE): entra na data em que foi gravado
    for (const v of atuais) {
        const ind = indicadorPorId.get(v.indicador_id);
        if (!ind || ind.origem === 'calculado' || comHistorico.has(`${v.municipio_id}|${v.indicador_id}`)) continue;
        const quando = v.coletado_em || v.atualizado_em;
        if (!quando || (inicio && Date.parse(quando) < Date.parse(inicio)) || (fim && Date.parse(quando) >= Date.parse(fim))) continue;
        const dia = diaLocal(quando);
        pontos.set(`${v.municipio_id}|${v.indicador_id}|${dia}`, {
            mun: v.municipio_id, ind, dia, quando,
            valor: valorExp(ind, v.valor_num, v.valor_texto, v.valor_exibicao),
            anterior: '', variacao: '', referencia: v.data_referencia,
            fonte: v.fonte_nome || '', url: v.fonte_url || '', origem: 'valor atual'
        });
    }
    return [...pontos.values()];
}

function carregarExcelJS() {
    if (window.ExcelJS) return Promise.resolve();
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = EXP_URL_EXCELJS;
        s.onload = () => window.ExcelJS ? resolve() : reject(new Error('gerador de Excel não carregou'));
        s.onerror = () => reject(new Error('não foi possível carregar o gerador de Excel (verifique a internet)'));
        document.head.appendChild(s);
    });
}

// ── Montagem da planilha ──
const EXP_COR = {
    navy: 'FF1B3068', indigo: 'FF4F46E5', verde: 'FF059669', verdeClaro: 'FFECFDF5',
    zebra: 'FFF8FAFC', borda: 'FFE2E8F0', cinza: 'FF64748B'
};
const expFill  = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const expBorda = { top: { style: 'thin', color: { argb: EXP_COR.borda } }, left: { style: 'thin', color: { argb: EXP_COR.borda } },
                   bottom: { style: 'thin', color: { argb: EXP_COR.borda } }, right: { style: 'thin', color: { argb: EXP_COR.borda } } };

function cabecalhoPlanilhaExp(ws, titulo, linhasInfo, nCols) {
    ws.addRow([titulo]);
    ws.mergeCells(1, 1, 1, nCols);
    const t = ws.getCell(1, 1);
    t.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    t.fill = expFill(EXP_COR.navy);
    t.alignment = { vertical: 'middle' };
    ws.getRow(1).height = 26;
    linhasInfo.forEach((texto, i) => {
        ws.addRow([texto]);
        ws.mergeCells(i + 2, 1, i + 2, nCols);
        ws.getCell(i + 2, 1).font = { italic: true, size: 9, color: { argb: EXP_COR.cinza } };
    });
    ws.addRow([]);
}

function estilizarCabecalhoColunasExp(linha, corPorColuna) {
    linha.height = 30;
    linha.eachCell((cel, c) => {
        cel.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
        cel.fill = expFill(corPorColuna(c));
        cel.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        cel.border = expBorda;
    });
}

async function gerarPlanilhaExp(cidades, pontos, de, ate) {
    const porId = new Map(cidades.map((c, i) => [c.id, { ...c, ordem: i }]));
    const dias = [...new Set(pontos.map(p => p.dia))].sort();
    const periodo = de || ate ? `de ${de ? diaBr(de) : 'início'} até ${ate ? diaBr(ate) : 'hoje'}` : 'todas as atualizações';
    const geradoEm = new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    const nomesCidades = cidades.map(c => `${c.nome}/${c.uf}`).join(', ');

    const wb = new ExcelJS.Workbook();
    wb.creator = 'CompareCidades';
    wb.created = new Date();

    // ── Aba 1: Histórico (formato pedido: uma coluna por data de atualização) ──
    const ws = wb.addWorksheet('Histórico', { views: [{ state: 'frozen', xSplit: 5, ySplit: 5 }] });
    const fixas = ['Cidade', 'UF', 'Sub Agrupador', 'Indicador Oficial', 'Unid.'];
    const nCols = fixas.length + dias.length;
    cabecalhoPlanilhaExp(ws, 'CompareCidades — Histórico dos indicadores', [
        `Cidades: ${nomesCidades} · Período: ${periodo} · Gerado em ${geradoEm}`,
        'Cada coluna de data é um dia em que houve atualização. Célula vazia = o indicador não foi atualizado nesse dia.'
    ], Math.max(nCols, 8));
    const cab = ws.addRow([...fixas, ...dias.map(diaBr)]);
    estilizarCabecalhoColunasExp(cab, c => c <= fixas.length ? EXP_COR.indigo : EXP_COR.verde);

    // linhas: cidade (na ordem escolhida) × indicador (na ordem da tabela do site)
    const linhas = new Map();
    for (const p of pontos) {
        const k = `${p.mun}|${p.ind.id}`;
        if (!linhas.has(k)) linhas.set(k, { cidade: porId.get(p.mun), ind: p.ind, valores: {} });
        linhas.get(k).valores[p.dia] = p.valor;
    }
    const ordenadas = [...linhas.values()].sort((a, b) => a.cidade.ordem - b.cidade.ordem || a.ind.ordem - b.ind.ordem);
    const colDia = new Map(dias.map((d, i) => [d, fixas.length + 1 + i]));
    let cidadeAnterior = null, zebra = false;
    for (const l of ordenadas) {
        if (l.cidade.id !== cidadeAnterior) { zebra = !zebra; cidadeAnterior = l.cidade.id; }
        const row = ws.addRow([l.cidade.nome, l.cidade.uf, l.ind.subbloco, l.ind.nome, l.ind.unidade || '']);
        for (const [dia, valor] of Object.entries(l.valores)) row.getCell(colDia.get(dia)).value = valor;
        for (let c = 1; c <= nCols; c++) {
            const cel = row.getCell(c);
            cel.border = expBorda;
            cel.font = { size: 10 };
            if (c > fixas.length) {
                if (cel.value !== null && cel.value !== undefined && cel.value !== '') {
                    cel.fill = expFill(EXP_COR.verdeClaro);
                    if (typeof cel.value === 'number') cel.numFmt = formatoNumeroExp(l.ind, cel.value);
                }
                cel.alignment = { horizontal: 'right' };
            } else if (zebra) {
                cel.fill = expFill(EXP_COR.zebra);
            }
        }
        row.getCell(1).font = { size: 10, bold: true };
        row.getCell(2).alignment = { horizontal: 'center' };
    }
    ws.columns.forEach((col, i) => { col.width = [24, 6, 22, 42, 10][i] || 15; });
    ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5, column: nCols } };

    // ── Aba 2: Detalhes (uma linha por atualização) ──
    const wd = wb.addWorksheet('Detalhes', { views: [{ state: 'frozen', ySplit: 4 }] });
    const colsD = ['Cidade', 'UF', 'Bloco', 'Sub Agrupador', 'Indicador Oficial', 'Unid.', 'Data de atualização',
                   'Valor', 'Valor anterior', 'Variação', 'Data de referência', 'Fonte', 'Link da fonte', 'Origem'];
    cabecalhoPlanilhaExp(wd, 'CompareCidades — Detalhes de cada atualização', [
        `Cidades: ${nomesCidades} · Período: ${periodo} · Gerado em ${geradoEm}`
    ], colsD.length);
    estilizarCabecalhoColunasExp(wd.addRow(colsD), () => EXP_COR.indigo);
    const detalhes = [...pontos].sort((a, b) =>
        porId.get(a.mun).ordem - porId.get(b.mun).ordem || a.ind.ordem - b.ind.ordem || Date.parse(a.quando) - Date.parse(b.quando));
    for (const p of detalhes) {
        const c = porId.get(p.mun);
        const row = wd.addRow([
            c.nome, c.uf, p.ind.bloco, p.ind.subbloco, p.ind.nome, p.ind.unidade || '',
            dataLocalExp(new Date(p.quando)), p.valor, p.anterior, p.variacao,
            p.referencia ? new Date(`${p.referencia}T00:00:00Z`) : '', p.fonte,
            p.url ? { text: 'abrir', hyperlink: p.url } : '', p.origem
        ]);
        row.eachCell({ includeEmpty: true }, (cel, n) => { cel.border = expBorda; cel.font = { size: 10 }; });
        row.getCell(7).numFmt = 'dd/mm/yyyy hh:mm';
        row.getCell(11).numFmt = 'dd/mm/yyyy';
        if (typeof p.valor === 'number') row.getCell(8).numFmt = formatoNumeroExp(p.ind, p.valor);
        if (typeof p.anterior === 'number') row.getCell(9).numFmt = formatoNumeroExp(p.ind, p.anterior);
        if (typeof p.variacao === 'number') row.getCell(10).numFmt = '+0.0%;-0.0%;0.0%';
        if (p.url) row.getCell(13).font = { size: 10, color: { argb: 'FF2563EB' }, underline: true };
    }
    wd.columns.forEach((col, i) => { col.width = [22, 6, 16, 20, 40, 10, 17, 16, 16, 10, 14, 30, 10, 22][i] || 14; });
    wd.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: colsD.length } };

    return { wb, linhas: ordenadas.length, dias: dias.length, atualizacoes: pontos.length };
}

async function exportarHistoricoExcel() {
    const de = document.getElementById('filtroExportDe').value;
    const ate = document.getElementById('filtroExportAte').value;
    if (!expCidades.length) return mostrarErroExp('Escolha pelo menos uma cidade.');
    if (de && ate && de > ate) return mostrarErroExp('A data inicial é depois da data final.');

    const botao = document.getElementById('btnExportarHistorico');
    const textoBotao = botao.innerHTML;
    botao.disabled = true;
    botao.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Gerando…';
    document.getElementById('exportFeedback').classList.add('hidden');
    document.getElementById('exportErro').classList.add('hidden');
    try {
        const cidades = [...expCidades];
        const [pontos] = await Promise.all([montarPontosExp(cidades, de, ate), carregarExcelJS()]);
        if (!pontos.length) return mostrarErroExp('Nenhuma atualização dessas cidades no período escolhido.');

        const { wb, linhas, dias } = await gerarPlanilhaExp(cidades, pontos, de, ate);
        const buffer = await wb.xlsx.writeBuffer();
        const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const base = cidades.length === 1 ? cidades[0].nome : `${cidades.length}_cidades`;
        const nome = `Historico_${base}${de ? '_de_' + de : ''}${ate ? '_ate_' + ate : ''}`
            .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_-]+/g, '_') + '.xlsx';
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = nome;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        mostrarOkExp(`Arquivo gerado: ${linhas} linhas, ${dias} ${dias === 1 ? 'data' : 'datas'} de atualização.`);
    } catch (e) {
        mostrarErroExp('Não foi possível gerar o arquivo: ' + e.message);
    } finally {
        botao.disabled = false;
        botao.innerHTML = textoBotao;
    }
}
