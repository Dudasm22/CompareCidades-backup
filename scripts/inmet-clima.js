#!/usr/bin/env node
// INMET — Normais Climatológicas do Brasil 1991–2020: temperatura mínima e máxima mensais por estação.
//   https://portal.inmet.gov.br/normais  (Normal-Climatologica-TMIN.xlsx, -TMAX.xlsx, -ESTAÇÕES.xlsx)
// Só entram estações com os 12 meses de mínima E máxima e com coordenadas.
// O banco (public.importar_normais_clima) liga cada município à estação mais próxima (linha reta,
// coordenadas das sedes do IBGE) e calcula as estações do ano (hemisfério sul):
//   verão = dez/jan/fev, outono = mar/abr/mai, inverno = jun/jul/ago, primavera = set/out/nov
//   (média das mínimas e das máximas dos 3 meses, arredondada).
// Gera supabase/cargas/inmet_clima.sql.
//
// Uso: node scripts/inmet-clima.js
'use strict';
const { baixarOk, dataDoCabecalho, lerXlsx, nomeProprio, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const BASE = 'https://portal.inmet.gov.br/uploads/normais/';
const ARQ = { tmin: 'Normal-Climatologica-TMIN.xlsx', tmax: 'Normal-Climatologica-TMAX.xlsx', est: 'Normal-Climatologica-ESTA%C3%87%C3%95ES.xlsx' };

const num = v => { const s = String(v ?? '').trim().replace(',', '.'); return s === '' || s === '-' || !isFinite(Number(s)) ? null : Number(s); };

async function planilha(arq) {
    const r = await baixarOk(BASE + arq);
    return { linhas: Object.values(lerXlsx(r.corpo))[0], data: dataDoCabecalho(r.headers) };
}

// Linhas de dados de uma normal: código da estação → 12 valores
function mensais(linhas) {
    const iCab = linhas.findIndex(l => l && l.some(c => /^janeiro$/i.test(String(c).trim())));
    if (iCab < 0) throw new Error('cabeçalho com "Janeiro" não encontrado');
    const cab = linhas[iCab].map(c => String(c).trim());
    const cCod = cab.findIndex(c => /c[óo]digo/i.test(c)), cJan = cab.findIndex(c => /^janeiro$/i.test(c));
    const mapa = new Map();
    for (const l of linhas.slice(iCab + 1)) {
        const cod = String(l[cCod] ?? '').trim();
        if (!/^\d+$/.test(cod)) continue;
        mapa.set(cod, l.slice(cJan, cJan + 12).map(num));
    }
    return mapa;
}

(async () => {
    const [tmin, tmax, est] = await Promise.all([planilha(ARQ.tmin), planilha(ARQ.tmax), planilha(ARQ.est)]);
    const mn = mensais(tmin.linhas), mx = mensais(tmax.linhas);

    const iCab = est.linhas.findIndex(l => l && l.some(c => /latitude/i.test(String(c))));
    if (iCab < 0) throw new Error('cabeçalho da lista de estações não encontrado');
    const cab = est.linhas[iCab].map(c => String(c).trim());
    const col = re => cab.findIndex(c => re.test(c));
    const c = { cod: col(/c[óo]digo/i), nome: col(/^nome/i), uf: col(/^uf$/i), lat: col(/latitude/i), lon: col(/longitude/i), alt: col(/^a(l)?titude$/i) };   // a planilha escreve "Atitude"
    if (Object.values(c).some(i => i < 0)) throw new Error('colunas da lista de estações não reconhecidas: ' + cab.join(' | '));

    const estacoes = [];
    for (const l of est.linhas.slice(iCab + 1)) {
        const cod = String(l[c.cod] ?? '').trim();
        const a = mn.get(cod), b = mx.get(cod), lat = num(l[c.lat]), lon = num(l[c.lon]);
        if (!a || !b || lat == null || lon == null || a.some(v => v == null) || b.some(v => v == null)) continue;
        estacoes.push({ cod, nome: nomeProprio(String(l[c.nome]).trim()), uf: String(l[c.uf]).trim(), lat, lon, alt: num(l[c.alt]), tmin: a, tmax: b });
    }
    console.log('Estações com os 12 meses de mínima e máxima:', estacoes.length);
    if (estacoes.length < 80) throw new Error('poucas estações completas — o formato das planilhas pode ter mudado');

    const data = tmin.data || '2022-01-01';
    const destino = gravarSql('inmet_clima.sql',
        `INMET — Normais Climatológicas 1991–2020: ${estacoes.length} estações com temperatura mínima e máxima mensais.\nFonte: ${BASE}`,
        `select public.importar_normais_clima('Normais 1991–2020 (arquivo de ${data.split('-').reverse().join('/')})', ${textoSql(data)},\n` +
        `  ${textoSql('https://portal.inmet.gov.br/normais')},\n  ${jsonSql(estacoes)});`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
