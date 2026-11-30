// ===================== COLETA COM IA (painel admin) =====================
// Aba "Atualizar Dados IA": provedor (busca + modelo + preços + liga/desliga), cidades
// (temperatura), grupos (intervalo, idade mínima, limites, rodar agora) e sugestões.
// Aba "Revisão": historico pendente (aprovar / editar e aprovar / rejeitar).
// Aba "Piloto": roda combinações de provedor sem publicar e compara.
// Tudo grava no banco (RLS: só admin) e vale na próxima rodada, sem mexer em código.
// O navegador nunca chama a IA: o botão chama a Edge Function "coletar" com o login do admin.

const BUSCAS_IA = [
    { v: 'claude_web_search', t: 'Claude + web search (tudo em um)', modelo: 'claude-' },
    { v: 'gemini_grounding',  t: 'Gemini + Google Search (tudo em um)', modelo: 'gemini-' },
    { v: 'serper',            t: 'Serper (Google) + modelo extrator' },
    { v: 'brave',             t: 'Brave Search + modelo (ainda não implementado)', off: true },
    { v: 'tavily',            t: 'Tavily + modelo (ainda não implementado)', off: true },
    { v: 'exa',               t: 'Exa + modelo (ainda não implementado)', off: true },
];
const INTERVALOS_IA = [30, 60, 90, 180, 365];
const CLS_INPUT = 'w-full border border-slate-300 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-400';
let _coleta = null;   // último estado carregado

const usd = (n, casas = 2) => 'US$ ' + Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: Math.max(casas, 4) });
const numCampo = id => { const v = String(document.getElementById(id)?.value ?? '').replace(',', '.').trim(); return v === '' ? null : Number(v); };

function msgColeta(id, texto, ok) {
    const el = document.getElementById(id);
    if (!el) return;
    el.className = 'text-xs font-bold mt-2 ' + (ok === true ? 'text-emerald-600' : ok === false ? 'text-red-500' : 'text-slate-500');
    el.textContent = texto || '';
}

async function lerConfiguracoes(chaves) {
    const { data, error } = await sb.from('configuracoes').select('chave,valor').in('chave', chaves);
    if (error) throw new Error(error.message);
    return Object.fromEntries((data || []).map(r => [r.chave, r.valor]));
}

// Grava configuracoes.<chave> mesclando com o valor atual do banco (não apaga chaves que o painel não mostra)
async function salvarConfiguracao(chave, parcial, substituir = false) {
    const atual = (await lerConfiguracoes([chave]))[chave];
    const valor = substituir || typeof parcial !== 'object' || parcial === null || Array.isArray(parcial)
        ? parcial : { ...(atual || {}), ...parcial };
    const { data, error } = await sb.from('configuracoes').upsert({ chave, valor }, { onConflict: 'chave' }).select('chave');
    if (error) throw new Error(error.message);
    if (!data || !data.length) throw new Error('sem permissão de administrador');
}

// ---------------------------------------------------------------------
// Carregar a aba
// ---------------------------------------------------------------------
async function carregarColetaAdmin() {
    if (!sb) return;
    try {
        const [conf, grupos, painel, sug] = await Promise.all([
            lerConfiguracoes(['coleta_ia', 'precos_ia', 'temperatura', 'coleta_ia_ativa', 'fila', 'padroes_coleta']),
            sb.from('grupos').select('*').order('ordem'),
            sb.rpc('coleta_painel'),
            sb.rpc('sugestoes_intervalo'),
        ]);
        if (grupos.error) throw new Error(grupos.error.message);
        if (painel.error) throw new Error(painel.error.message + ' (rode a migration 17)');
        _coleta = {
            cfg: conf.coleta_ia || {}, precos: conf.precos_ia || {}, temp: conf.temperatura || {},
            padroes: conf.padroes_coleta || { grupos: {}, temperatura: {} },   // migration 18
            ativa: conf.coleta_ia_ativa === true, fila: conf.fila || {},
            grupos: grupos.data || [], painel: painel.data || {}, sugestoes: sug.error ? [] : (sug.data || []),
        };
        renderizarEstadoColeta();
        renderizarProvedor();
        renderizarCidades();
        renderizarGrupos();
        renderizarSugestoesIntervalo();
        atualizarBadgeRevisao(_coleta.painel.revisoes_pendentes);
    } catch (e) {
        document.getElementById('cartaoProvedor').innerHTML = `<div class="text-red-500 font-bold">Não foi possível carregar a coleta com IA: ${escaparHtml(e.message)}</div>`;
    }
}

function atualizarBadgeRevisao(n) {
    const b = document.getElementById('badgeRevisao');
    if (!b) return;
    b.textContent = n || '';
    b.classList.toggle('hidden', !n);
}

function renderizarEstadoColeta() {
    const el = document.getElementById('iaEstadoColeta');
    const p = _coleta.painel;
    el.className = 'font-bold mt-2 block ' + (_coleta.ativa ? 'text-emerald-600' : 'text-amber-600');
    el.innerHTML = (_coleta.ativa ? '● Coleta com IA LIGADA' : '● Coleta com IA DESLIGADA — o site mostra "em breve" e nada é coletado')
        + `<span class="block font-normal text-slate-500 mt-1">Fila: ${p.fila?.pendentes ?? 0} pendente(s), ${p.fila?.processando ?? 0} em andamento, ${p.fila?.erros_7d ?? 0} erro(s) em 7 dias · gasto no mês ${usd(p.gasto_mes_usd)} de ${usd(_coleta.cfg.limite_gasto_mensal_usd)}</span>`;
    document.getElementById('iaCusto30').innerText = usd((p.custo_30d || []).reduce((s, x) => s + Number(x.custo_usd || 0), 0));
}

