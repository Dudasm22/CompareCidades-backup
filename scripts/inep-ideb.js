#!/usr/bin/env node
// INEP — IDEB por município: anos iniciais do ensino fundamental, rede PÚBLICA
// (linha REDE = "Pública", que o INEP calcula juntando federal + estadual + municipal).
// Descobre a edição mais recente (anos ímpares) em
//   https://download.inep.gov.br/ideb/resultados/divulgacao_anos_iniciais_municipios_AAAA.zip
// (zip com .xlsx; cabeçalho técnico na linha com CO_MUNICIPIO; valores VL_OBSERVADO_AAAA).
// Gera supabase/cargas/inep_ideb.sql (indicador ideb).
//
// Uso: node scripts/inep-ideb.js
'use strict';
const { argArquivo, existe, baixarOk, dataDoCabecalho, lerZip, lerXlsx, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const url = ano => `https://download.inep.gov.br/ideb/resultados/divulgacao_anos_iniciais_municipios_${ano}.zip`;

(async () => {
    let ano = null, r;
    const local = argArquivo();
    if (local) {
        ano = Number((local.match(/(20\d\d)/) || [])[1]);
        r = { corpo: require('fs').readFileSync(local), headers: {} };
    } else {
        const atual = new Date().getFullYear();
        for (let a = atual - (atual % 2 === 0 ? 1 : 0); a >= atual - 7; a -= 2) {
            if (await existe(url(a))) { ano = a; break; }
        }
        if (!ano) throw new Error('nenhuma edição do IDEB encontrada nos últimos anos');
        r = await baixarOk(url(ano));
    }
    console.log('IDEB: edição', ano);
    const zip = lerZip(r.corpo);
    const nomeXlsx = [...zip.keys()].find(n => /\.xlsx$/i.test(n));
    if (!nomeXlsx) throw new Error('xlsx não encontrado no zip: ' + [...zip.keys()].join(', '));
    const abas = lerXlsx(zip.get(nomeXlsx)());
    const linhasPlan = Object.values(abas)[0];

    const iCab = linhasPlan.findIndex(l => l.includes('CO_MUNICIPIO'));
    if (iCab < 0) throw new Error('cabeçalho CO_MUNICIPIO não encontrado');
    const cab = linhasPlan[iCab];
    const col = n => cab.indexOf(n);
    const cMun = col('CO_MUNICIPIO'), cRede = col('REDE'), cVal = col('VL_OBSERVADO_' + ano);
    if (cMun < 0 || cRede < 0 || cVal < 0) throw new Error('colunas não reconhecidas (CO_MUNICIPIO/REDE/VL_OBSERVADO_' + ano + ')');

    const data = `${ano}-12-31`;
    const linhas = [];
    for (const l of linhasPlan.slice(iCab + 1)) {
        if (!l || !/^\d{7}$/.test(String(l[cMun]).trim()) || String(l[cRede]).trim() !== 'Pública') continue;
        const v = Number(String(l[cVal]).replace(',', '.'));
        if (!isFinite(v) || String(l[cVal]).trim() === '' || String(l[cVal]).trim() === '-') continue;
        const n = Math.round(v * 10) / 10;
        linhas.push({ m: Number(l[cMun]), c: 'ideb', n, e: n.toFixed(1).replace('.', ','), r: data });
    }
    console.log('Municípios com IDEB (anos iniciais, rede pública):', linhas.length);
    if (linhas.length < 4000) throw new Error('poucas linhas válidas — o formato do arquivo pode ter mudado');

    const nome = `INEP — IDEB ${ano}, anos iniciais do ensino fundamental, rede pública (federal + estadual + municipal)`;
    const destino = gravarSql('inep_ideb.sql',
        `${nome}: ${linhas.length} municípios.\nFonte: ${url(ano)} (arquivo de ${dataDoCabecalho(r.headers) || '?'})`,
        `select public.importar_valores_fonte('inep_ideb', ${textoSql(String(ano))},\n  ${textoSql(nome)},\n` +
        `  ${textoSql('https://www.gov.br/inep/pt-br/areas-de-atuacao/pesquisas-estatisticas-e-indicadores/ideb/resultados')},\n` +
        `  ${jsonSql(linhas)}, 'periodo');`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
