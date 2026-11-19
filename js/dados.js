// ===================== DADOS (lidos do Supabase) =====================
// Nada de dados fixos: catálogo, cidades, valores e parâmetros vêm do banco.
const estado = {
    carregado: false,
    erro: null,
    indicadores: [],          // public.indicadores (ativos), na ordem da tabela
    estados: [],              // public.estados (UFs)
    parametros: null,         // configuracoes.parametros_calculo
    coletaIaAtiva: false,     // configuracoes.coleta_ia_ativa (false → indicadores da IA mostram "em breve")
    cidades: { A: null, B: null },  // { id, nome, uf }
    valores: {}               // municipio_id -> { chave_indicador: linha de public.valores }
};
const indicadorPorId = new Map();
const COLUNAS_VALORES = 'indicador_id,valor_num,valor_texto,valor_exibicao,fonte_nome,fonte_url,data_referencia,status,coletado_em';

async function carregarCatalogo() {
    const [ind, est, par] = await Promise.all([
        sb.from('indicadores')
          .select('id,chave,nome,unidade,bloco,subbloco,ordem,origem,tipo,comparavel,calculo')
          .order('ordem'),
        sb.from('estados').select('id,sigla,nome').order('sigla'),
        sb.from('configuracoes').select('chave,valor').in('chave', ['parametros_calculo', 'coleta_ia_ativa'])
    ]);
    if (ind.error) throw ind.error;
    if (est.error) throw est.error;

    estado.indicadores = ind.data || [];
    indicadorPorId.clear();
    estado.indicadores.forEach(i => indicadorPorId.set(i.id, i));
    estado.estados = est.data || [];

    const conf = Object.fromEntries((par.error ? [] : par.data || []).map(c => [c.chave, c.valor]));
    if (!conf.parametros_calculo) {
        console.warn('CompareCidades: parâmetros do questionário (configuracoes.parametros_calculo) não encontrados — os Gastos Estimados ficam em branco.');
        estado.parametros = null;
    } else {
        estado.parametros = conf.parametros_calculo;
    }
    estado.coletaIaAtiva = conf.coleta_ia_ativa === true;
    estado.carregado = true;
}

// Valores de um município → { chave: linha }
async function carregarValores(municipioId) {
    const { data, error } = await sb.from('valores').select(COLUNAS_VALORES).eq('municipio_id', municipioId);
    if (error) throw error;
    const mapa = {};
    (data || []).forEach(v => {
        const ind = indicadorPorId.get(v.indicador_id);
        if (ind) mapa[ind.chave] = v;
    });
    estado.valores[municipioId] = mapa;
    return mapa;
}

// Lista de municípios de uma UF (para o seletor), em cache
const cacheMunicipiosUF = {};
async function listarMunicipiosDaUF(sigla) {
    if (cacheMunicipiosUF[sigla]) return cacheMunicipiosUF[sigla];
    const uf = estado.estados.find(e => e.sigla === sigla);
    if (!uf) return [];
    const { data, error } = await sb.from('municipios').select('id,nome').eq('estado_id', uf.id).order('nome');
    if (error) throw error;
    cacheMunicipiosUF[sigla] = (data || []).map(m => ({ id: m.id, nome: m.nome, uf: sigla }));
    return cacheMunicipiosUF[sigla];
}

// Busca sem acento em todo o Brasil (ou numa UF) — função buscar_municipios do banco
async function buscarMunicipios(termo, uf) {
    const { data, error } = await sb.rpc('buscar_municipios', { p_termo: termo, p_uf: uf || null, p_limite: 20 });
    if (error) throw error;
    return (data || []).map(m => ({ id: m.id, nome: m.nome, uf: m.uf }));
}

// ===================== REALTIME =====================
// Quando a coleta grava em public.valores, os campos "coletando…" se preenchem sozinhos.
const canaisValores = new Map();   // municipio_id -> canal
let _renderAgendado = null;

function agendarRender() {
    clearTimeout(_renderAgendado);
    _renderAgendado = setTimeout(() => inicializarTabelaMestre(), 150);
}

function aoMudarValorRealtime(payload) {
    const linha = payload.new && Object.keys(payload.new).length ? payload.new : payload.old;
    if (!linha) return;
    const ind = indicadorPorId.get(linha.indicador_id);
    const mapa = estado.valores[linha.municipio_id];
    if (!ind || !mapa) return;
    if (payload.eventType === 'DELETE') delete mapa[ind.chave];
    else mapa[ind.chave] = linha;
    agendarRender();
}

function sincronizarAssinaturas(idsAtivos) {
    const desejados = new Set(idsAtivos);
    for (const [id, canal] of canaisValores) {
        if (!desejados.has(id)) { sb.removeChannel(canal); canaisValores.delete(id); }
    }
    desejados.forEach(id => {
        if (canaisValores.has(id)) return;
        const canal = sb.channel('valores-' + id)
            .on('postgres_changes',
                { event: '*', schema: 'public', table: 'valores', filter: 'municipio_id=eq.' + id },
                aoMudarValorRealtime)
            .subscribe();
        canaisValores.set(id, canal);
    });
}