// ---------------------------------------------------------------------
// Provedor de IA
// ---------------------------------------------------------------------
function renderizarProvedor() {
    const { cfg, precos, ativa, painel } = _coleta;
    const modelos = Object.keys(precos.modelos || {});
    if (cfg.modelo && !modelos.includes(cfg.modelo)) modelos.push(cfg.modelo);
    const linhaBusca = (k) => {
        const b = (precos.busca || {})[k] || {};
        return `<tr><td class="py-1 pr-2 font-mono">${escaparHtml(k)}</td>
            <td class="py-1 pr-2"><input data-preco-busca="${escaparHtml(k)}" data-campo="usd_por_mil" value="${b.usd_por_mil ?? ''}" class="${CLS_INPUT}"></td>
            <td class="py-1"><input data-preco-busca="${escaparHtml(k)}" data-campo="gratis_mes" value="${b.gratis_mes ?? 0}" class="${CLS_INPUT}"></td></tr>`;
    };
    const linhaModelo = (k) => {
        const m = (precos.modelos || {})[k] || {};
        return `<tr><td class="py-1 pr-2 font-mono">${escaparHtml(k)}</td>
            <td class="py-1 pr-2"><input data-preco-modelo="${escaparHtml(k)}" data-campo="entrada_usd_por_milhao" value="${m.entrada_usd_por_milhao ?? ''}" class="${CLS_INPUT}"></td>
            <td class="py-1 pr-2"><input data-preco-modelo="${escaparHtml(k)}" data-campo="saida_usd_por_milhao" value="${m.saida_usd_por_milhao ?? ''}" class="${CLS_INPUT}"></td>
            <td class="py-1 text-center"><button onclick="removerModeloPreco('${escaparHtml(k)}')" title="Remover" class="text-slate-400 hover:text-red-500 cursor-pointer"><i class="fa-solid fa-trash"></i></button></td></tr>`;
    };
    const custos = (painel.custo_30d || []).map(c => `<tr><td class="py-1 pr-2">${escaparHtml(c.provedor_busca)} + ${escaparHtml(c.modelo)}</td><td class="py-1 pr-2 text-right">${c.execucoes}</td><td class="py-1 pr-2 text-right">${Number(c.buscas || 0).toLocaleString('pt-BR')}</td><td class="py-1 pr-2 text-right">${Number(c.tokens_entrada || 0).toLocaleString('pt-BR')} / ${Number(c.tokens_saida || 0).toLocaleString('pt-BR')}</td><td class="py-1 text-right font-bold">${usd(c.custo_usd, 4)}</td></tr>`).join('')
        || '<tr><td colspan="5" class="py-2 text-slate-400 italic">Nenhuma execução da IA nos últimos 30 dias.</td></tr>';

    document.getElementById('cartaoProvedor').innerHTML = `
        <h4 class="font-black text-slate-900 text-sm mb-3 flex items-center gap-2"><i class="fa-solid fa-microchip text-indigo-500"></i> Provedor de IA</h4>
        <label class="flex items-center justify-between gap-3 p-3 rounded-lg mb-3 ${ativa ? 'bg-emerald-50 border border-emerald-200' : 'bg-amber-50 border border-amber-200'}">
            <span><b class="text-slate-800">Coleta com IA ${ativa ? 'ligada' : 'desligada'}</b><span class="block text-[10px] text-slate-500">Desligada: nada é coletado e o site mostra "em breve".</span></span>
            <input type="checkbox" ${ativa ? 'checked' : ''} onchange="alternarColetaIa(this.checked, this)" class="w-5 h-5 cursor-pointer">
        </label>
        <div class="grid grid-cols-2 gap-3">
            <div class="col-span-2"><label class="font-bold text-slate-600 block mb-1">Busca</label>
                <select id="iaBusca" class="${CLS_INPUT} bg-white">${BUSCAS_IA.map(b => `<option value="${b.v}" ${b.v === cfg.busca ? 'selected' : ''} ${b.off ? 'disabled' : ''}>${escaparHtml(b.t)}</option>`).join('')}</select></div>
            <div class="col-span-2"><label class="font-bold text-slate-600 block mb-1">Modelo que lê e extrai</label>
                <select id="iaModelo" class="${CLS_INPUT} bg-white">${modelos.map(m => `<option value="${escaparHtml(m)}" ${m === cfg.modelo ? 'selected' : ''}>${escaparHtml(m)}</option>`).join('')}</select>
                <p class="text-[10px] text-slate-400 mt-1">Para outro modelo, adicione o preço dele na tabela abaixo.</p></div>
            <div><label class="font-bold text-slate-600 block mb-1">Máx. buscas por cidade</label><input id="iaMaxCidade" value="${cfg.max_buscas_por_cidade ?? 10}" class="${CLS_INPUT}"></div>
            <div><label class="font-bold text-slate-600 block mb-1">Máx. buscas por tema</label><input id="iaMaxTema" value="${cfg.max_buscas_por_tema ?? 3}" class="${CLS_INPUT}"></div>
            <div><label class="font-bold text-slate-600 block mb-1">Cidades por rodada</label><input id="iaLote" value="${cfg.itens_por_execucao ?? 3}" class="${CLS_INPUT}"></div>
            <div><label class="font-bold text-slate-600 block mb-1">Limite de gasto no mês (US$)</label><input id="iaLimiteMes" value="${cfg.limite_gasto_mensal_usd ?? 20}" class="${CLS_INPUT}"></div>
            <div><label class="font-bold text-slate-600 block mb-1">Confiança mínima (0 a 1)</label><input id="iaConfMin" value="${cfg.confianca_minima ?? 0.5}" class="${CLS_INPUT}"></div>
            <div><label class="font-bold text-slate-600 block mb-1">Tempo máx. por rodada (s)</label><input id="iaTempoMax" value="${cfg.tempo_max_execucao_s ?? 120}" class="${CLS_INPUT}"></div>
        </div>
        <details class="mt-4">
            <summary class="font-bold text-slate-700 cursor-pointer">Tabela de preços (confira no site de cada provedor)</summary>
            <table class="w-full mt-2"><thead><tr class="text-[10px] text-slate-400 uppercase text-left"><th>Busca</th><th>US$ por 1.000 buscas</th><th>Grátis por mês</th></tr></thead>
                <tbody>${Object.keys(precos.busca || {}).map(linhaBusca).join('')}</tbody></table>
            <table class="w-full mt-3"><thead><tr class="text-[10px] text-slate-400 uppercase text-left"><th>Modelo</th><th>US$ / 1M entrada</th><th>US$ / 1M saída</th><th></th></tr></thead>
                <tbody id="iaPrecosModelos">${Object.keys(precos.modelos || {}).map(linhaModelo).join('')}</tbody></table>
            <div class="flex gap-2 mt-2"><input id="iaNovoModelo" placeholder="novo modelo (ex.: claude-sonnet-5-5)" class="${CLS_INPUT}">
                <button onclick="adicionarModeloPreco()" class="border border-slate-300 rounded-lg px-3 font-bold text-slate-600 hover:bg-slate-50 cursor-pointer nowrap">+ Adicionar</button></div>
        </details>
        <button onclick="salvarProvedor()" class="mt-4 w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 rounded-lg cursor-pointer"><i class="fa-solid fa-floppy-disk mr-1"></i> Salvar provedor e preços</button>
        <div id="iaMsgProvedor"></div>
        <h5 class="font-bold text-slate-700 mt-4 mb-1">Custo dos últimos 30 dias por provedor</h5>
        <div class="overflow-x-auto"><table class="w-full"><thead><tr class="text-[10px] text-slate-400 uppercase text-left"><th>Combinação</th><th class="text-right">Execuções</th><th class="text-right">Buscas</th><th class="text-right">Tokens (entr./saída)</th><th class="text-right">Custo</th></tr></thead><tbody>${custos}</tbody></table></div>`;
}

