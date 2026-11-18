#!/usr/bin/env node
// TSE — Prefeitos eleitos (eleição municipal mais recente + eleições suplementares).
// 1. Descobre o ano da eleição municipal mais recente com resultado
//    (consulta_cand_AAAA.zip no CDN do TSE, anos múltiplos de 4 a partir de 2024).
// 2. Lê os CSVs por UF (latin1, ';'), cargo 11 (Prefeito), situação "ELEITO".
//    Se o município teve eleição suplementar, vale a mais recente.
// 3. Converte o código do município do TSE para o do IBGE com a tabela oficial
//    do TSE (municipio_tse_ibge.zip).
// 4. Gera supabase/cargas/tse_prefeitos.sql, que chama public.importar_valores_fonte(...).
//
// Observação: o TSE informa quem foi ELEITO. Substituições depois da posse
// (vice que assumiu, cassação sem nova eleição) não aparecem.
//
// Uso: node scripts/tse-prefeitos.js            (descobre o ano)
//      node scripts/tse-prefeitos.js 2024       (força o ano)
'use strict';
const { baixar, baixarOk, lerZip, lerCsv, nomeProprio, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const CDN = 'https://cdn.tse.jus.br/estatistica/sead/odsele';
const URL_MAPA = `${CDN}/municipio_tse_ibge/municipio_tse_ibge.zip`;

function anosCandidatos() {
    const hoje = new Date().getFullYear();
    const anos = [];
    for (let a = hoje; a >= 2024; a--) if (a % 4 === 0) anos.push(a);
    return anos;
}
const paraIso = d => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d || ''); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };

(async () => {
    const hojeIso = new Date().toISOString().slice(0, 10);

    // 1. Tabela TSE → IBGE (oficial)
    const zMapa = lerZip((await baixarOk(URL_MAPA)).corpo);
    const csvMapa = [...zMapa.keys()].find(n => /\.csv$/i.test(n));
    const mapa = new Map();
    for (const x of lerCsv(zMapa.get(csvMapa)().toString('latin1'))) {
        if (x.CD_MUNICIPIO_TSE && /^\d{7}$/.test(x.CD_MUNICIPIO_IBGE)) mapa.set(String(Number(x.CD_MUNICIPIO_TSE)), Number(x.CD_MUNICIPIO_IBGE));
    }
    console.log('Municípios na tabela TSE→IBGE:', mapa.size);

    // 2. Ano da eleição
    const anos = process.argv[2] ? [Number(process.argv[2])] : anosCandidatos();
    let eleitos = null, ano = null, urlCand = null;
    for (const a of anos) {
        const url = `${CDN}/consulta_cand/consulta_cand_${a}.zip`;
        const cab = await baixar(url, { metodo: 'HEAD' });
        if (cab.status !== 200) { console.log(`Ano ${a}: arquivo não publicado (HTTP ${cab.status})`); continue; }
        console.log(`Ano ${a}: baixando ${url}`);
        const zip = lerZip((await baixarOk(url)).corpo);
        const porUe = new Map();
        const csvs = [...zip.keys()].filter(n => /consulta_cand_\d{4}_[A-Z]{2}\.csv$/i.test(n) && !/BRASIL/i.test(n));
        for (const nome of csvs) {
            for (const x of lerCsv(zip.get(nome)().toString('latin1'))) {
                if (x.CD_CARGO !== '11' || x.DS_SIT_TOT_TURNO !== 'ELEITO') continue;
                const data = paraIso(x.DT_ELEICAO);
                if (!data || data > hojeIso) continue;
                const ue = String(Number(x.SG_UE));
                const atual = porUe.get(ue);
                if (!atual || data > atual.data) porUe.set(ue, {
                    data, nome: x.NM_URNA_CANDIDATO, partido: x.SG_PARTIDO,
                    suplementar: /SUPLEMENTAR/i.test(x.NM_TIPO_ELEICAO), eleicao: x.DS_ELEICAO
                });
            }
        }
        console.log(`Ano ${a}: ${porUe.size} municípios com prefeito eleito`);
        if (porUe.size >= 1000) { eleitos = porUe; ano = a; urlCand = url; break; }
    }
    if (!eleitos) throw new Error('nenhuma eleição municipal com resultado encontrada');

    // 3. Linhas para o banco
    const linhas = [];
    const semMapa = [];
    let maisRecente = '';
    for (const [ue, e] of eleitos) {
        const m = mapa.get(ue);
        if (!m) { semMapa.push(ue); continue; }
        const texto = `${nomeProprio(e.nome)} (${e.partido})`;
        const dataBR = e.data.split('-').reverse().join('/');
        linhas.push({
            m, c: 'prefeito', t: texto, e: texto, r: e.data,
            fn: e.suplementar
                ? `TSE — eleito em eleição suplementar de ${dataBR} (${e.eleicao})`
                : `TSE — eleito nas Eleições Municipais ${ano} (${dataBR})`
        });
        if (e.data > maisRecente) maisRecente = e.data;
    }
    if (semMapa.length) console.warn('Sem correspondência TSE→IBGE:', semMapa.join(', '));
    console.log('Linhas geradas:', linhas.length, '| eleição mais recente:', maisRecente);

    const periodo = `${ano} (última eleição em ${maisRecente.split('-').reverse().join('/')})`;
    const destino = gravarSql('tse_prefeitos.sql',
        `TSE — prefeitos eleitos: ${linhas.length} municípios, eleição ${ano} e suplementares até ${maisRecente}.\nFontes: ${urlCand} e ${URL_MAPA}`,
        `select public.importar_valores_fonte('tse_prefeitos', ${textoSql(periodo)},\n` +
        `  ${textoSql('TSE — candidatos eleitos a prefeito')},\n` +
        `  ${textoSql(`https://dadosabertos.tse.jus.br/dataset/candidatos-${ano}`)},\n  ${jsonSql(linhas)}, 'periodo');`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
