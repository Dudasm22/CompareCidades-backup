#!/usr/bin/env node
// Anatel — Plano Geral de Códigos Nacionais (PGCN): DDD de cada município.
// Baixa https://www.anatel.gov.br/dadosabertos/PDA/Codigo_Nacional/PGCN.csv
// (latin1, separador ';': Código IBGE;UF;MUNICÍPIO;CÓDIGO_NACIONAL)
// e gera supabase/cargas/anatel_ddd.sql, que chama public.importar_valores_fonte(...).
// O período é a data de publicação do arquivo (cabeçalho Last-Modified).
//
// Uso: node scripts/anatel-ddd.js
'use strict';
const { baixarOk, dataDoCabecalho, lerCsv, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const URL_PGCN = 'https://www.anatel.gov.br/dadosabertos/PDA/Codigo_Nacional/PGCN.csv';

(async () => {
    const r = await baixarOk(URL_PGCN);
    const data = dataDoCabecalho(r.headers);
    const linhasCsv = lerCsv(r.corpo.toString('latin1'));
    if (!linhasCsv.length) throw new Error('arquivo vazio');
    const cab = Object.keys(linhasCsv[0]);
    const colIbge = cab.find(c => /ibge/i.test(c));
    const colDdd  = cab.find(c => /nacional/i.test(c));
    if (!colIbge || !colDdd) throw new Error('colunas não reconhecidas: ' + cab.join(', '));

    const dataBR = data ? data.split('-').reverse().join('/') : '?';
    const linhas = [];
    for (const x of linhasCsv) {
        const m = x[colIbge], ddd = x[colDdd];
        if (!/^\d{7}$/.test(m) || !/^\d{2}$/.test(ddd)) continue;
        linhas.push({ m: Number(m), c: 'ddd', n: Number(ddd), e: ddd, r: data });
    }
    console.log('Municípios com DDD:', linhas.length, '| arquivo de', dataBR);
    if (linhas.length < 5000) throw new Error('poucas linhas válidas — o formato do arquivo pode ter mudado');

    const destino = gravarSql('anatel_ddd.sql',
        `Anatel — PGCN: DDD de ${linhas.length} municípios (arquivo de ${dataBR}).\nFonte: ${URL_PGCN}`,
        `select public.importar_valores_fonte('anatel_ddd', ${textoSql('arquivo de ' + dataBR)},\n` +
        `  ${textoSql('Anatel — Plano Geral de Códigos Nacionais (PGCN), arquivo de ' + dataBR)},\n` +
        `  ${textoSql(URL_PGCN)},\n  ${jsonSql(linhas)}, 'periodo');`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