function adicionarModeloPreco() {
    const nome = document.getElementById('iaNovoModelo').value.trim();
    if (!/^[a-z0-9][a-z0-9.\-]{2,60}$/i.test(nome)) return msgColeta('iaMsgProvedor', 'Nome de modelo inválido.', false);
    _coleta.precos.modelos = { ...(_coleta.precos.modelos || {}), [nome]: { entrada_usd_por_milhao: '', saida_usd_por_milhao: '' } };
    renderizarProvedor();
    document.querySelector('#cartaoProvedor details').open = true;
}
function removerModeloPreco(nome) {
    if (nome === _coleta.cfg.modelo) return msgColeta('iaMsgProvedor', 'Esse modelo está em uso; escolha outro antes de remover.', false);
    delete _coleta.precos.modelos[nome];
    renderizarProvedor();
    document.querySelector('#cartaoProvedor details').open = true;
}

async function salvarProvedor() {
    try {
        const busca = document.getElementById('iaBusca').value;
        const modelo = document.getElementById('iaModelo').value;
        const regra = BUSCAS_IA.find(b => b.v === busca);
        if (regra?.modelo && !modelo.startsWith(regra.modelo)) throw new Error(`${regra.t} precisa de um modelo ${regra.modelo}*`);
        const campos = { max_buscas_por_cidade: numCampo('iaMaxCidade'), max_buscas_por_tema: numCampo('iaMaxTema'),
            itens_por_execucao: numCampo('iaLote'), limite_gasto_mensal_usd: numCampo('iaLimiteMes'),
            confianca_minima: numCampo('iaConfMin'), tempo_max_execucao_s: numCampo('iaTempoMax') };
        for (const [k, v] of Object.entries(campos)) if (v == null || !isFinite(v) || v < 0) throw new Error(`valor inválido em ${k}`);
        if (campos.confianca_minima > 1) throw new Error('confiança mínima vai de 0 a 1');
        if (campos.tempo_max_execucao_s > 140) throw new Error('tempo máximo até 140 s (a Edge Function tem limite de 150 s no plano grátis)');

        const precos = { busca: {}, modelos: {} };
        document.querySelectorAll('[data-preco-busca]').forEach(el => {
            const k = el.dataset.precoBusca; const v = Number(String(el.value).replace(',', '.'));
            if (!isFinite(v) || v < 0 || el.value === '') throw new Error(`preço inválido: ${k}`);
            (precos.busca[k] = precos.busca[k] || {})[el.dataset.campo] = v;
        });
        document.querySelectorAll('[data-preco-modelo]').forEach(el => {
            const k = el.dataset.precoModelo; const v = Number(String(el.value).replace(',', '.'));
            if (!isFinite(v) || v < 0 || el.value === '') throw new Error(`preço inválido: ${k}`);
            (precos.modelos[k] = precos.modelos[k] || {})[el.dataset.campo] = v;
        });
        if (!precos.modelos[modelo]) throw new Error(`cadastre o preço do modelo ${modelo}`);

        await salvarConfiguracao('coleta_ia', { busca, modelo, ...campos });
        await salvarConfiguracao('precos_ia', precos, true);
        await carregarColetaAdmin();
        msgColeta('iaMsgProvedor', 'Salvo — vale na próxima rodada.', true);
    } catch (e) { msgColeta('iaMsgProvedor', 'Não salvou: ' + e.message, false); }
}

async function alternarColetaIa(ligar, caixa) {
    const aviso = ligar
        ? 'Ligar a coleta com IA?\n\nA partir de agora as pesquisas no site e a rotina diária vão chamar a IA (com custo), dentro dos limites de gasto configurados.'
        : 'Desligar a coleta com IA? Nada mais será coletado e o site volta a mostrar "em breve" nos campos vazios.';
    if (!confirm(aviso)) { caixa.checked = !ligar; return; }
    try {
        await salvarConfiguracao('coleta_ia_ativa', ligar, true);
        carregarColetaAdmin();
    } catch (e) { caixa.checked = !ligar; alert('Não salvou: ' + e.message); }
}

// ---------------------------------------------------------------------
// Cidades (temperatura)
// ---------------------------------------------------------------------
// "padrão: 90 dias" ao lado do campo; em laranja quando o valor atual é diferente
function rotuloPadrao(atual, padrao, unidade = '') {
    if (padrao === undefined) return '';
    const txt = padrao == null ? 'só se faltar' : `${padrao}${unidade}`;
    const mudou = (atual ?? null) !== (padrao ?? null);
    return `<span class="font-normal ${mudou ? 'text-amber-600' : 'text-slate-400'}" data-padrao>padrão: ${escaparHtml(txt)}${mudou ? ' · alterado' : ''}</span>`;
}

