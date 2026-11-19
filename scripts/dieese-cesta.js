#!/usr/bin/env node
// DIEESE — Pesquisa Nacional da Cesta Básica de Alimentos: gasto mensal com a cesta (1 adulto,
// quantidades do Decreto-Lei 399/1938). Cobertura PARCIAL: 27 capitais + Macaé.
// Os demais municípios ficam para a IA (que pula quem já tem dado gratuito).
// Consulta o banco de dados do DIEESE (formulário, tabela HTML), últimos 6 meses;
// cada cidade recebe o mês mais recente com valor.
// Gera supabase/cargas/dieese_cesta.sql (indicador cCesta).
//
// Uso: node scripts/dieese-cesta.js
'use strict';
const { baixarOk, municipiosIbge, normalizarNome, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const URL = 'https://www.dieese.org.br/cesta/produto';
// cidades pesquisadas → UF (nomes ambíguos no país: Natal, Palmas, Boa Vista, Vitória…)
const UF = {
    'Brasília': 'DF', 'Campo Grande': 'MS', 'Cuiabá': 'MT', 'Goiânia': 'GO', 'Belo Horizonte': 'MG', 'Rio de Janeiro': 'RJ',
    'São Paulo': 'SP', 'Vitória': 'ES', 'Curitiba': 'PR', 'Florianópolis': 'SC', 'Porto Alegre': 'RS', 'Belém': 'PA',
    'Boa Vista': 'RR', 'Macapá': 'AP', 'Manaus': 'AM', 'Palmas': 'TO', 'Porto Velho': 'RO', 'Rio Branco': 'AC',
    'Aracaju': 'SE', 'Fortaleza': 'CE', 'João Pessoa': 'PB', 'Maceió': 'AL', 'Natal': 'RN', 'Recife': 'PE',
    'Salvador': 'BA', 'São Luís': 'MA', 'Teresina': 'PI', 'Macaé': 'RJ'
};
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

(async () => {
    const hoje = new Date();
    const ini = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() - 6, 1));
    const mmaaaa = d => String(d.getUTCMonth() + 1).padStart(2, '0') + d.getUTCFullYear();
    const corpo = `farinha=true&produtos=1&tipoDado=5&cidades=0&dataInicial=${mmaaaa(ini)}&dataFinal=${mmaaaa(hoje)}`;
    const html = (await baixarOk(URL, { metodo: 'POST', envio: corpo,
        cabecalhos: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://www.dieese.org.br/cesta/' } })).corpo.toString('utf8');

    const tabela = (html.match(/<table id="dados"[\s\S]*?<\/table>/i) || [])[0];
    if (!tabela) throw new Error('tabela de dados não encontrada na resposta do DIEESE');
    const limpa = s => s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
    const cidades = [...tabela.match(/<thead>[\s\S]*?<\/thead>/i)[0].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map(m => limpa(m[1])).slice(1);
    const linhasTab = [...tabela.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)]
        .map(m => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(x => limpa(x[1]))).filter(l => /^\d{2}-\d{4}$/.test(l[0] || ''));
    if (!cidades.length || !linhasTab.length) throw new Error('tabela do DIEESE vazia');

    const { indice } = await municipiosIbge();
    const linhas = [];
    cidades.forEach((cid, j) => {
        const uf = UF[cid];
        const id = uf && indice.get(uf + '|' + normalizarNome(cid));
        if (!id) { console.warn('ATENÇÃO: cidade do DIEESE sem correspondência:', cid); return; }
        for (const l of [...linhasTab].reverse()) {
            const v = Number(String(l[j + 1] || '').replace(/\./g, '').replace(',', '.'));
            if (!(v > 0)) continue;
            const [mm, aaaa] = l[0].split('-');
            linhas.push({ m: id, c: 'cCesta', n: v, e: `R$ ${v.toFixed(2).replace('.', ',')}`, r: `${aaaa}-${mm}-01`,
                          fn: `DIEESE — Pesquisa Nacional da Cesta Básica de Alimentos, ${MESES[Number(mm) - 1]}/${aaaa}: gasto mensal com a cesta de 1 adulto` });
            break;
        }
    });
    console.log('Cidades com valor:', linhas.length);
    if (linhas.length < 20) throw new Error('poucas cidades — a página do DIEESE pode ter mudado');
    const mais = linhas.map(x => x.r).sort().pop();

    const destino = gravarSql('dieese_cesta.sql',
        `DIEESE — cesta básica: ${linhas.length} cidades (capitais + Macaé), até ${mais.slice(0, 7)}.\nFonte: ${URL}`,
        `select public.importar_valores_fonte('dieese_cesta', ${textoSql(mais.slice(0, 7))},\n` +
        `  ${textoSql('DIEESE — Pesquisa Nacional da Cesta Básica de Alimentos')},\n` +
        `  ${textoSql('https://www.dieese.org.br/cesta/')},\n  ${jsonSql(linhas)}, 'periodo');`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
