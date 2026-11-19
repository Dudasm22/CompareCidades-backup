#!/usr/bin/env node
// ANCINE — Salas de exibição e complexos (dados abertos): cinemas por município.
// Arquivo: https://dados.ancine.gov.br/dados-abertos/salas-de-exibicao-e-complexos.csv
// (uma linha por sala; ';'; sem código IBGE → casa município por nome + UF).
// cine = complexos (cinemas) distintos com complexo E sala "EM FUNCIONAMENTO", sem itinerantes;
//        a exibição traz também o número de salas.
// Todo município da lista do IBGE recebe valor (0 = sem cinema registrado).
// O período é a data do arquivo (Last-Modified). Gera supabase/cargas/ancine_cinemas.sql.
//
// Uso: node scripts/ancine-cinemas.js
'use strict';
const { argArquivo, baixarOk, dataDoCabecalho, lerCsv, municipiosIbge, normalizarNome, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const URL = 'https://dados.ancine.gov.br/dados-abertos/salas-de-exibicao-e-complexos.csv';
// grafias da ANCINE que diferem do IBGE (nome normalizado|UF → nome IBGE normalizado)
const APELIDOS = { 'sao luis do maranhao|MA': 'sao luis', 'embu|SP': 'embu das artes', 'campos dos goitacazes|RJ': 'campos dos goytacazes' };

(async () => {
    const local = argArquivo();
    const r = local ? { corpo: require('fs').readFileSync(local), headers: {} } : await baixarOk(URL);
    const data = dataDoCabecalho(r.headers) || new Date().toISOString().slice(0, 10);
    let texto = r.corpo.toString('utf8');
    if (texto.includes('�')) texto = r.corpo.toString('latin1');
    const salas = lerCsv(texto, ';');
    if (!salas.length || !('REGISTRO_COMPLEXO' in salas[0])) throw new Error('colunas não reconhecidas no CSV da ANCINE');

    const { lista, indice } = await municipiosIbge();
    const porMun = new Map();   // id → { complexos: Set, salas }
    const semMatch = new Set();
    for (const s of salas) {
        if (s.SITUACAO_SALA !== 'EM FUNCIONAMENTO' || s.SITUACAO_COMPLEXO !== 'EM FUNCIONAMENTO') continue;
        if (/^SIM$/i.test(s.COMPLEXO_ITINERANTE)) continue;
        const uf = (s.UF_COMPLEXO || '').trim().toUpperCase();
        let nome = normalizarNome(s.MUNICIPIO_COMPLEXO);
        nome = APELIDOS[nome + '|' + uf] || nome;
        const id = indice.get(uf + '|' + nome);
        if (!id) { semMatch.add(`${s.MUNICIPIO_COMPLEXO}/${uf}`); continue; }
        const x = porMun.get(id) || { complexos: new Set(), salas: 0 };
        x.complexos.add(s.REGISTRO_COMPLEXO); x.salas++;
        porMun.set(id, x);
    }
    if (semMatch.size) console.warn('ATENÇÃO: municípios da ANCINE sem correspondência no IBGE:', [...semMatch].join(', '));
    console.log('Municípios com cinema em funcionamento:', porMun.size);
    if (porMun.size < 300) throw new Error('poucos municípios — o formato do arquivo pode ter mudado');

    const linhas = lista.map(m => {
        const x = porMun.get(m.id);
        const n = x ? x.complexos.size : 0;
        return { m: m.id, c: 'cine', n, e: x ? `${n} (${x.salas} sala${x.salas > 1 ? 's' : ''})` : '0', r: data };
    });

    const dataBR = data.split('-').reverse().join('/');
    const nomeFonte = `ANCINE — Salas de exibição e complexos, arquivo de ${dataBR}: cinemas (complexos) em funcionamento, sem itinerantes`;
    const destino = gravarSql('ancine_cinemas.sql', `${nomeFonte}.\nFonte: ${URL}`,
        `select public.importar_valores_fonte('ancine_cinemas', ${textoSql('arquivo de ' + dataBR)},\n  ${textoSql(nomeFonte)},\n` +
        `  ${textoSql(URL)},\n  ${jsonSql(linhas)}, 'conteudo');`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