function renderizarCidades() {
    const { temp, fila, painel } = _coleta;
    const pt = _coleta.padroes.temperatura || {};
    const t = painel.temperaturas || {};
    const campo = (id, rot, val, ajuda, chave) => `<div><label class="font-bold text-slate-600 mb-1 flex flex-wrap justify-between gap-x-2">${rot} ${chave ? rotuloPadrao(val, pt[chave]) : ''}</label><input id="${id}" value="${val ?? ''}" class="${CLS_INPUT}">${ajuda ? `<p class="text-[10px] text-slate-400 mt-1">${ajuda}</p>` : ''}</div>`;
    document.getElementById('cartaoCidades').innerHTML = `
        <h4 class="font-black text-slate-900 text-sm mb-3 flex items-center gap-2"><i class="fa-solid fa-temperature-half text-rose-500"></i> Cidades</h4>
        <div class="grid grid-cols-4 gap-2 mb-4 text-center">
            <div class="bg-rose-50 rounded-lg p-2"><div class="text-lg font-black text-rose-600">${t.ativa ?? 0}</div><div class="text-[10px] text-slate-500">ativas</div></div>
            <div class="bg-amber-50 rounded-lg p-2"><div class="text-lg font-black text-amber-600">${t.morna ?? 0}</div><div class="text-[10px] text-slate-500">mornas</div></div>
            <div class="bg-sky-50 rounded-lg p-2"><div class="text-lg font-black text-sky-600">${t.fria_pesquisadas ?? 0}</div><div class="text-[10px] text-slate-500">frias já pesquisadas</div></div>
            <div class="bg-slate-50 rounded-lg p-2"><div class="text-lg font-black text-slate-600">${Number(t.fria_total ?? 0).toLocaleString('pt-BR')}</div><div class="text-[10px] text-slate-500">frias no total</div></div>
        </div>
        <div class="grid grid-cols-2 gap-3">
            ${campo('tpPesquisas', 'Pesquisas para ativar', temp.pesquisas_para_ativar ?? 3, 'sessões diferentes', 'pesquisas_para_ativar')}
            ${campo('tpJanela', 'Janela (dias)', temp.janela_ativacao_dias ?? 30, 'em quantos dias contar as pesquisas', 'janela_ativacao_dias')}
            ${campo('tpAtiva', 'Ativa por (dias)', temp.ativa_dias ?? 30, 'desde a última pesquisa', 'ativa_dias')}
            ${campo('tpMorna', 'Morna por (dias)', temp.morna_dias ?? 180, 'depois disso, fria', 'morna_dias')}
            ${campo('tpMult', 'Multiplicador da morna', temp.multiplicador_morna ?? 2, 'intervalo × N nas mornas', 'multiplicador_morna')}
            ${campo('tpLimiteDia', 'Cidades sob demanda por dia', fila.max_cidades_sob_demanda_por_dia ?? 30, 'acima disso vão para a rotina')}
        </div>
        <p class="text-[10px] text-slate-400 mt-3">Ativa: prioritária, ou N pesquisas na janela. Morna: N pesquisas nos últimos dias da morna. Fria: fora da rotina — só coleta quando alguém pesquisa e o dado passou da idade mínima do grupo. ${t.prioritarias ? `${t.prioritarias} prioritária(s).` : ''}</p>
        <div class="flex gap-2 mt-3">
            <button onclick="salvarCidades()" class="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 rounded-lg cursor-pointer"><i class="fa-solid fa-floppy-disk mr-1"></i> Salvar regras das cidades</button>
            <button onclick="restaurarPadraoTemperatura()" class="border border-slate-300 text-slate-600 hover:bg-slate-50 font-bold px-3 py-2 rounded-lg cursor-pointer nowrap"><i class="fa-solid fa-rotate-left mr-1"></i> Voltar ao padrão</button>
        </div>
        <div id="iaMsgCidades"></div>`;
}

async function restaurarPadraoTemperatura() {
    const p = _coleta.padroes.temperatura || {};
    if (!confirm(`Voltar as regras das cidades ao padrão?\n\n${p.pesquisas_para_ativar} pesquisas em ${p.janela_ativacao_dias} dias para ativar · ativa por ${p.ativa_dias} dias · morna por ${p.morna_dias} dias · multiplicador ${p.multiplicador_morna}\n\n(Cidades sob demanda por dia não muda.)`)) return;
    const { error } = await sb.rpc('restaurar_padrao_temperatura');
    if (error) return msgColeta('iaMsgCidades', 'Não restaurou: ' + error.message, false);
    await carregarColetaAdmin();
    msgColeta('iaMsgCidades', 'Regras das cidades de volta ao padrão.', true);
}

async function salvarCidades() {
    try {
        const v = { pesquisas_para_ativar: numCampo('tpPesquisas'), janela_ativacao_dias: numCampo('tpJanela'),
            ativa_dias: numCampo('tpAtiva'), morna_dias: numCampo('tpMorna'), multiplicador_morna: numCampo('tpMult') };
        for (const [k, x] of Object.entries(v)) if (!Number.isInteger(x) || x < 1) throw new Error(`${k} precisa ser inteiro ≥ 1`);
        if (v.morna_dias < v.ativa_dias) throw new Error('dias da morna devem ser ≥ dias da ativa');
        const limiteDia = numCampo('tpLimiteDia');
        if (!Number.isInteger(limiteDia) || limiteDia < 0) throw new Error('cidades por dia precisa ser inteiro ≥ 0');
        await salvarConfiguracao('temperatura', v);
        await salvarConfiguracao('fila', { max_cidades_sob_demanda_por_dia: limiteDia });
        await carregarColetaAdmin();
        msgColeta('iaMsgCidades', 'Salvo — vale no próximo cálculo de temperatura (rotina diária ou próxima pesquisa).', true);
    } catch (e) { msgColeta('iaMsgCidades', 'Não salvou: ' + e.message, false); }
}

// ---------------------------------------------------------------------
// Grupos
// ---------------------------------------------------------------------
function proximaExecucao(g) {
    if (!g.ativo) return 'grupo inativo';
    if (!g.intervalo_dias) return 'só quando faltar dado ou no "Rodar agora"';
    if (!g.ultima_execucao) return 'na próxima rotina (todo dia, 04:00)';
    const d = new Date(new Date(g.ultima_execucao).getTime() + g.intervalo_dias * 864e5);
    return 'a partir de ' + d.toLocaleDateString('pt-BR') + ' (rotina diária, 04:00)';
}

