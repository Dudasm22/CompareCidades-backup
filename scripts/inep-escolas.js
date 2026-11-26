#!/usr/bin/env node
// INEP — Censo Escolar: escolas de educação básica REGULAR em atividade por município.
//   escPub  = dependência federal, estadual ou municipal (TP_DEPENDENCIA 1, 2, 3)
//   escPriv = dependência privada (TP_DEPENDENCIA 4)
//   critério: TP_SITUACAO_FUNCIONAMENTO = 1 (em atividade) e IN_REGULAR = 1
//   (fica de fora escola que só oferece EJA, educação profissional ou especial).
// O zip de microdados tem ~540 MB: baixa só a tabela de escolas, por HTTP Range.
// Descobre o ano mais recente. Gera supabase/cargas/inep_escolas.sql.
//
// Uso: node scripts/inep-escolas.js
'use strict';
const { argArquivo, existe, zipRemoto, linhasDoBuffer, linhaCsv, municipiosIbge, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const candidatos = ano => [
    `https://download.inep.gov.br/dados_abertos/microdados_censo_escolar_${ano}_.zip`,
    `https://download.inep.gov.br/dados_abertos/microdados_censo_escolar_${ano}.zip`
];

(async () => {
    let url = null, ano = null, nome, buf;
    const local = argArquivo();
    if (local) {
        ano = Number((local.match(/(20\d\d)/) || [])[1]); url = local; nome = require('path').basename(local);
        buf = require('fs').readFileSync(local);
    } else {
        const atual = new Date().getFullYear();
        procura: for (let a = atual; a >= atual - 3; a--) {
            for (const u of candidatos(a)) {
                if (await existe(u)) { url = u; ano = a; break procura; }
            }
        }
        if (!url) throw new Error('microdados do Censo Escolar não encontrados');
        console.log('Censo Escolar', ano, '→', url);
        const itens = await zipRemoto(url);
        nome = [...itens.keys()].find(n => /tabela_escola.*\.csv$/i.test(n));
        if (!nome) throw new Error('tabela de escolas não encontrada no zip');
        console.log('Baixando', nome, (itens.get(nome).tamanho / 1e6).toFixed(0), 'MB');
        buf = await itens.get(nome).baixar();
    }

    let cab = null, cMun, cDep, cSit, cReg;
    const cont = new Map();   // município → { pub, priv }
    linhasDoBuffer(buf, l => {
        if (!l.trim()) return;
        const v = linhaCsv(l, ';');
        if (!cab) {
            cab = v.map(x => x.trim().replace(/^﻿/, ''));
            [cMun, cDep, cSit, cReg] = ['CO_MUNICIPIO', 'TP_DEPENDENCIA', 'TP_SITUACAO_FUNCIONAMENTO', 'IN_REGULAR'].map(c => cab.indexOf(c));
            if ([cMun, cDep, cSit, cReg].some(i => i < 0)) throw new Error('colunas não reconhecidas no CSV de escolas');
            return;
        }
        if (v[cSit] !== '1' || v[cReg] !== '1') return;
        const m = Number(v[cMun]);
        const c = cont.get(m) || { pub: 0, priv: 0 };
        if (['1', '2', '3'].includes(v[cDep])) c.pub++; else if (v[cDep] === '4') c.priv++;
        cont.set(m, c);
    }, 'latin1');
    console.log('Municípios com escola regular em atividade:', cont.size);
    if (cont.size < 5000) throw new Error('poucos municípios — o formato do arquivo pode ter mudado');

    // todo município da lista do IBGE recebe valor (0 = nenhuma escola daquela rede)
    const { lista } = await municipiosIbge();
    const data = `${ano}-12-31`;
    const linhas = [];
    for (const m of lista) {
        const c = cont.get(m.id) || { pub: 0, priv: 0 };
        linhas.push({ m: m.id, c: 'escPub', n: c.pub, e: String(c.pub), r: data });
        linhas.push({ m: m.id, c: 'escPriv', n: c.priv, e: String(c.priv), r: data });
    }

    const nomeFonte = `INEP — Censo Escolar ${ano}: escolas de educação básica regular em atividade (públicas = federal, estadual e municipal)`;
    const destino = gravarSql('inep_escolas.sql',
        `${nomeFonte}: ${lista.length} municípios.\nFonte: ${url} (${nome})`,
        `select public.importar_valores_fonte('inep_escolas', ${textoSql(String(ano))},\n  ${textoSql(nomeFonte)},\n` +
        `  ${textoSql('https://www.gov.br/inep/pt-br/acesso-a-informacao/dados-abertos/microdados/censo-escolar')},\n` +
        `  ${jsonSql(linhas)}, 'periodo');`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
