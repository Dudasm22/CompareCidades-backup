// ===================== SELETOR DE CIDADES (UF → Município) =====================
// Para Cidade A e Cidade B: escolhe a UF (opcional) e digita o nome da cidade.
// A busca ignora acentos e cobre os 5.571 municípios (com UF: lista da UF em cache;
// sem UF: função buscar_municipios do banco, filtrada para "começa com").
const sugestoesCidade = { A: [], B: [] };
const realceCidade    = { A: -1, B: -1 };
const timerBusca      = {};
const seqBusca        = { A: 0, B: 0 };

function normalizarBusca(t) {
    return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

function popularUFs() {
    ['A', 'B'].forEach(slot => {
        const sel = document.getElementById('selUf' + slot);
        if (!sel) return;
        sel.innerHTML = '<option value="">UF</option>' +
            estado.estados.map(e => `<option value="${escaparHtml(e.sigla)}">${escaparHtml(e.sigla)}</option>`).join('');
        sel.disabled = false;
        document.getElementById('inpCidade' + slot).disabled = false;
    });
}

async function aoMudarUF(slot) {
    const inp = document.getElementById('inpCidade' + slot);
    inp.value = '';
    inp.focus();
    await atualizarSugestoes(slot);
}

function aoDigitarCidade(slot) {
    clearTimeout(timerBusca[slot]);
    timerBusca[slot] = setTimeout(() => atualizarSugestoes(slot), 250);
}

function aoFocarCidade(slot) {
    const inp = document.getElementById('inpCidade' + slot);
    inp.select();
    atualizarSugestoes(slot);
}

function aoSairCidade(slot) {
    setTimeout(() => {
        fecharSugestoes(slot);
        // Sem escolher nada: volta a mostrar a cidade selecionada
        document.getElementById('inpCidade' + slot).value = rotuloCidade(estado.cidades[slot]);
    }, 150);
}

// Sugestões enquanto digita: só cidades cujo nome COMEÇA com o que foi digitado
// (sem acento: "sao" acha "São Paulo"). Com UF escolhida, a partir da 1ª letra e só
// daquela UF; sem UF, a partir da 2ª letra, no Brasil todo. Campo vazio (ou mostrando
// a cidade já escolhida) não abre lista; nada encontrado = lista fechada.
async function atualizarSugestoes(slot) {
    if (!sb || !estado.carregado) return;
    const inp   = document.getElementById('inpCidade' + slot);
    const uf    = document.getElementById('selUf' + slot).value;
    const termo = inp.value.trim();
    const t     = termo === rotuloCidade(estado.cidades[slot]) ? '' : normalizarBusca(termo);
    const seq   = ++seqBusca[slot];

    if (t.length < (uf ? 1 : 2)) {
        sugestoesCidade[slot] = [];
        fecharSugestoes(slot);
        return;
    }
    let lista = [];
    try {
        const base = uf ? await listarMunicipiosDaUF(uf) : await buscarMunicipios(termo, null);
        lista = base.filter(m => normalizarBusca(m.nome).startsWith(t));
    } catch (e) {
        console.warn('CompareCidades: falha na busca de cidades', e);
        lista = [];
    }
    if (seq !== seqBusca[slot]) return;   // chegou uma busca mais nova
    sugestoesCidade[slot] = lista;
    realceCidade[slot] = lista.length ? 0 : -1;
    renderizarSugestoes(slot, t.length);
}

// tamanhoDigitado: quantas letras deixar em negrito no começo do nome
function renderizarSugestoes(slot, tamanhoDigitado = 0) {
    const ul = document.getElementById('sugCidade' + slot);
    const lista = sugestoesCidade[slot];
    if (!lista.length) { fecharSugestoes(slot); return; }
    ul.innerHTML = lista.map((m, i) =>
        `<li onmousedown="event.preventDefault(); escolherCidade('${slot}', ${i})"
             class="px-3 py-1.5 cursor-pointer flex justify-between gap-3 ${i === realceCidade[slot] ? 'bg-indigo-50 text-indigo-700' : 'hover:bg-slate-50'}">
            <span class="truncate"><b>${escaparHtml(m.nome.slice(0, tamanhoDigitado))}</b>${escaparHtml(m.nome.slice(tamanhoDigitado))}</span>
            <span class="text-slate-400 font-bold">${escaparHtml(m.uf)}</span>
         </li>`).join('');
    ul.classList.remove('hidden');
    const ativo = ul.children[realceCidade[slot]];
    if (ativo) ativo.scrollIntoView({ block: 'nearest' });
}

function fecharSugestoes(slot) {
    const ul = document.getElementById('sugCidade' + slot);
    if (ul) ul.classList.add('hidden');
}

function aoTeclaCidade(ev, slot) {
    const lista = sugestoesCidade[slot];
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        if (!lista.length) return;
        ev.preventDefault();
        const passo = ev.key === 'ArrowDown' ? 1 : -1;
        realceCidade[slot] = (realceCidade[slot] + passo + lista.length) % lista.length;
        renderizarSugestoes(slot, normalizarBusca(ev.target.value).length);
    } else if (ev.key === 'Enter') {
        ev.preventDefault();
        if (realceCidade[slot] >= 0 && lista[realceCidade[slot]]) escolherCidade(slot, realceCidade[slot]);
    } else if (ev.key === 'Escape') {
        fecharSugestoes(slot);
        ev.target.blur();
    }
}

function escolherCidade(slot, idx) {
    const m = sugestoesCidade[slot][idx];
    if (!m) return;
    estado.cidades[slot] = { id: m.id, nome: m.nome, uf: m.uf };
    document.getElementById('inpCidade' + slot).value = rotuloCidade(estado.cidades[slot]);
    document.getElementById('selUf' + slot).value = m.uf;
    fecharSugestoes(slot);
    document.getElementById('inpCidade' + slot).blur();
    aoMudarSelecao();
}