function renderizarGrupos() {
    const { grupos, temp } = _coleta;
    const idades = temp.idade_minima_sob_demanda_dias || {};
    document.getElementById('cartoesGrupos').innerHTML = grupos.map(g => {
        const personalizado = g.intervalo_dias != null && !INTERVALOS_IA.includes(g.intervalo_dias);
        const opcoes = INTERVALOS_IA.map(d => `<option value="${d}" ${g.intervalo_dias === d ? 'selected' : ''}>a cada ${d} dias</option>`).join('')
            + `<option value="personalizado" ${personalizado ? 'selected' : ''}>personalizado…</option>`
            + `<option value="nunca" ${g.intervalo_dias == null ? 'selected' : ''}>nunca (só se faltar)</option>`;
        const idade = idades[g.chave];
        const pg = (_coleta.padroes.grupos || {})[g.chave] || {};
        return `<div class="bg-white rounded-xl p-5 shadow-sm border ${g.ativo ? 'border-slate-200' : 'border-slate-200 opacity-70'} text-xs">
            <div class="flex items-start justify-between mb-3">
                <div><h4 class="font-black text-slate-900 text-sm">${escaparHtml(g.nome)}</h4><div class="text-[10px] text-slate-400">${escaparHtml(g.descricao || '')}</div></div>
                <label class="flex items-center gap-1 font-bold text-slate-600 nowrap"><input type="checkbox" id="gAtivo${g.id}" ${g.ativo ? 'checked' : ''}> ativo</label>
            </div>
            <div class="grid grid-cols-2 gap-2">
                <div class="col-span-2"><label class="font-bold text-slate-600 mb-1 flex flex-wrap justify-between gap-x-2">Recoletar ${rotuloPadrao(g.intervalo_dias ?? null, pg.intervalo_dias, ' dias')}</label>
                    <div class="flex gap-2"><select id="gInt${g.id}" onchange="document.getElementById('gIntP${g.id}').classList.toggle('hidden', this.value!=='personalizado')" class="${CLS_INPUT} bg-white">${opcoes}</select>
                    <input id="gIntP${g.id}" value="${personalizado ? g.intervalo_dias : ''}" placeholder="dias" class="${CLS_INPUT} w-20 ${personalizado ? '' : 'hidden'}"></div></div>
                <div class="col-span-2"><label class="font-bold text-slate-600 mb-1 flex flex-wrap justify-between gap-x-2">Idade mínima p/ coletar quando alguém pesquisa (dias) ${rotuloPadrao(idade ?? null, pg.idade_minima_sob_demanda_dias, ' dias')}</label>
                    <input id="gIdade${g.id}" value="${idade ?? ''}" placeholder="vazio = só se faltar o dado" class="${CLS_INPUT}"></div>
                <div><label class="font-bold text-slate-600 block mb-1">Gasto máx. por rodada (US$)</label><input id="gGasto${g.id}" value="${g.limite_gasto_usd}" class="${CLS_INPUT}"></div>
                <div><label class="font-bold text-slate-600 block mb-1">Variação p/ revisão (%)</label><input id="gVar${g.id}" value="${g.limite_variacao_pct}" class="${CLS_INPUT}"></div>
            </div>
            <div class="mt-3 text-[10px] text-slate-500 space-y-0.5">
                <div>Última execução: <b>${g.ultima_execucao ? dataHoraBR(g.ultima_execucao) : 'nunca'}</b></div>
                <div>Próxima: <b>${proximaExecucao(g)}</b></div>
            </div>
            <div class="flex gap-2 mt-3">
                <button onclick="salvarGrupo(${g.id})" class="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 rounded-lg cursor-pointer"><i class="fa-solid fa-floppy-disk mr-1"></i> Salvar</button>
                <button onclick="rodarGrupoAgora(${g.id})" title="Coloca todas as cidades ativas na fila deste grupo e dispara a coleta" class="flex-1 border border-indigo-300 text-indigo-700 hover:bg-indigo-50 font-bold py-2 rounded-lg cursor-pointer"><i class="fa-solid fa-play mr-1"></i> Rodar agora</button>
            </div>
            <button onclick="restaurarPadraoGrupo(${g.id})" class="mt-2 w-full text-slate-500 hover:text-slate-800 font-bold py-1 cursor-pointer"><i class="fa-solid fa-rotate-left mr-1"></i> Voltar ao padrão (intervalo e idade mínima)</button>
            <div id="gMsg${g.id}"></div>
        </div>`;
    }).join('');
}

async function restaurarPadraoGrupo(id) {
    const g = _coleta.grupos.find(x => x.id === id);
    const p = (_coleta.padroes.grupos || {})[g.chave];
    if (!p) return msgColeta('gMsg' + id, 'Este grupo não tem padrão cadastrado (rode a migration 18).', false);
    const dias = v => v == null ? 'só se faltar o dado' : `${v} dias`;
    if (!confirm(`Voltar "${g.nome}" ao padrão?\n\nRecoletar: ${p.intervalo_dias == null ? 'nunca (só se faltar)' : `a cada ${p.intervalo_dias} dias`}\nIdade mínima sob demanda: ${dias(p.idade_minima_sob_demanda_dias)}\n\n(Gasto máximo, variação e ativo não mudam.)`)) return;
    const { error } = await sb.rpc('restaurar_padrao_grupo', { p_grupo_id: id });
    if (error) return msgColeta('gMsg' + id, 'Não restaurou: ' + error.message, false);
    await carregarColetaAdmin();
    msgColeta('gMsg' + id, 'De volta ao padrão.', true);
}

async function salvarGrupo(id) {
    const g = _coleta.grupos.find(x => x.id === id);
    try {
        const sel = document.getElementById('gInt' + id).value;
        const intervalo = sel === 'nunca' ? null : sel === 'personalizado' ? numCampo('gIntP' + id) : Number(sel);
        if (intervalo != null && (!Number.isInteger(intervalo) || intervalo < 1)) throw new Error('intervalo precisa ser inteiro ≥ 1');
        const idade = numCampo('gIdade' + id);
        if (idade != null && (!Number.isInteger(idade) || idade < 0)) throw new Error('idade mínima precisa ser inteiro ≥ 0');
        const gasto = numCampo('gGasto' + id), variacao = numCampo('gVar' + id);
        if (gasto == null || !(gasto > 0)) throw new Error('gasto máximo precisa ser maior que 0');
        if (variacao == null || variacao < 0) throw new Error('variação precisa ser ≥ 0');
        const { data, error } = await sb.from('grupos').update({
            intervalo_dias: intervalo, limite_gasto_usd: gasto, limite_variacao_pct: variacao,
            ativo: document.getElementById('gAtivo' + id).checked,
        }).eq('id', id).select('id');
        if (error) throw new Error(error.message);
        if (!data || !data.length) throw new Error('sem permissão de administrador');
        const idades = { ...(_coleta.temp.idade_minima_sob_demanda_dias || {}), [g.chave]: idade };
        await salvarConfiguracao('temperatura', { idade_minima_sob_demanda_dias: idades });
        await carregarColetaAdmin();
        msgColeta('gMsg' + id, 'Salvo — vale na próxima rodada.', true);
    } catch (e) { msgColeta('gMsg' + id, 'Não salvou: ' + e.message, false); }
}

