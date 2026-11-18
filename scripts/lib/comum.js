// Utilitários dos scripts de carga (Node 18+, sem dependências externas).
// Cada script baixa a fonte oficial, processa e GERA um .sql em supabase/cargas/
// para colar no SQL Editor do Supabase. Nenhum script acessa o banco nem usa chaves.
'use strict';
const fs    = require('fs');
const path  = require('path');
const https = require('https');
const zlib  = require('zlib');

const RAIZ   = path.resolve(__dirname, '..', '..');
const SAIDA  = path.join(RAIZ, 'supabase', 'cargas');

// GET com redirecionamento; devolve { status, headers, corpo: Buffer }
function baixar(url, { metodo = 'GET', limite = 5 } = {}) {
    return new Promise((resolve, reject) => {
        const req = https.request(url, { method: metodo, headers: { 'User-Agent': 'CompareCidades-carga/1.0' } }, res => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && limite > 0) {
                res.resume();
                return resolve(baixar(new URL(res.headers.location, url).toString(), { metodo, limite: limite - 1 }));
            }
            const partes = [];
            let total = 0;
            const tamanho = Number(res.headers['content-length'] || 0);
            res.on('data', p => {
                partes.push(p); total += p.length;
                if (tamanho > 5e6 && process.stderr.isTTY) process.stderr.write(`\r  baixando… ${(total / 1e6).toFixed(1)} / ${(tamanho / 1e6).toFixed(1)} MB`);
            });
            res.on('end', () => {
                if (tamanho > 5e6 && process.stderr.isTTY) process.stderr.write('\n');
                resolve({ status: res.statusCode, headers: res.headers, corpo: Buffer.concat(partes) });
            });
            res.on('error', reject);
        });
        req.on('error', reject);
        req.setTimeout(10 * 60 * 1000, () => req.destroy(new Error('tempo esgotado em ' + url)));
        req.end();
    });
}

async function baixarOk(url) {
    const r = await baixar(url);
    if (r.status !== 200) throw new Error(`HTTP ${r.status} em ${url}`);
    return r;
}

// Data (AAAA-MM-DD) do cabeçalho Last-Modified
function dataDoCabecalho(headers) {
    const d = headers['last-modified'] ? new Date(headers['last-modified']) : null;
    return d && !isNaN(d) ? d.toISOString().slice(0, 10) : null;
}

// Lê um .zip (sem ZIP64). Devolve Map nome → função que extrai o conteúdo (Buffer).
function lerZip(buf) {
    let fim = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { fim = i; break; }
    }
    if (fim < 0) throw new Error('zip inválido: diretório central não encontrado');
    const total = buf.readUInt16LE(fim + 10);
    let p = buf.readUInt32LE(fim + 16);
    const arquivos = new Map();
    for (let k = 0; k < total; k++) {
        if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip inválido: entrada corrompida');
        const metodo   = buf.readUInt16LE(p + 10);
        const tamComp  = buf.readUInt32LE(p + 20);
        const tamNome  = buf.readUInt16LE(p + 28);
        const tamExtra = buf.readUInt16LE(p + 30);
        const tamCom   = buf.readUInt16LE(p + 32);
        const local    = buf.readUInt32LE(p + 42);
        const nome     = buf.toString('utf8', p + 46, p + 46 + tamNome);
        if (tamComp === 0xffffffff || local === 0xffffffff) throw new Error('zip64 não suportado: ' + nome);
        arquivos.set(nome, () => {
            const ini = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
            const dados = buf.subarray(ini, ini + tamComp);
            if (metodo === 0) return dados;
            if (metodo === 8) return zlib.inflateRawSync(dados);
            throw new Error(`método de compressão ${metodo} não suportado (${nome})`);
        });
        p += 46 + tamNome + tamExtra + tamCom;
    }
    return arquivos;
}

// Divide uma linha CSV com separador ';' e aspas duplas
function linhaCsv(linha, sep = ';') {
    const campos = [];
    let atual = '', aspas = false;
    for (let i = 0; i < linha.length; i++) {
        const c = linha[i];
        if (aspas) {
            if (c === '"' && linha[i + 1] === '"') { atual += '"'; i++; }
            else if (c === '"') aspas = false;
            else atual += c;
        } else if (c === '"') aspas = true;
        else if (c === sep) { campos.push(atual); atual = ''; }
        else atual += c;
    }
    campos.push(atual);
    return campos;
}

// CSV inteiro → array de objetos (primeira linha = cabeçalho)
function lerCsv(texto, sep = ';') {
    const linhas = texto.split(/\r?\n/).filter(l => l.trim() !== '');
    const cab = linhaCsv(linhas[0], sep).map(c => c.trim().replace(/^﻿/, ''));
    return linhas.slice(1).map(l => {
        const v = linhaCsv(l, sep);
        const o = {};
        cab.forEach((c, i) => { o[c] = (v[i] ?? '').trim(); });
        return o;
    });
}

// Lê um .dbf (dBASE III) → array de objetos
function lerDbf(buf, codificacao = 'utf8') {
    const n = buf.readUInt32LE(4), tamCab = buf.readUInt16LE(8), tamReg = buf.readUInt16LE(10);
    const campos = [];
    for (let o = 32; buf[o] !== 0x0d; o += 32) {
        campos.push({ nome: buf.toString('latin1', o, o + 11).replace(/\0.*$/, ''), tam: buf[o + 16] });
    }
    const regs = [];
    for (let i = 0; i < n; i++) {
        let o = tamCab + i * tamReg;
        if (buf[o] === 0x2a) continue;   // registro apagado
        o += 1;
        const r = {};
        for (const c of campos) { r[c.nome] = buf.toString(codificacao, o, o + c.tam).trim(); o += c.tam; }
        regs.push(r);
    }
    return regs;
}

// Nome próprio: "DÁRIO SAADI" → "Dário Saadi"; "DR. ANDRÉ JÚNIOR" → "Dr. André Júnior"
const MINUSCULAS = new Set(['da', 'de', 'do', 'das', 'dos', 'e', 'di', 'du', 'del']);
function nomeProprio(texto) {
    return String(texto || '').toLowerCase().split(/(\s+)/).map((p, i) => {
        if (/^\s+$/.test(p) || p === '') return p;
        if (i > 0 && MINUSCULAS.has(p)) return p;
        return p.split('-').map(s => s.charAt(0).toUpperCase() + s.slice(1)).join('-');
    }).join('').replace(/\b(\w)'(\w)/g, (m, a, b) => a + "'" + b.toUpperCase());
}

// Grava o .sql. As linhas vão como JSON dentro de $cc$...$cc$ (sem risco de aspas).
function gravarSql(nomeArquivo, comentario, chamada) {
    fs.mkdirSync(SAIDA, { recursive: true });
    const destino = path.join(SAIDA, nomeArquivo);
    const conteudo = `-- ${comentario.split('\n').join('\n-- ')}\n-- Gerado em ${new Date().toISOString()}\n` +
                     `-- Cole no SQL Editor do Supabase e clique em Run.\n\n${chamada}\n`;
    fs.writeFileSync(destino, conteudo, 'utf8');
    return destino;
}

function jsonSql(dados) {
    const j = JSON.stringify(dados);
    if (j.includes('$cc$')) throw new Error('dados contêm o delimitador $cc$');
    return `$cc$${j}$cc$::jsonb`;
}
function textoSql(t) { return t == null ? 'null' : `'${String(t).replace(/'/g, "''")}'`; }

module.exports = { baixar, baixarOk, dataDoCabecalho, lerZip, lerCsv, lerDbf, nomeProprio, gravarSql, jsonSql, textoSql, SAIDA };
