#!/usr/bin/env node
// Tesouro Nacional — CAPAG Municípios (Capacidade de Pagamento): endividamento.
// "Indicador 1" = Dívida Consolidada ÷ Receita Corrente Líquida (do RGF/SICONFI), com a
// nota oficial do Tesouro: A (< 60%), B (60% a < 150%), C (≥ 150%) — Portaria ME 1.583/2023.
// Usado no indicador divida_publica, no lugar de 5.570 consultas uma a uma ao SICONFI.
// Descobre a planilha mais recente no CKAN do Tesouro Transparente (dataset capag-municipios).
// Gera supabase/cargas/tesouro_capag.sql.
//
// Uso: node scripts/tesouro-capag.js
'use strict';
const { argArquivo, baixarOk, lerXlsx, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const CKAN = 'https://www.tesourotransparente.gov.br/ckan/api/3/action/package_show?id=capag-municipios';
const PAGINA = 'https://www.tesourotransparente.gov.br/ckan/dataset/capag-municipios';

(async () => {
    let url, rotulo, corpo;
    const local = argArquivo();
    if (local) {
        url = local; rotulo = require('path').basename(local); corpo = require('fs').readFileSync(local);
    } else {
        const pacote = JSON.parse((await baixarOk(CKAN)).corpo.toString('utf8')).result;
        // A mais recente é a de maior DATA DE POSIÇÃO no nome ("Capag Municípios 2026 - 01/09/2026").
        // Não dá para usar a data de criação: o Tesouro às vezes reenvia planilhas antigas.
        const posicao = r => {
            const m = String(r.name || '').match(/(\d{2})\/(\d{2})\/(\d{4})/) || String(r.url || '').match(/posicao-(\d{4})-([a-z]{3})/i);
            if (!m) return '';
            if (m.length === 4) return `${m[3]}-${m[2]}-${m[1]}`;
            const mes = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'].indexOf(m[2].toLowerCase()) + 1;
            return `${m[1]}-${String(mes).padStart(2, '0')}-00`;
        };
        const rec = pacote.resources
            .filter(r => /xlsx/i.test(r.format || '') || /\.xlsx$/i.test(r.url || ''))
            .sort((a, b) => posicao(a).localeCompare(posicao(b)) || (a.position ?? 0) - (b.position ?? 0))
            .pop();
        if (!rec) throw new Error('nenhuma planilha xlsx no dataset capag-municipios');
        url = rec.url; rotulo = rec.name.trim();
        console.log('CAPAG →', rotulo, url);
        corpo = (await baixarOk(url)).corpo;
    }

    const abas = lerXlsx(corpo);
    let linhasPlan = null, iCab = -1;
    for (const [nome, ls] of Object.entries(abas)) {
        const i = ls.findIndex(l => l && l.includes('Código Município Completo') && l.includes('Indicador 1') && l.includes('Nota 1') && l.includes('CAPAG'));
        if (i >= 0) { linhasPlan = ls; iCab = i; console.log('Aba:', nome); break; }
    }
    if (!linhasPlan) throw new Error('aba com "Código Município Completo / CAPAG / Indicador 1 / Nota 1" não encontrada');
    const cab = linhasPlan[iCab];
    const cCod = cab.indexOf('Código Município Completo'), cInd = cab.indexOf('Indicador 1'), cNota = cab.indexOf('Nota 1');
    const cOrig = cab.indexOf('Origem da Nota Final');

    const linhas = [];
    const anosBase = new Map();
    for (const l of linhasPlan.slice(iCab + 1)) {
        if (!l || !/^\d{7}$/.test(String(l[cCod]).trim())) continue;
        const ind = Number(String(l[cInd]).replace(',', '.')), nota = String(l[cNota] || '').trim();
        if (!isFinite(ind) || String(l[cInd]).trim() === '' || !/^[ABCD]\+?$/.test(nota)) continue;
        const anoBase = (String(l[cOrig] || '').match(/(20\d\d)/) || [])[1] || null;
        if (anoBase) anosBase.set(anoBase, (anosBase.get(anoBase) || 0) + 1);
        const pct = Math.round(ind * 1000) / 10;
        linhas.push({ m: Number(l[cCod]), c: 'divida_publica', n: pct,
                      t: `Nota ${nota} — dívida consolidada de ${pct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}% da receita corrente líquida`,
                      r: `${anoBase || new Date().getFullYear() - 1}-12-31` });
    }
    console.log('Municípios com indicador de endividamento:', linhas.length, '| anos-base:', JSON.stringify([...anosBase]));
    if (linhas.length < 4000) throw new Error('poucas linhas válidas — o formato da planilha pode ter mudado');

    const anoPrincipal = [...anosBase].sort((a, b) => b[1] - a[1])[0]?.[0] || '?';
    const nomeFonte = `Tesouro Nacional — CAPAG Municípios (${rotulo}), Indicador 1 de endividamento = Dívida Consolidada ÷ Receita Corrente Líquida, ` +
                      `ano-base ${anoPrincipal}; nota A < 60%, B < 150%, C ≥ 150%`;
    const destino = gravarSql('tesouro_capag.sql',
        `${nomeFonte}: ${linhas.length} municípios.\nFonte: ${url}`,
        `select public.importar_valores_fonte('tesouro_capag', ${textoSql(rotulo)},\n  ${textoSql(nomeFonte)},\n` +
        `  ${textoSql(PAGINA)},\n  ${jsonSql(linhas)}, 'periodo');`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