async function rodarGrupoAgora(id) {
    const g = _coleta.grupos.find(x => x.id === id);
    if (!confirm(`Coletar "${g.nome}" agora para todas as cidades ativas (mesmo com dado em dia)?\nIsso tem custo de IA.`)) return;
    try {
        const { data, error } = await sb.rpc('rodar_agora', { p_grupo_id: id });
        if (error) throw new Error(error.message);
        msgColeta('gMsg' + id, `${data || 0} cidade(s) na fila. Disparando…`, null);
        await dispararColetaAgora('gMsg' + id);
    } catch (e) { msgColeta('gMsg' + id, 'Erro: ' + e.message, false); }
}

// Chama a Edge Function com o login do admin (processa um lote da fila)
async function dispararColetaAgora(idMsg = 'iaMsgColeta') {
    const btn = document.getElementById('btnAtualizarIA');
    btn.disabled = true;
    msgColeta(idMsg, 'Coletando… (pode levar até 2 minutos)', null);
    let texto, ok;
    try {
        const { data, error } = await sb.functions.invoke('coletar', { body: { modo: 'fila' } });
        if (error) throw new Error(error.message);
        const textos = { desligada: 'A coleta com IA está desligada (ligue no cartão Provedor de IA).', fila_vazia: 'A fila está vazia.',
                         limite_mensal: 'Limite de gasto do mês atingido.', sem_preco: 'Falta preço: ' + (data.mensagem || ''), erro: 'Erro: ' + (data.mensagem || '') };
        const exec = (data.execucoes || []).map(x => `grupo ${x.grupo_id}: ${x.status}, ${x.cidades} cidade(s), ${x.buscas} busca(s), ${usd(x.custo_usd, 4)}`).join(' · ');
        texto = textos[data.status] || ('Rodada concluída. ' + exec + ' — a fila continua sozinha a cada minuto.');
        ok = data.status === 'ok';
    } catch (e) {
        texto = 'Não foi possível chamar a Edge Function "coletar": ' + e.message + ' (ela foi publicada? veja supabase/README.md)';
        ok = false;
    } finally {
        btn.disabled = false;
        await Promise.all([carregarHistoricoIA(), carregarColetaAdmin()]);
        msgColeta(idMsg, texto, ok);   // depois de redesenhar, para a mensagem não sumir
    }
}

// ---------------------------------------------------------------------
// Sugestões de intervalo (grupos que quase não mudam)
// ---------------------------------------------------------------------
function renderizarSugestoesIntervalo() {
    const s = _coleta.sugestoes;
    const el = document.getElementById('cartaoSugestoes');
    if (!s.length) { el.innerHTML = ''; return; }
    el.innerHTML = `<div class="bg-sky-50 border border-sky-200 rounded-xl p-4 text-xs">
        <h4 class="font-black text-sky-800 mb-2"><i class="fa-solid fa-lightbulb mr-1"></i> Sugestões de intervalo</h4>
        ${s.map(x => `<div class="flex flex-wrap items-center justify-between gap-2 py-1">
            <span><b>${escaparHtml(x.grupo)}</b>: as últimas ${x.execucoes} execuções variaram em média ${Number(x.variacao_media_pct).toLocaleString('pt-BR')}% — aumentar de ${x.intervalo_atual} para ${x.intervalo_sugerido} dias economiza coletas.</span>
            <button onclick="aplicarSugestao(${x.grupo_id}, ${x.intervalo_sugerido})" class="bg-sky-600 hover:bg-sky-700 text-white font-bold px-3 py-1 rounded-lg cursor-pointer">Aplicar</button></div>`).join('')}
    </div>`;
}

async function aplicarSugestao(grupoId, intervalo) {
    const { data, error } = await sb.from('grupos').update({ intervalo_dias: intervalo }).eq('id', grupoId).select('id');
    if (error || !data?.length) return alert('Não aplicou: ' + (error?.message || 'sem permissão'));
    carregarColetaAdmin();
}

// ---------------------------------------------------------------------
// Revisão
// ---------------------------------------------------------------------
let _revisao = [];

function formatarParaExibir(tipo, num, txt) {
    if (tipo === 'texto' || tipo === 'faixa') return txt;
    if (num == null) return null;
    if (tipo === 'moeda') return 'R$ ' + num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (tipo === 'percentual') return num.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%';
    if (tipo === 'posicao') return Math.round(num) + 'º';
    return num.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
}

