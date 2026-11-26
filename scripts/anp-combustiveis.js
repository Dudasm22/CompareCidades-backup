#!/usr/bin/env node
// ANP — Levantamento de Preços de Combustíveis, série MENSAL por município.
//   cGas = gasolina comum, cAlc = etanol hidratado: preço médio de revenda (R$/l).
// Cobertura PARCIAL: a ANP pesquisa ~420 municípios. Os demais ficam para a IA
// (a coleta com IA pula município × indicador que já tem dado gratuito; se um município
// sair da pesquisa por mais de 2 meses, a marca de fonte gratuita sai e a IA assume).
// Cada município recebe o MÊS MAIS RECENTE em que foi pesquisado no arquivo.
// Descobre a planilha "mensal-municipios-desde-…xlsx" na página da série histórica.
// Sem código IBGE no arquivo: casa município por nome + UF.
// Gera supabase/cargas/anp_combustiveis.sql.
//
// Uso: node scripts/anp-combustiveis.js
'use strict';
const { argArquivo, baixarOk, lerXlsx, municipiosIbge, normalizarNome, siglaUf, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const PAGINA = 'https://www.gov.br/anp/pt-br/assuntos/precos-e-defesa-da-concorrencia/precos/precos-revenda-e-de-distribuicao-combustiveis/serie-historica-do-levantamento-de-precos';
const PRODUTOS = { 'GASOLINA COMUM': { chave: 'cGas', nome: 'gasolina comum' }, 'ETANOL HIDRATADO': { chave: 'cAlc', nome: 'etanol hidratado' } };
const APELIDOS = { 'sao luis do maranhao|MA': 'sao luis', 'embu|SP': 'embu das artes' };

// data serial do Excel (dias desde 1899-12-30) → AAAA-MM-DD
const dataExcel = n => new Date(Date.UTC(1899, 11, 30) + Number(n) * 86400000).toISOString().slice(0, 10);

(async () => {
    let url, corpo;
    const local = argArquivo();
    if (local) { url = local; corpo = require('fs').readFileSync(local); }
    else {
        const html = (await baixarOk(PAGINA)).corpo.toString('utf8');
        url = [...new Set(html.match(/https?:\/\/[^"']*mensal-municipios-desde[^"']*\.xlsx/gi) || [])].sort().pop();
        if (!url) throw new Error('planilha mensal por município não encontrada na página da ANP');
        console.log('ANP →', url);
        corpo = (await baixarOk(url, { cabecalhos: { Referer: PAGINA } })).corpo;
    }
    const linhasPlan = Object.values(lerXlsx(corpo))[0];
    const iCab = linhasPlan.findIndex(l => l && l.some(c => /^M[ÊE]S$/i.test(String(c).trim())));
    if (iCab < 0) throw new Error('cabeçalho "MÊS" não encontrado');
    const cab = linhasPlan[iCab].map(c => String(c).trim().toUpperCase());
    const col = re => cab.findIndex(c => re.test(c));
    const c = { mes: col(/^M[ÊE]S$/), prod: col(/^PRODUTO$/), uf: col(/^ESTADO$/), mun: col(/^MUNIC[ÍI]PIO$/),
                postos: col(/POSTOS/), preco: col(/PRE[ÇC]O M[ÉE]DIO REVENDA/) };
    if (Object.values(c).some(i => i < 0)) throw new Error('colunas não reconhecidas: ' + cab.join(' | '));

    const { indice } = await municipiosIbge();
    const ultimo = new Map();   // "id|chave" → { data, preco, postos }
    const semMatch = new Set();
    let mesMax = null;
    for (const l of linhasPlan.slice(iCab + 1)) {
        const p = PRODUTOS[String(l[c.prod] || '').trim().toUpperCase()];
        const preco = Number(String(l[c.preco]).replace(',', '.'));
        if (!p || !(preco > 0) || !(Number(l[c.mes]) > 30000)) continue;
        const data = dataExcel(l[c.mes]);
        const uf = siglaUf(l[c.uf]);
        let nome = normalizarNome(l[c.mun]);
        nome = APELIDOS[nome + '|' + uf] || nome;
        const id = indice.get(uf + '|' + nome);
        if (!id) { semMatch.add(`${l[c.mun]}/${uf}`); continue; }
        const k = id + '|' + p.chave, atual = ultimo.get(k);
        if (!atual || data > atual.data) ultimo.set(k, { id, p, data, preco, postos: Number(l[c.postos]) || null });
        if (!mesMax || data > mesMax) mesMax = data;
    }
    if (semMatch.size) console.warn('ATENÇÃO: municípios da ANP sem correspondência no IBGE:', [...semMatch].join(', '));

    const meses = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    const rotMes = d => `${meses[Number(d.slice(5, 7)) - 1]}/${d.slice(0, 4)}`;
    const linhas = [...ultimo.values()].map(x => ({
        m: x.id, c: x.p.chave, n: x.preco,
        e: `R$ ${x.preco.toFixed(2).replace('.', ',')}`,
        r: x.data,
        fn: `ANP — Levantamento de Preços de Combustíveis, ${x.p.nome}, preço médio de revenda em ${rotMes(x.data)}` +
            (x.postos ? ` (${x.postos} postos pesquisados)` : '')
    }));
    const munGas = new Set(linhas.filter(x => x.c === 'cGas').map(x => x.m)).size;
    console.log(`Mês mais recente: ${mesMax} | municípios com gasolina: ${munGas} | linhas: ${linhas.length}`);
    if (munGas < 200) throw new Error('poucos municípios — o formato da planilha pode ter mudado');

    const destino = gravarSql('anp_combustiveis.sql',
        `ANP — preços médios mensais de gasolina comum e etanol hidratado: ${munGas} municípios, até ${rotMes(mesMax)}.\nFonte: ${url}`,
        `select public.importar_valores_fonte('anp_combustiveis', ${textoSql(rotMes(mesMax))},\n` +
        `  ${textoSql('ANP — Levantamento de Preços de Combustíveis (série mensal por município)')},\n` +
        `  ${textoSql(PAGINA)},\n  ${jsonSql(linhas)}, 'periodo');`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
