#!/usr/bin/env node
// SINISA (Ministério das Cidades; substituiu o SNIS) — esgoto por município.
// Indicador IES0001: "Atendimento da população total com rede coletora de esgoto" (%).
// Descobre a edição mais recente nas páginas
//   https://www.gov.br/cidades/.../sinisa/resultados-sinisa/resultados-sinisa-AAAA
// (a edição AAAA traz o ano de referência AAAA-1), baixa SINISA_ESGOTO_Planilhas_REF.zip
// e lê "SINISA_ESGOTO_Indicadores_Base Municipal_REF.xlsx" (coluna A = código IBGE;
// linha com os códigos dos indicadores; dados logo abaixo).
// Só ~2.700 municípios respondem; os demais ficam com o Censo 2022 (carga no banco).
// Gera supabase/cargas/sinisa_esgoto.sql (indicador san).
//
// Uso: node scripts/sinisa-esgoto.js            (ou --arquivo planilhas.zip)
'use strict';
const { argArquivo, baixarTentando, baixarOk, lerZip, lerXlsx, gravarSql, jsonSql, textoSql } = require('./lib/comum');

const BASE = 'https://www.gov.br/cidades/pt-br/acesso-a-informacao/acoes-e-programas/saneamento/sinisa/resultados-sinisa';
const CAB = { Referer: 'https://www.gov.br/cidades/pt-br' };

(async () => {
    let urlZip = null, pagina = null, corpo;
    const local = argArquivo();
    if (local) {
        corpo = require('fs').readFileSync(local); urlZip = local;
    } else {
        const atual = new Date().getFullYear();
        for (let a = atual + 1; a >= atual - 3 && !urlZip; a--) {
            const p = `${BASE}/resultados-sinisa-${a}`;
            const r = await baixarTentando(p, { cabecalhos: CAB });
            if (r.status !== 200) continue;
            const links = [...new Set(r.corpo.toString('utf8').match(/https?:\/\/[^"']*SINISA_ESGOTO_Planilhas_\d{4}[^"']*\.zip/g) || [])];
            if (links.length) { urlZip = links.sort().pop(); pagina = p; }
        }
        if (!urlZip) throw new Error('nenhuma planilha de esgoto do SINISA encontrada');
        console.log('SINISA →', urlZip);
        corpo = (await baixarOk(urlZip, { cabecalhos: { Referer: pagina } })).corpo;
    }
    const ref = (urlZip.match(/Planilhas_(\d{4})/) || [])[1];
    if (!ref) throw new Error('ano de referência não identificado em ' + urlZip);

    const zip = lerZip(corpo);
    const nome = [...zip.keys()].find(n => /Indicadores_Base Municipal/i.test(n) && /\.xlsx$/i.test(n));
    if (!nome) throw new Error('planilha "Indicadores_Base Municipal" não encontrada no zip');
    const linhasPlan = Object.values(lerXlsx(zip.get(nome)()))[0];

    const iCod = linhasPlan.findIndex(l => l && l.includes('IES0001'));
    if (iCod < 0) throw new Error('coluna IES0001 não encontrada');
    const cInd = linhasPlan[iCod].indexOf('IES0001');

    const data = `${ref}-12-31`;
    const linhas = [];
    let semNumero = 0;
    for (const l of linhasPlan.slice(iCod + 1)) {
        if (!l || !/^\d{7}$/.test(String(l[0]).trim())) continue;
        const bruto = String(l[cInd] ?? '').trim().replace(',', '.');
        const v = Number(bruto);
        if (bruto === '' || !isFinite(v)) { semNumero++; continue; }
        const n = Math.round(Math.min(v, 100) * 100) / 100;
        linhas.push({ m: Number(l[0]), c: 'san', n, e: n.toFixed(1).replace('.', ',') + '%', r: data });
    }
    console.log(`Municípios com IES0001: ${linhas.length} (sem número: ${semNumero})`);
    if (linhas.length < 1500) throw new Error('poucas linhas válidas — o formato do arquivo pode ter mudado');

    const nomeFonte = `SINISA ${ref} (Ministério das Cidades) — IES0001: atendimento da população total com rede coletora de esgoto`;
    const destino = gravarSql('sinisa_esgoto.sql',
        `${nomeFonte}: ${linhas.length} municípios.\nFonte: ${urlZip} (${nome})`,
        `select public.importar_valores_fonte('sinisa_esgoto', ${textoSql(ref)},\n  ${textoSql(nomeFonte)},\n` +
        `  ${textoSql(pagina || BASE)},\n  ${jsonSql(linhas)}, 'periodo');`);
    console.log('Gerado:', destino);
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
