#!/usr/bin/env node
// ANAC — aeroportos com VOO REGULAR por município.
//   1. Lista de aeródromos públicos (código OACI, município, UF, coordenadas):
//      https://sistemas.anac.gov.br/dadosabertos/Aerodromos/Aeródromos Públicos/Lista de aeródromos públicos/AerodromosPublicos.csv
//   2. VRA — Voo Regular Ativo, um CSV por mês; usa os 12 meses mais recentes publicados.
//      Voo regular = "Código Autorização (DI)" = 0 e "Situação Voo" = REALIZADO.
//   Aeroporto com voo regular = aparece como origem ou destino de algum voo regular no período.
// O banco (public.importar_aeroportos) conta os aeroportos de cada município e, para quem não tem,
// calcula o aeroporto com voo regular mais próximo (linha reta, coordenadas das sedes do IBGE).
// Gera supabase/cargas/anac_aeroportos.sql.
//
// Uso: node scripts/anac-aeroportos.js
'use strict';
const { baixarOk, lerCsv, linhasDoBuffer, linhaCsv, municipiosIbge, normalizarNome, siglaUf, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const BASE = 'https://sistemas.anac.gov.br/dadosabertos/';
const URL_AERO = BASE + 'Aerodromos/Aer%C3%B3dromos%20P%C3%BAblicos/Lista%20de%20aer%C3%B3dromos%20p%C3%BAblicos/AerodromosPublicos.csv';
const URL_VRA = BASE + 'Voos%20e%20opera%C3%A7%C3%B5es%20a%C3%A9reas/Voo%20Regular%20Ativo%20%28VRA%29/';

const links = async url => [...(await baixarOk(url)).corpo.toString('utf8').matchAll(/href="([^"?/][^"]*)"/g)].map(m => m[1]);

(async () => {
    // 12 arquivos mensais mais recentes do VRA
    const anos = (await links(URL_VRA)).filter(h => /^\d{4}\/$/.test(h)).sort().reverse().slice(0, 2);
    const meses = [];
    for (const a of anos) {
        for (const pm of (await links(URL_VRA + a)).filter(h => /^\d{2}%20-/.test(h)).sort().reverse()) {
            const arq = (await links(URL_VRA + a + pm)).find(h => /^VRA_\d+\.csv$/i.test(h));
            if (arq) meses.push({ rotulo: `${a.slice(0, 4)}-${pm.slice(0, 2)}`, url: URL_VRA + a + pm + arq });
            if (meses.length >= 12) break;
        }
        if (meses.length >= 12) break;
    }
    if (meses.length < 6) throw new Error('poucos meses do VRA encontrados: ' + meses.length);
    const ultimo = meses[0].rotulo, primeiro = meses[meses.length - 1].rotulo;
    console.log('VRA:', meses.length, 'meses,', primeiro, 'a', ultimo);

    const regulares = new Map();   // OACI → voos regulares realizados
    for (const mes of meses) {
        const buf = (await baixarOk(mes.url)).corpo;
        let cab = null, c = {};
        linhasDoBuffer(buf, l => {
            if (!l.trim() || /^﻿?Atualizado/i.test(l)) return;
            const v = linhaCsv(l, ';');
            if (!cab) {
                cab = v.map(x => x.trim());
                c.di = cab.findIndex(x => /autoriza/i.test(x)); c.ori = cab.findIndex(x => /origem/i.test(x));
                c.des = cab.findIndex(x => /destino/i.test(x)); c.sit = cab.findIndex(x => /situa/i.test(x));
                if (Object.values(c).some(i => i < 0)) throw new Error('colunas do VRA não reconhecidas: ' + cab.join(' | '));
                return;
            }
            if (String(v[c.di]).trim() !== '0' || !/REALIZADO/i.test(v[c.sit])) return;
            for (const a of [v[c.ori], v[c.des]]) regulares.set(a, (regulares.get(a) || 0) + 1);
        });
        console.log('  ', mes.rotulo, '— aeroportos com voo regular até agora:', regulares.size);
    }

    // aeródromos públicos → município IBGE (nome + UF)
    const rA = await baixarOk(URL_AERO);
    let txt = rA.corpo.toString('latin1');
    if (/Ã©|Ã£|Ã§/.test(txt)) txt = rA.corpo.toString('utf8');
    txt = txt.split(/\r?\n/).filter(l => !/^﻿?Atualizado/i.test(l)).join('\n');
    const aerodromos = lerCsv(txt, ';');
    const { indice } = await municipiosIbge();
    const saida = [], semMatch = [];
    for (const a of aerodromos) {
        const icao = (a['Código OACI'] || '').trim();
        if (!regulares.has(icao)) continue;
        const uf = siglaUf(a['UF']);
        const id = indice.get(uf + '|' + normalizarNome(a['Município']));
        const lat = Number(String(a['LATGEOPOINT']).replace(',', '.')), lon = Number(String(a['LONGEOPOINT']).replace(',', '.'));
        if (!id || !isFinite(lat) || !isFinite(lon)) { semMatch.push(`${icao} ${a['Município']}/${a['UF']}`); continue; }
        saida.push({ icao, nome: (a['Nome'] || icao).trim(), m: id, lat, lon, voos: regulares.get(icao) });
    }
    if (semMatch.length) console.warn('ATENÇÃO: aeroportos sem município correspondente:', semMatch.join(', '));
    console.log('Aeroportos públicos com voo regular:', saida.length);
    if (saida.length < 60) throw new Error('poucos aeroportos com voo regular — verifique os arquivos da ANAC');

    const periodo = `voos regulares ${primeiro} a ${ultimo}`;
    const destino = gravarSql('anac_aeroportos.sql',
        `ANAC — ${saida.length} aeroportos públicos com voo regular (VRA ${primeiro} a ${ultimo}).\nFontes: ${URL_AERO} e ${URL_VRA}`,
        `select public.importar_aeroportos(${textoSql(periodo)}, ${textoSql(ultimo + '-01')},\n` +
        `  ${textoSql('https://www.gov.br/anac/pt-br/acesso-a-informacao/dados-abertos')},\n  ${jsonSql(saida)});`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