async function carregarRevisao() {
    const el = document.getElementById('listaRevisao');
    const { data, error } = await sb.from('historico')
        .select('id,valor_anterior_exibicao,valor_novo_num,valor_novo_texto,valor_novo_exibicao,variacao_pct,fonte_nome,fonte_url,data_referencia,motivo,criado_em,municipios(nome,estados(sigla)),indicadores(nome,tipo,unidade)')
        .eq('status', 'pendente').order('criado_em').limit(200);
    if (error) { el.innerHTML = `<div class="p-5 text-red-500 font-bold">${escaparHtml(error.message)}</div>`; return; }
    _revisao = data || [];
    atualizarBadgeRevisao(_revisao.length);
    if (!_revisao.length) { el.innerHTML = '<div class="p-5 text-slate-400 text-center italic">Nada para revisar. 🎉</div>'; return; }
    el.innerHTML = `<table class="w-full"><thead><tr class="bg-slate-50 text-slate-500 uppercase text-[10px] tracking-wider text-left">
        <th class="px-4 py-2">Cidade / indicador</th><th class="px-4 py-2">Atual</th><th class="px-4 py-2">Novo</th><th class="px-4 py-2">Variação</th>
        <th class="px-4 py-2">Fonte</th><th class="px-4 py-2">Motivo</th><th class="px-4 py-2"></th></tr></thead><tbody class="divide-y divide-slate-100">
        ${_revisao.map(h => {
            const url = /^https?:\/\//i.test(h.fonte_url || '') ? h.fonte_url : null;
            const fonte = url ? `<a href="${escaparHtml(url)}" target="_blank" rel="noopener noreferrer" class="text-indigo-600 hover:underline">${escaparHtml(h.fonte_nome || 'abrir fonte')} <i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i></a>` : escaparHtml(h.fonte_nome || '—');
            const v = h.variacao_pct == null ? '—' : `<span class="${Math.abs(h.variacao_pct) > 30 ? 'text-red-600' : 'text-amber-600'} font-bold">${h.variacao_pct > 0 ? '+' : ''}${Number(h.variacao_pct).toLocaleString('pt-BR')}%</span>`;
            return `<tr class="align-top"><td class="px-4 py-3"><b>${escaparHtml(h.municipios?.nome || '')}/${escaparHtml(h.municipios?.estados?.sigla || '')}</b><div class="text-slate-500">${escaparHtml(h.indicadores?.nome || '')}</div><div class="text-[10px] text-slate-400">${dataHoraBR(h.criado_em)}</div></td>
                <td class="px-4 py-3 text-slate-500">${escaparHtml(h.valor_anterior_exibicao || '—')}</td>
                <td class="px-4 py-3 font-bold text-slate-900">${escaparHtml(h.valor_novo_exibicao || h.valor_novo_texto || '—')}</td>
                <td class="px-4 py-3">${v}</td>
                <td class="px-4 py-3">${fonte}<div class="text-[10px] text-slate-400">${h.data_referencia ? 'ref. ' + formatarData(h.data_referencia) : ''}</div></td>
                <td class="px-4 py-3 text-slate-500">${escaparHtml(h.motivo || '')}</td>
                <td class="px-4 py-3 nowrap"><button onclick="aprovarRevisao(${h.id})" class="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-2 py-1 rounded cursor-pointer">Aprovar</button>
                    <button onclick="aprovarRevisao(${h.id}, true)" class="border border-slate-300 text-slate-700 font-bold px-2 py-1 rounded hover:bg-slate-50 cursor-pointer">Editar e aprovar</button>
                    <button onclick="rejeitarRevisao(${h.id})" class="border border-red-200 text-red-600 font-bold px-2 py-1 rounded hover:bg-red-50 cursor-pointer">Rejeitar</button></td></tr>`;
        }).join('')}</tbody></table>`;
}

async function aprovarRevisao(id, editar = false) {
    const h = _revisao.find(x => x.id === id);
    const args = { p_historico_id: id };
    if (editar) {
        const tipo = h.indicadores?.tipo;
        const ehTexto = tipo === 'texto' || tipo === 'faixa';
        const atual = ehTexto ? (h.valor_novo_texto || '') : (h.valor_novo_num != null ? String(h.valor_novo_num).replace('.', ',') : '');
        const novo = prompt(`Valor correto para "${h.indicadores?.nome}" (${h.indicadores?.unidade}):`, atual);
        if (novo == null) return;
        if (ehTexto) {
            if (!novo.trim()) return;
            args.p_valor_texto = novo.trim();
            args.p_valor_exibicao = novo.trim();
        } else {
            const n = Number(novo.replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, ''));
            if (!isFinite(n)) return alert('Número inválido.');
            args.p_valor_num = n;
            args.p_valor_exibicao = formatarParaExibir(tipo, n, null);
        }
        args.p_obs = 'editado no painel';
    }
    const { error } = await sb.rpc('aprovar_revisao', args);
    msgColeta('msgRevisao', error ? 'Erro: ' + error.message : 'Aprovado e publicado.', !error);
    carregarRevisao();
}

async function rejeitarRevisao(id) {
    const obs = prompt('Motivo da rejeição (opcional):', '');
    if (obs == null) return;
    const { error } = await sb.rpc('rejeitar_revisao', { p_historico_id: id, p_obs: obs || null });
    msgColeta('msgRevisao', error ? 'Erro: ' + error.message : 'Rejeitado.', !error);
    carregarRevisao();
}

// ---------------------------------------------------------------------
// Piloto
// ---------------------------------------------------------------------
let _pilotoRodando = false;

async function carregarPiloto(rodada) {
    const conf = await lerConfiguracoes(['coleta_ia']).catch(() => ({}));
    const c = conf.coleta_ia || {};
    document.getElementById('pilotoConfig').innerHTML =
        `<div><b>Combinações:</b> ${(c.piloto_combinacoes || []).map(x => escaparHtml(x.rotulo || `${x.busca} + ${x.modelo}`)).join(' · ') || '—'}</div>`
        + `<div><b>Cidades:</b> ${(c.piloto_cidades || []).map(x => escaparHtml(x.join('/'))).join(' · ') || '—'}</div>`
        + '<div class="text-[10px] text-slate-400 mt-1">Para mudar, edite configuracoes.coleta_ia (piloto_combinacoes e piloto_cidades) no Supabase.</div>';
    const { data, error } = await sb.rpc('piloto_resumo', { p_rodada: rodada ?? null });
    if (error) { document.getElementById('pilotoMsg').textContent = 'Erro: ' + error.message; return; }
    renderizarPiloto(data);
}

