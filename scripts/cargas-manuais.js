#!/usr/bin/env node
// Cargas MANUAIS: fontes cujos servidores (gov.br) cortam a conexão vinda do GitHub Actions
// (servidores nos EUA), então rodam no seu computador:
//   tesouro-capag.js     → dívida pública (Tesouro CAPAG)      ~3x por ano
//   sinisa-esgoto.js     → esgoto (SINISA)                      1x por ano
//   anp-combustiveis.js  → gasolina e etanol (ANP, parcial)     todo mês
// Roda os três, junta tudo em UM arquivo — supabase/cargas/cargas_manuais.sql — e põe no fim
// "select public.finalizar_cargas();" (recalcula os rankings). Cole esse arquivo no SQL Editor.
// Se um script falhar, avisa e segue com os outros.
//
// Uso: node scripts/cargas-manuais.js
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { SAIDA } = require('./lib/comum');

const FONTES = [
    { script: 'tesouro-capag.js',    sql: 'tesouro_capag.sql',    nome: 'Tesouro — dívida pública (CAPAG)' },
    { script: 'sinisa-esgoto.js',    sql: 'sinisa_esgoto.sql',    nome: 'SINISA — esgoto' },
    { script: 'anp-combustiveis.js', sql: 'anp_combustiveis.sql', nome: 'ANP — gasolina e etanol' }
];

const ok = [], falhas = [];
for (const f of FONTES) {
    console.log(`\n=== ${f.nome} (${f.script})`);
    const destino = path.join(SAIDA, f.sql);
    try { fs.unlinkSync(destino); } catch { /* ainda não existia */ }
    const r = spawnSync(process.execPath, [path.join(__dirname, f.script)], { stdio: 'inherit' });
    if (r.status === 0 && fs.existsSync(destino)) ok.push(f);
    else falhas.push(f);
}

if (!ok.length) {
    console.error('\nERRO: nenhuma das 3 fontes gerou o .sql. Veja as mensagens acima e tente de novo mais tarde.');
    process.exit(1);
}

const partes = ok.map(f => {
    const sql = fs.readFileSync(path.join(SAIDA, f.sql), 'utf8')
        .split('\n').filter(l => !/^-- Cole no SQL Editor/.test(l)).join('\n').trim();
    return `-- ===== ${f.nome} =====\n${sql}`;
});
const final = path.join(SAIDA, 'cargas_manuais.sql');
fs.writeFileSync(final,
    `-- CompareCidades — cargas manuais (${ok.map(f => f.nome).join('; ')})\n` +
    `-- Gerado em ${new Date().toISOString()}\n` +
    `-- Cole TUDO no SQL Editor do Supabase e clique em Run. Cada bloco devolve o resumo da fonte\n` +
    `-- (status "sucesso" ou "sem_novidade"); o último recalcula os rankings.\n\n` +
    `set statement_timeout = '15min';\n\n` +
    partes.join('\n\n') +
    `\n\n-- ===== Rankings e liberação para a IA de valores gratuitos desatualizados =====\n` +
    `select public.finalizar_cargas();\n`, 'utf8');

const mb = (fs.statSync(final).size / 1e6).toFixed(1);
console.log(`\nPronto: ${final} (${mb} MB)`);
console.log(`Fontes incluídas: ${ok.map(f => f.nome).join(', ')}`);
if (falhas.length) {
    console.warn(`ATENÇÃO — ficaram de fora (falharam): ${falhas.map(f => f.nome).join(', ')}. Rode de novo mais tarde.`);
    process.exit(2);
}
