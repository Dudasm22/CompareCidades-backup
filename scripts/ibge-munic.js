#!/usr/bin/env node
// IBGE — MUNIC (Pesquisa de Informações Básicas Municipais), respostas das prefeituras.
//   efet = guarda municipal: efetivo total (MSEG283, aba de Segurança) e "1 guarda para cada N habitantes"
//          (população do Censo 2022, tabela 4714). "Não" em MSEG27 = município sem guarda.
//   bib  = bibliotecas públicas mantidas pela prefeitura (Mcul39011, aba de Cultura).
//          Conta só as municipais (estaduais, universitárias e comunitárias ficam de fora).
// Cada tema aparece em edições diferentes da MUNIC: o script procura, da mais nova para a mais
// antiga, a edição mais recente que tem cada coluna.
// Gera supabase/cargas/ibge_munic.sql (duas cargas: ibge_munic_guarda e ibge_munic_cultura).
//
// Uso: node scripts/ibge-munic.js
'use strict';
const { baixarOk, lerXlsx, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const FTP = 'https://ftp.ibge.gov.br/Perfil_Municipios/';

async function edicoes() {
    const html = (await baixarOk(FTP)).corpo.toString('utf8');
    const anos = [...new Set([...html.matchAll(/href="(20\d\d)\/"/g)].map(m => Number(m[1])))].sort((a, b) => b - a);
    const lista = [];
    for (const ano of anos.slice(0, 6)) {
        const pasta = `${FTP}${ano}/Base_de_Dados/`;
        let h;
        try { h = (await baixarOk(pasta)).corpo.toString('utf8'); } catch { continue; }
        const xlsx = [...h.matchAll(/href="(Base_MUNIC_[^"]*\.xlsx)"/gi)].map(m => m[1]).sort().pop();
        if (xlsx) lista.push({ ano, url: pasta + xlsx });
    }
    return lista;
}

// Procura uma coluna (sem diferenciar maiúsculas) nas abas cujo nome casa com o padrão
function achar(abas, padraoAba, coluna) {
    for (const [nome, linhas] of Object.entries(abas)) {
        if (!padraoAba.test(nome)) continue;
        const cab = linhas[0] || [];
        const i = cab.findIndex(c => String(c).trim().toUpperCase() === coluna.toUpperCase());
        if (i >= 0) return { nome, linhas, cab, i };
    }
    return null;
}

const colCodigo = cab => cab.findIndex(c => /^CodMun$/i.test(String(c).trim()));

(async () => {
    const eds = await edicoes();
    if (!eds.length) throw new Error('nenhuma base da MUNIC encontrada em ' + FTP);
    console.log('Edições:', eds.map(e => e.ano).join(', '));

    // população do Censo 2022 (para "1 guarda para cada N habitantes")
    const j = JSON.parse((await baixarOk('https://servicodados.ibge.gov.br/api/v3/agregados/4714/periodos/2022/variaveis/93?localidades=N6%5Ball%5D')).corpo.toString('utf8'));
    const pop = new Map(j[0].resultados[0].series.map(s => [Number(s.localidade.id), Number(Object.values(s.serie)[0])]));

    let guarda = null, cultura = null;
    for (const ed of eds) {
        if (guarda && cultura) break;
        console.log('Lendo MUNIC', ed.ano, '…');
        const abas = lerXlsx((await baixarOk(ed.url)).corpo, n => /seguran|cultura/i.test(n));
        if (!guarda) {
            const a = achar(abas, /seguran/i, 'MSEG283'), b = achar(abas, /seguran/i, 'MSEG27');
            if (a && b) guarda = { ed, a, b };
        }
        if (!cultura) {
            const a = achar(abas, /cultura/i, 'MCUL39011');
            if (a) cultura = { ed, a };
        }
    }
    const chamadas = [], resumo = [];

    if (guarda) {
        const { ed, a, b } = guarda;
        const cCod = colCodigo(a.cab);
        const linhas = [];
        for (const l of a.linhas.slice(1)) {
            const m = Number(l[cCod]);
            if (!(m > 1000000)) continue;
            const tem = String(l[b.i] ?? '').trim(), efet = Number(String(l[a.i] ?? '').trim());
            const p = pop.get(m);
            if (/^n[ãa]o$/i.test(tem)) {
                linhas.push({ m, c: 'efet', n: 0, t: 'Não possui guarda municipal', r: `${ed.ano - 1}-12-31` });
            } else if (/^sim$/i.test(tem) && efet > 0 && p) {
                const por = Math.round(p / efet);
                linhas.push({ m, c: 'efet', n: efet,
                              t: `${efet.toLocaleString('pt-BR')} guardas — 1 para cada ${por.toLocaleString('pt-BR')} habitantes`, r: `${ed.ano - 1}-12-31` });
            }
        }
        console.log('Guarda municipal (MUNIC', ed.ano + '):', linhas.length, 'municípios');
        if (linhas.length < 4000) throw new Error('MUNIC guarda: poucas linhas — formato pode ter mudado');
        const nome = `IBGE — MUNIC ${ed.ano}, guarda municipal: efetivo em 31/12/${ed.ano - 1} (informado pela prefeitura); habitantes do Censo 2022`;
        chamadas.push(`select public.importar_valores_fonte('ibge_munic_guarda', ${textoSql(String(ed.ano))},\n  ${textoSql(nome)},\n` +
                      `  ${textoSql(ed.url)},\n  ${jsonSql(linhas)}, 'periodo');`);
        resumo.push(`guarda MUNIC ${ed.ano}: ${linhas.length}`);
    } else console.warn('ATENÇÃO: nenhuma edição recente da MUNIC tem o efetivo da guarda (MSEG283)');

    if (cultura) {
        const { ed, a } = cultura;
        const cCod = colCodigo(a.cab);
        const linhas = [];
        for (const l of a.linhas.slice(1)) {
            const m = Number(l[cCod]);
            if (!(m > 1000000)) continue;
            const bruto = String(l[a.i] ?? '').trim();
            const n = /^-$/.test(bruto) ? 0 : Number(bruto);
            if (!isFinite(n) || bruto === '' || /n[ãa]o inform/i.test(bruto)) continue;
            linhas.push({ m, c: 'bib', n, e: String(n), r: `${ed.ano}-12-31` });
        }
        console.log('Bibliotecas públicas municipais (MUNIC', ed.ano + '):', linhas.length, 'municípios');
        if (linhas.length < 4000) throw new Error('MUNIC cultura: poucas linhas — formato pode ter mudado');
        const nome = `IBGE — MUNIC ${ed.ano}, cultura: bibliotecas públicas mantidas pela prefeitura (informado pela prefeitura)`;
        chamadas.push(`select public.importar_valores_fonte('ibge_munic_cultura', ${textoSql(String(ed.ano))},\n  ${textoSql(nome)},\n` +
                      `  ${textoSql(ed.url)},\n  ${jsonSql(linhas)}, 'periodo');`);
        resumo.push(`bibliotecas MUNIC ${ed.ano}: ${linhas.length}`);
    } else console.warn('ATENÇÃO: nenhuma edição recente da MUNIC tem bibliotecas (MCUL39011)');

    if (!chamadas.length) throw new Error('nada encontrado na MUNIC');
    const destino = gravarSql('ibge_munic.sql', `IBGE — MUNIC: ${resumo.join('; ')}.\nFonte: ${FTP}`, chamadas.join('\n\n'));
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
