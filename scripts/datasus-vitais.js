#!/usr/bin/env node
// DATASUS (TabNet) — nascidos vivos (SINASC) e óbitos (SIM) por município de residência.
//   natal = nascidos vivos ÷ população × 1.000          (último ano DEFINITIVO)
//   mort  = óbitos ÷ população × 1.000                    (último ano DEFINITIVO)
//   hom   = homicídios (CID-10 X85–Y09, "Agressões") por 100 mil habitantes,
//           MÉDIA dos 3 últimos anos definitivos ÷ população do último ano
//           (em cidade pequena 1 ou 2 casos mudam muito a taxa de um ano só)
// Anos "Preliminares" / "prévia" (avisados na página do TabNet) são ignorados.
// População: estimativa do IBGE (tabela 6579) do mesmo ano; sem estimativa, a mais próxima anterior;
// o Censo 2022 (tabela 4714) cobre 2022.
// Gera supabase/cargas/datasus_vitais.sql.
//
// Uso: node scripts/datasus-vitais.js
'use strict';
const { baixarOk, municipiosIbge, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const TABNET = 'http://tabnet.datasus.gov.br/cgi';
const DEF_NASC = 'sinasc/cnv/nvbr.def', DEF_OBITO = 'sim/cnv/obt10br.def';

// Anos com arquivo e anos marcados como preliminares/prévia
async function anosDefinitivos(def, prefixo) {
    const html = (await baixarOk(`${TABNET}/deftohtm.exe?${def}`)).corpo.toString('latin1');
    const anos = [...html.matchAll(new RegExp(`VALUE="${prefixo}(\\d{2})\\.dbf"`, 'gi'))]
        .map(m => Number(m[1])).map(a => (a < 80 ? 2000 : 1900) + a);   // nvbr99 = 1999, nvbr24 = 2024
    const prelim = new Set([...html.matchAll(/Dados de (\d{4}) - [^<]*?(Preliminar|pr[ée]via)/gi)].map(m => Number(m[1])));
    return anos.filter(a => !prelim.has(a)).sort((a, b) => b - a);
}

// Uma tabela do TabNet: linha = município (código de 6 dígitos) → contagem
async function tabnet(def, incremento, arquivo, filtroExtra = '') {
    const corpo = `Linha=Munic%EDpio&Coluna=--N%E3o-Ativa--&Incremento=${incremento}&Arquivos=${arquivo}` +
                  `&SMunic%EDpio=TODAS_AS_CATEGORIAS__${filtroExtra}&formato=prn&mostre=Mostra`;
    const r = await baixarOk(`${TABNET}/tabcgi.exe?${def}`, {
        metodo: 'POST', envio: corpo, cabecalhos: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    const texto = r.corpo.toString('latin1');
    const mapa = new Map();
    for (const m of texto.matchAll(/^"(\d{6}) [^"]*";(\d+)\s*$/gm)) mapa.set(Number(m[1]), Number(m[2]));
    if (mapa.size < 1000 && !filtroExtra) throw new Error(`TabNet ${def} ${arquivo}: resposta inesperada (${mapa.size} municípios)`);
    return mapa;
}

// População estimada (IBGE 6579) de um ano; sem o ano, o mais próximo anterior (Censo 2022 para 2022)
async function populacao(ano) {
    const per = JSON.parse((await baixarOk('https://servicodados.ibge.gov.br/api/v3/agregados/6579/periodos')).corpo.toString('utf8'))
        .map(p => Number(p.id)).filter(a => a <= ano).sort((a, b) => b - a)[0];
    const usar = ano === 2022 || !per ? null : per;
    const url = usar
        ? `https://servicodados.ibge.gov.br/api/v3/agregados/6579/periodos/${usar}/variaveis/9324?localidades=N6%5Ball%5D`
        : 'https://servicodados.ibge.gov.br/api/v3/agregados/4714/periodos/2022/variaveis/93?localidades=N6%5Ball%5D';
    const j = JSON.parse((await baixarOk(url)).corpo.toString('utf8'));
    const mapa = new Map();
    for (const s of j[0].resultados[0].series) {
        const v = Number(Object.values(s.serie)[0]);
        if (v > 0) mapa.set(Number(s.localidade.id), v);
    }
    return { ano: usar || 2022, mapa };
}

const fmt = (n, c = 1) => n.toLocaleString('pt-BR', { minimumFractionDigits: c, maximumFractionDigits: c });

(async () => {
    const anosN = await anosDefinitivos(DEF_NASC, 'nvbr');
    const anosO = await anosDefinitivos(DEF_OBITO, 'obtbr');
    const ano = Math.min(anosN[0], anosO[0]);
    const anosHom = anosO.filter(a => a <= ano).slice(0, 3);
    if (!ano || anosHom.length < 3) throw new Error('anos definitivos não encontrados no TabNet');
    console.log('Último ano definitivo:', ano, '| homicídios:', anosHom.join(', '));

    const yy = a => String(a).slice(2);
    const nasc = await tabnet(DEF_NASC, 'Nascim_p%2Fresid.m%E3e', `nvbr${yy(ano)}.dbf`);
    const obit = await tabnet(DEF_OBITO, '%D3bitos_p%2FResid%EAnc', `obtbr${yy(ano)}.dbf`);
    const hom = [];
    for (const a of anosHom) hom.push(await tabnet(DEF_OBITO, '%D3bitos_p%2FResid%EAnc', `obtbr${yy(a)}.dbf`, '&SGrupo_CID-10=246'));
    console.log('Municípios — nascimentos:', nasc.size, '| óbitos:', obit.size, '| homicídios (anos):', hom.map(h => h.size).join('/'));

    const pop = await populacao(ano);
    console.log('População: IBGE', pop.ano, '—', pop.mapa.size, 'municípios');

    const { lista } = await municipiosIbge();
    const data = `${ano}-12-31`;
    const intervalo = `${anosHom[anosHom.length - 1]}–${anosHom[0]}`;
    const linhas = [];
    for (const m of lista) {
        const p = pop.mapa.get(m.id), c6 = Math.floor(m.id / 10);
        if (!p) continue;
        // município ausente da tabela do TabNet = 0 casos (a tabela omite linhas zeradas)
        const n = nasc.get(c6) ?? 0, o = obit.get(c6) ?? 0;
        const tn = n / p * 1000, to = o / p * 1000;
        const casos = hom.reduce((s, h) => s + (h.get(c6) ?? 0), 0);
        const th = casos / anosHom.length / p * 100000;
        linhas.push({ m: m.id, c: 'natal', n: Math.round(tn * 100) / 100, e: `${fmt(tn)} por mil hab.`, r: data });
        linhas.push({ m: m.id, c: 'mort', n: Math.round(to * 100) / 100, e: `${fmt(to)} por mil hab.`, r: data });
        linhas.push({ m: m.id, c: 'hom', n: Math.round(th * 100) / 100,
                      e: `${fmt(th)} por 100 mil hab. (média ${intervalo}: ${casos} casos)`, r: data });
    }
    console.log('Linhas geradas:', linhas.length);
    if (linhas.length < 15000) throw new Error('poucas linhas — verifique a resposta do TabNet');

    const nomeFonte = `DATASUS — SINASC e SIM ${ano} (dados definitivos, por município de residência); taxas sobre a população IBGE ${pop.ano}. ` +
                      `Homicídios = agressões (CID-10 X85–Y09), média ${intervalo}`;
    const destino = gravarSql('datasus_vitais.sql',
        `${nomeFonte}.\nFonte: ${TABNET}/deftohtm.exe?${DEF_NASC} e ?${DEF_OBITO}`,
        `select public.importar_valores_fonte('datasus_vitais', ${textoSql(String(ano))},\n  ${textoSql(nomeFonte)},\n` +
        `  ${textoSql('http://tabnet.datasus.gov.br/cgi/deftohtm.exe?sim/cnv/obt10br.def')},\n  ${jsonSql(linhas)}, 'periodo');`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
