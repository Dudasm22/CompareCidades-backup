#!/usr/bin/env node
// INEP — Censo da Educação Superior: faculdades (instituições) com curso de GRADUAÇÃO
// PRESENCIAL em funcionamento no município.
//   facPub  = categoria administrativa pública (TP_CATEGORIA_ADMINISTRATIVA 1, 2, 3)
//   facPriv = demais (privada com/sem fins lucrativos, comunitária, confessional, especial…)
//   critério: instituições distintas (CO_IES) com ao menos um curso com
//   TP_NIVEL_ACADEMICO = 1 (graduação), TP_MODALIDADE_ENSINO = 1 (presencial) e QT_MAT > 0
//   no município (CO_MUNICIPIO do local de oferta). Polos de EaD ficam de fora.
// O zip tem ~450 MB: baixa só o cadastro de cursos, por HTTP Range.
// Descobre o ano mais recente. Gera supabase/cargas/inep_superior.sql.
//
// Uso: node scripts/inep-superior.js
'use strict';
const { argArquivo, existe, zipRemoto, linhasDoBuffer, linhaCsv, municipiosIbge, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const urlAno = ano => `https://download.inep.gov.br/microdados/microdados_censo_da_educacao_superior_${ano}.zip`;

(async () => {
    let ano = null, url, nome, buf;
    const local = argArquivo();
    if (local) {
        ano = Number((local.match(/(20\d\d)/) || [])[1]); url = local; nome = require('path').basename(local);
        buf = require('fs').readFileSync(local);
    } else {
        const atual = new Date().getFullYear();
        for (let a = atual; a >= atual - 4; a--) {
            if (await existe(urlAno(a))) { ano = a; break; }
        }
        if (!ano) throw new Error('microdados do Censo da Educação Superior não encontrados');
        url = urlAno(ano);
        console.log('Censo da Educação Superior', ano, '→', url);
        const itens = await zipRemoto(url);
        nome = [...itens.keys()].find(n => /cadastro_cursos.*\.csv$/i.test(n));
        if (!nome) throw new Error('cadastro de cursos não encontrado no zip');
        console.log('Baixando', nome, (itens.get(nome).tamanho / 1e6).toFixed(0), 'MB');
        buf = await itens.get(nome).baixar();
    }

    let cab = null, c = {};
    const ies = new Map();   // município → { pub: Set, priv: Set }
    linhasDoBuffer(buf, l => {
        if (!l.trim()) return;
        const v = linhaCsv(l, ';');
        if (!cab) {
            cab = v.map(x => x.trim().replace(/^﻿/, ''));
            for (const k of ['CO_MUNICIPIO', 'CO_IES', 'TP_CATEGORIA_ADMINISTRATIVA', 'TP_MODALIDADE_ENSINO', 'TP_NIVEL_ACADEMICO', 'QT_MAT']) {
                c[k] = cab.indexOf(k);
                if (c[k] < 0) throw new Error('coluna não encontrada: ' + k);
            }
            return;
        }
        if (v[c.TP_NIVEL_ACADEMICO] !== '1' || v[c.TP_MODALIDADE_ENSINO] !== '1' || !(Number(v[c.QT_MAT]) > 0)) return;
        const m = Number(v[c.CO_MUNICIPIO]);
        if (!m) return;
        const g = ies.get(m) || { pub: new Set(), priv: new Set() };
        (['1', '2', '3'].includes(v[c.TP_CATEGORIA_ADMINISTRATIVA]) ? g.pub : g.priv).add(v[c.CO_IES]);
        ies.set(m, g);
    }, 'latin1');
    console.log('Municípios com graduação presencial:', ies.size);
    if (ies.size < 800) throw new Error('poucos municípios — o formato do arquivo pode ter mudado');

    const { lista } = await municipiosIbge();
    const data = `${ano}-12-31`;
    const linhas = [];
    for (const m of lista) {
        const g = ies.get(m.id);
        const pub = g ? g.pub.size : 0, priv = g ? g.priv.size : 0;
        linhas.push({ m: m.id, c: 'facPub', n: pub, e: String(pub), r: data });
        linhas.push({ m: m.id, c: 'facPriv', n: priv, e: String(priv), r: data });
    }

    const nomeFonte = `INEP — Censo da Educação Superior ${ano}: instituições com graduação presencial com alunos no município (sem polos EaD)`;
    const destino = gravarSql('inep_superior.sql',
        `${nomeFonte}: ${lista.length} municípios.\nFonte: ${url} (${nome})`,
        `select public.importar_valores_fonte('inep_superior', ${textoSql(String(ano))},\n  ${textoSql(nomeFonte)},\n` +
        `  ${textoSql('https://www.gov.br/inep/pt-br/acesso-a-informacao/dados-abertos/microdados/censo-da-educacao-superior')},\n` +
        `  ${jsonSql(linhas)}, 'periodo');`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
