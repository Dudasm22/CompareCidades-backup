#!/usr/bin/env node
// IBGE — Localidades do Brasil: coordenadas das sedes municipais e das capitais.
// Descobre a edição mais recente em
//   https://geoftp.ibge.gov.br/organizacao_do_territorio/estrutura_territorial/localidades/Localidades_do_Brasil/
// baixa o shapefile (zip ~5 MB), lê o .dbf (já traz LAT/LONG) e gera
// supabase/cargas/ibge_sedes.sql, que chama public.importar_sedes(...).
// Ao importar, o banco recalcula as distâncias (capital mais próxima, km e
// 3 cidades mais próximas, em linha reta).
//
// Uso: node scripts/ibge-sedes.js
'use strict';
const { baixarOk, dataDoCabecalho, lerZip, lerDbf, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const BASE = 'https://geoftp.ibge.gov.br/organizacao_do_territorio/estrutura_territorial/localidades/Localidades_do_Brasil/';

(async () => {
    // 1. Edição mais recente (pastas com o ano)
    const indice = (await baixarOk(BASE)).corpo.toString('utf8');
    const anos = [...indice.matchAll(/href="(\d{4})\/"/g)].map(m => Number(m[1])).sort((a, b) => b - a);
    if (!anos.length) throw new Error('nenhuma edição encontrada em ' + BASE);
    const ano = anos[0];
    const pasta = `${BASE}${ano}/`;
    const lista = (await baixarOk(pasta)).corpo.toString('utf8');
    const zipNome = [...lista.matchAll(/href="([^"]*Brasil[^"]*shp[^"]*\.zip)"/gi)].map(m => m[1])[0];
    if (!zipNome) throw new Error('shapefile do Brasil não encontrado em ' + pasta);
    const url = pasta + zipNome;
    console.log('Edição', ano, '→', url);

    // 2. Baixa e lê o .dbf
    const r = await baixarOk(url);
    const dataArquivo = dataDoCabecalho(r.headers);
    const zip = lerZip(r.corpo);
    const nomeDbf = [...zip.keys()].find(n => /\.dbf$/i.test(n));
    const nomeCpg = [...zip.keys()].find(n => /\.cpg$/i.test(n));
    const cod = nomeCpg && /utf-?8/i.test(zip.get(nomeCpg)().toString()) ? 'utf8' : 'latin1';
    const regs = lerDbf(zip.get(nomeDbf)(), cod);
    console.log('Localidades no arquivo:', regs.length);

    // 3. Sedes: subcategoria "Sede Municipal", "Capital Estadual" ou "Capital Federal" (Brasília),
    //    e o Distrito Estadual de Fernando de Noronha (categoria própria).
    //    Capitais: subcategoria "Capital Estadual" ou "Capital Federal".
    const sedes = new Map();
    const capitais = new Set();
    for (const x of regs) {
        const mun = x.CD_MUN, lat = Number(x.LAT_LOCALI), lon = Number(x.LONG_LOCAL);
        if (!/^\d{7}$/.test(mun) || !isFinite(lat) || !isFinite(lon) || (lat === 0 && lon === 0)) continue;
        const ct = x.CT_LOCALID || '', sct = x.SCT_LOCALI || '';
        const ehCapital = /^Capital (Estadual|Federal)$/i.test(sct);
        if (ehCapital) capitais.add(mun);
        // prioridade: Sede Municipal > Capital > Distrito de Fernando de Noronha
        const prio = /^Sede Municipal$/i.test(sct) ? 3 : ehCapital ? 2 : /Fernando de Noronha/i.test(ct) ? 1 : 0;
        if (!prio) continue;
        const atual = sedes.get(mun);
        if (!atual || prio > atual.prio) sedes.set(mun, { prio, lat, lon });
    }
    const linhas = [...sedes.entries()].map(([m, s]) => ({ m: Number(m), lat: s.lat, lon: s.lon, cap: capitais.has(m) }));
    console.log('Municípios com coordenada da sede:', linhas.length, '| capitais:', capitais.size);
    if (linhas.length < 5000) throw new Error('poucas sedes encontradas — o formato do arquivo pode ter mudado');
    if (capitais.size !== 27) console.warn('ATENÇÃO: esperadas 27 capitais, encontradas', capitais.size);

    const periodo = `${ano} (arquivo de ${dataArquivo ? dataArquivo.split('-').reverse().join('/') : '?'})`;
    const destino = gravarSql('ibge_sedes.sql',
        `IBGE — Localidades do Brasil ${ano}: coordenadas de ${linhas.length} sedes municipais (${capitais.size} capitais).\nFonte: ${url}`,
        `select public.importar_sedes(${textoSql(periodo)}, ${textoSql(dataArquivo)}, ${textoSql(pasta)},\n  ${jsonSql(linhas)});`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
