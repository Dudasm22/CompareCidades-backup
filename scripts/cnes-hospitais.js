#!/usr/bin/env node
// DATASUS — CNES (Cadastro Nacional de Estabelecimentos de Saúde): hospitais por município.
// Arquivo: https://s3.sa-east-1.amazonaws.com/ckan.saude.gov.br/CNES/cnes_estabelecimentos_csv.zip
// (retrato atual do cadastro; ';' latin1; CO_IBGE com 6 dígitos).
// CRITÉRIO:
//   hospital = TP_UNIDADE 05 (Hospital Geral), 07 (Hospital Especializado) ou 15 (Unidade Mista),
//              ativo (CO_MOTIVO_DESAB vazio). Hospital/Dia (62) fica de fora (sem internação 24 h).
//   hospPub  = natureza jurídica do grupo 1 (administração pública, inclui consórcios públicos)
//   hospPriv = grupos 2 (empresas) e 3 (sem fins lucrativos — inclui Santas Casas e filantrópicos)
//   Obs.: um mesmo hospital pode ter mais de um CNES (CNPJs diferentes).
// O período é a data do arquivo (Last-Modified). Gera supabase/cargas/cnes_hospitais.sql.
//
// Uso: node scripts/cnes-hospitais.js
'use strict';
const { argArquivo, baixarOk, dataDoCabecalho, lerZip, linhaCsv, municipiosIbge, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const URL = 'https://s3.sa-east-1.amazonaws.com/ckan.saude.gov.br/CNES/cnes_estabelecimentos_csv.zip';
const TIPOS_HOSPITAL = new Set(['05', '07', '15', '5', '7']);

(async () => {
    const local = argArquivo();
    const r = local ? { corpo: require('fs').readFileSync(local), headers: {} } : await baixarOk(URL);
    const data = dataDoCabecalho(r.headers) || new Date().toISOString().slice(0, 10);
    const zip = lerZip(r.corpo);
    const nome = [...zip.keys()].find(n => /\.csv$/i.test(n));
    if (!nome) throw new Error('CSV não encontrado no zip');

    let cab = null, c = {};
    const cont = new Map();   // código 6 dígitos → { pub, priv, filan }
    await zip.get(nome).linhas(l => {
        if (!l.trim()) return;
        const v = linhaCsv(l, ';');
        if (!cab) {
            cab = v.map(x => x.trim().replace(/^﻿/, '').toUpperCase());
            for (const k of ['CO_IBGE', 'TP_UNIDADE', 'CO_NATUREZA_JUR', 'CO_MOTIVO_DESAB']) {
                c[k] = cab.indexOf(k);
                if (c[k] < 0) throw new Error('coluna não encontrada: ' + k);
            }
            return;
        }
        if (!TIPOS_HOSPITAL.has(String(v[c.TP_UNIDADE]).trim()) || String(v[c.CO_MOTIVO_DESAB] || '').trim() !== '') return;
        const m = Number(String(v[c.CO_IBGE]).trim().slice(0, 6));
        if (!m) return;
        const nat = String(v[c.CO_NATUREZA_JUR]).trim();
        const x = cont.get(m) || { pub: 0, priv: 0, filan: 0 };
        if (nat.startsWith('1')) x.pub++; else { x.priv++; if (nat.startsWith('3')) x.filan++; }
        cont.set(m, x);
    }, 'latin1');
    console.log('Municípios com hospital ativo:', cont.size);
    if (cont.size < 2500) throw new Error('poucos municípios — o formato do arquivo pode ter mudado');

    const { lista } = await municipiosIbge();
    const linhas = [];
    for (const m of lista) {
        const x = cont.get(Math.floor(m.id / 10)) || { pub: 0, priv: 0, filan: 0 };
        linhas.push({ m: m.id, c: 'hospPub', n: x.pub, e: String(x.pub), r: data });
        linhas.push({ m: m.id, c: 'hospPriv', n: x.priv,
                      e: x.filan ? `${x.priv} (${x.filan} filantrópico${x.filan > 1 ? 's' : ''})` : String(x.priv), r: data });
    }

    const dataBR = data.split('-').reverse().join('/');
    const nomeFonte = `DATASUS — CNES, cadastro de ${dataBR}: hospitais ativos (geral, especializado e unidade mista); ` +
                      `público = administração pública; particular = empresas e entidades sem fins lucrativos/filantrópicas`;
    const destino = gravarSql('cnes_hospitais.sql',
        `${nomeFonte}.\nFonte: ${URL}`,
        `select public.importar_valores_fonte('cnes_hospitais', ${textoSql('cadastro de ' + dataBR)},\n  ${textoSql(nomeFonte)},\n` +
        `  ${textoSql('https://cnes.datasus.gov.br')},\n  ${jsonSql(linhas)}, 'conteudo');`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
