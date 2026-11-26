// Uso só no GitHub Actions: lê resultados/<fonte>.estado|.json|.err gerados pelo
// workflow, escreve uma tabela no resumo do job (GITHUB_STEP_SUMMARY) e sai com
// código 1 se alguma fonte falhou (script, psql ou status 'erro' no banco).
// Uso: node scripts/ci/resumo-cargas.js <pasta> <fonte> [<fonte> ...]
'use strict';
const fs = require('fs');
const path = require('path');

const [pasta, ...fontes] = process.argv.slice(2);
const NOMES = {
    ibge_sedes: 'IBGE — coordenadas das sedes', distancias: 'Distâncias (linha reta)',
    anatel_ddd: 'Anatel — DDD', tse_prefeitos: 'TSE — prefeitos',
    tesouro_capag: 'Tesouro — dívida (CAPAG)', datasus_vitais: 'DATASUS — natalidade, mortalidade, homicídios',
    cnes_hospitais: 'DATASUS — hospitais (CNES)', inep_ideb: 'INEP — IDEB', inep_escolas: 'INEP — escolas',
    inep_superior: 'INEP — faculdades', sinisa_esgoto: 'SINISA — esgoto', ibge_munic: 'IBGE — MUNIC',
    ibge_munic_guarda: 'IBGE MUNIC — guarda municipal', ibge_munic_cultura: 'IBGE MUNIC — bibliotecas',
    ancine_cinemas: 'ANCINE — cinemas', anac_aeroportos: 'ANAC — aeroportos', inmet_clima: 'INMET — clima',
    anp_combustiveis: 'ANP — combustíveis (parcial)', dieese_cesta: 'DIEESE — cesta básica (capitais)',
    rankings: 'Rankings (cálculo)', liberados_para_ia: 'Valores liberados para a IA', finalizar: 'Rankings e liberação'
};

// tira da mensagem qualquer pedaço da conexão (o resumo não passa pela máscara do log)
const segredos = (() => {
    try {
        const u = new URL(process.env.SUPABASE_DB_URL || '');
        return [process.env.SUPABASE_DB_URL, u.password, decodeURIComponent(u.password), u.username, u.hostname]
            .filter(s => s && s.length >= 4);
    } catch { return process.env.SUPABASE_DB_URL ? [process.env.SUPABASE_DB_URL] : []; }
})();
const limpar = t => {
    let s = String(t || '');
    for (const seg of segredos) s = s.split(seg).join('***');
    return s.replace(/postgres(ql)?:\/\/\S+/gi, 'postgresql://***');
};
const celula = t => limpar(t).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim().slice(0, 300) || '—';
const ler = arq => { try { return fs.readFileSync(path.join(pasta, arq), 'utf8'); } catch { return ''; } };
const numero = n => (n == null ? '—' : Number(n).toLocaleString('pt-BR'));

const linhas = [];
let falhou = false;
for (const fonte of fontes) {
    const estado = ler(`${fonte}.estado`).trim() || 'nao_rodou';
    const linhasErr = ler(`${fonte}.err`).split('\n').map(l => l.trim()).filter(Boolean);
    const erroTxt = (linhasErr.filter(l => /erro|error|fatal/i.test(l)).slice(-3).join(' ') || linhasErr.slice(-1)[0] || '');
    if (estado !== 'aplicado') {
        falhou = true;
        const motivo = { erro_script: 'script falhou', erro_banco: 'psql falhou', nao_rodou: 'não rodou' }[estado] || estado;
        linhas.push([NOMES[fonte] || fonte, `❌ ${motivo}`, '—', '—', '—', erroTxt]);
        continue;
    }
    // a saída do psql (-t -A) traz um JSON por linha: objeto ou array de objetos
    const resultados = [];
    for (const l of ler(`${fonte}.json`).split('\n').map(x => x.trim()).filter(Boolean)) {
        try { const j = JSON.parse(l); resultados.push(...(Array.isArray(j) ? j : [j])); } catch { /* linha não-JSON */ }
    }
    if (!resultados.length) {
        falhou = true;
        linhas.push([NOMES[fonte] || fonte, '❌ sem resposta do banco', '—', '—', '—', '']);
        continue;
    }
    for (const r of resultados) {
        const st = r.status || '?';
        if (st === 'erro') falhou = true;
        const icone = { sucesso: '✅', sem_novidade: '➖', erro: '❌' }[st] || '❔';
        linhas.push([NOMES[r.fonte] || r.fonte || fonte, `${icone} ${st.replace('_', ' ')}`,
                     r.periodo || '—', numero(r.municipios), numero(r.alterados), r.erro || '']);
    }
}

const nadaRodou = fontes.every(f => !ler(`${f}.estado`).trim());
const rodape = nadaRodou
    ? '**Nenhuma fonte rodou** — o job parou antes. Veja o passo "Conferir o secret e esconder os dados da conexão no log" (secret SUPABASE_DB_URL ausente ou em formato errado).'
    : falhou ? '**Alguma fonte falhou** — veja o log do passo anterior (aplicar no banco) e a coluna Erro acima.'
             : 'Todas as fontes rodaram. "sem novidade" = o período publicado não mudou.';

const md = [
    `## Cargas de dados abertos — ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, '',
    '| Fonte | Status | Período | Municípios | Alterados | Erro |',
    '|---|---|---|---:|---:|---|',
    ...linhas.map(c => '| ' + c.map(celula).join(' | ') + ' |'),
    '', rodape
].join('\n');

console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
process.exit(falhou ? 1 : 0);