function renderizarPiloto(r) {
    const sel = document.getElementById('pilotoRodada');
    const comp = document.getElementById('pilotoComparacao');
    const vals = document.getElementById('pilotoValores');
    if (!r) { sel.innerHTML = '<option>nenhuma rodada</option>'; comp.innerHTML = ''; vals.innerHTML = ''; return; }
    sel.innerHTML = (r.rodadas || []).map(x => `<option value="${x.id}" ${x.id === r.rodada.id ? 'selected' : ''}>Rodada ${x.id} — ${dataHoraBR(x.criado_em)}</option>`).join('');
    const pend = r.tarefas?.pendentes || 0;
    document.getElementById('btnPilotoContinuar').classList.toggle('hidden', !pend || _pilotoRodando);
    if (!_pilotoRodando) document.getElementById('pilotoMsg').textContent = pend ? `${pend} de ${r.tarefas.total} tarefas pendentes` : `${r.tarefas.total} tarefas concluídas (${r.tarefas.erros} com erro)`;

    comp.innerHTML = `<div class="bg-white rounded-xl shadow-sm border border-slate-200 overflow-x-auto"><table class="w-full text-xs">
        <thead><tr class="bg-slate-50 text-slate-500 uppercase text-[10px] tracking-wider text-left"><th class="px-4 py-2">Combinação</th><th class="px-4 py-2 text-right">Preenchidos</th><th class="px-4 py-2 text-right">Inválidos</th><th class="px-4 py-2 text-right">Não achou</th><th class="px-4 py-2 text-right">Custo real</th><th class="px-4 py-2 text-right">Tempo</th><th class="px-4 py-2 text-right">Buscas</th><th class="px-4 py-2 text-right">Tokens (entr./saída)</th><th class="px-4 py-2 text-right">Tarefas</th></tr></thead>
        <tbody class="divide-y divide-slate-100">${(r.combinacoes || []).map(c => `<tr>
            <td class="px-4 py-2 font-bold text-slate-800">${escaparHtml(c.rotulo)}</td>
            <td class="px-4 py-2 text-right font-black text-emerald-600">${c.validos}</td>
            <td class="px-4 py-2 text-right text-red-500">${c.invalidos}</td>
            <td class="px-4 py-2 text-right text-slate-500">${c.ausentes}</td>
            <td class="px-4 py-2 text-right font-bold">${usd(c.custo_usd, 4)}</td>
            <td class="px-4 py-2 text-right">${(Number(c.tempo_ms || 0) / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} s</td>
            <td class="px-4 py-2 text-right">${c.buscas}</td>
            <td class="px-4 py-2 text-right">${Number(c.tokens_entrada).toLocaleString('pt-BR')} / ${Number(c.tokens_saida).toLocaleString('pt-BR')}</td>
            <td class="px-4 py-2 text-right">${c.concluidas}/${c.tarefas}${c.erros ? ` <span class="text-red-500">(${c.erros} erro)</span>` : ''}</td></tr>`).join('')}</tbody></table></div>`;

    // valores lado a lado: cidade → indicador → combinação
    const rotulos = (r.combinacoes || []).map(c => c.rotulo);
    const porCidade = new Map();
    for (const x of r.resultados || []) {
        if (!porCidade.has(x.municipio)) porCidade.set(x.municipio, new Map());
        const m = porCidade.get(x.municipio);
        if (!m.has(x.chave)) m.set(x.chave, { nome: x.indicador, ordem: x.ordem, por: {} });
        m.get(x.chave).por[x.rotulo] = x;
    }
    const celula = x => {
        if (!x) return '<span class="text-slate-300">—</span>';
        if (x.situacao === 'ausente') return '<span class="text-slate-400 italic">não achou</span>';
        const url = /^https?:\/\//i.test(x.fonte_url || '') ? x.fonte_url : null;
        const link = url ? ` <a href="${escaparHtml(url)}" target="_blank" rel="noopener noreferrer" title="${escaparHtml((x.fonte_nome || '') + (x.data_referencia ? ' · ' + x.data_referencia : ''))}" class="text-indigo-500"><i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i></a>` : '';
        const cls = x.situacao === 'invalido' ? 'text-red-600 line-through' : 'text-slate-900 font-bold';
        const conf = x.confianca != null ? `<span class="text-[9px] text-slate-400"> ${Math.round(x.confianca * 100)}%</span>` : '';
        return `<span class="${cls}" title="${escaparHtml(x.motivo || '')}">${escaparHtml(x.valor || '?')}</span>${conf}${link}${x.situacao === 'invalido' ? `<div class="text-[9px] text-red-500">${escaparHtml(x.motivo || '')}</div>` : ''}`;
    };
    vals.innerHTML = [...porCidade.entries()].map(([cidade, inds]) => `
        <details class="bg-white rounded-xl shadow-sm border border-slate-200 mb-3" ${porCidade.size === 1 ? 'open' : ''}>
            <summary class="px-5 py-3 font-black text-slate-900 text-sm cursor-pointer">${escaparHtml(cidade)}</summary>
            <div class="overflow-x-auto"><table class="w-full text-xs"><thead><tr class="bg-slate-50 text-slate-500 uppercase text-[10px] text-left"><th class="px-4 py-2">Indicador</th>${rotulos.map(t => `<th class="px-4 py-2">${escaparHtml(t)}</th>`).join('')}</tr></thead>
            <tbody class="divide-y divide-slate-100">${[...inds.values()].sort((a, b) => a.ordem - b.ordem).map(i => `<tr class="align-top"><td class="px-4 py-2 text-slate-600">${escaparHtml(i.nome)}</td>${rotulos.map(t => `<td class="px-4 py-2">${celula(i.por[t])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
        </details>`).join('');
}

async function iniciarPiloto() {
    if (!confirm('Criar uma rodada do piloto e rodar agora?\n\nFaz chamadas PAGAS a cada provedor configurado (5 cidades × combinações × 4 grupos), dentro do limite de gasto do mês. Nada é publicado no site.')) return;
    const { data, error } = await sb.rpc('piloto_criar', {});
    if (error) return alert('Não criou: ' + error.message);
    await rodarPiloto(data);
}

async function continuarPiloto() {
    const rodada = Number(document.getElementById('pilotoRodada').value);
    if (rodada) await rodarPiloto(rodada);
}

// Chama a Edge Function em sequência até a rodada terminar (cada chamada roda ~100 s)
async function rodarPiloto(rodada) {
    _pilotoRodando = true;
    const msg = document.getElementById('pilotoMsg');
    document.getElementById('btnPilotoNovo').disabled = true;
    document.getElementById('btnPilotoContinuar').classList.add('hidden');
    try {
        for (let volta = 1; volta <= 60; volta++) {
            msg.textContent = `Rodando o piloto… (chamada ${volta})`;
            const { data, error } = await sb.functions.invoke('coletar', { body: { modo: 'piloto', rodada } });
            if (error) throw new Error(error.message);
            await carregarPiloto(rodada);
            if (data.fim) { msg.textContent = 'Piloto concluído.'; break; }
            if (data.mensagem) { msg.textContent = data.mensagem; break; }
        }
    } catch (e) {
        msg.textContent = 'Parou: ' + e.message + ' — use "Continuar rodada".';
    } finally {
        _pilotoRodando = false;
        document.getElementById('btnPilotoNovo').disabled = false;
        carregarPiloto(rodada);
    }
}
