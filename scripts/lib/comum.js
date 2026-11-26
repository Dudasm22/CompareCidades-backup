// Utilitários dos scripts de carga (Node 18+, sem dependências externas).
// Cada script baixa a fonte oficial, processa e GERA um .sql em supabase/cargas/
// para colar no SQL Editor do Supabase. Nenhum script acessa o banco nem usa chaves.
'use strict';
const fs    = require('fs');
const path  = require('path');
const https = require('https');
const zlib  = require('zlib');

const http  = require('http');
const tls   = require('tls');

const RAIZ   = path.resolve(__dirname, '..', '..');
const SAIDA  = path.join(RAIZ, 'supabase', 'cargas');

// Certificados intermediários que alguns servidores do governo não enviam
// (ex.: download.inep.gov.br, cadeia RNP ICPEdu → GlobalSign Root R46). São públicos.
const DIR_CERTS = path.join(__dirname, '..', 'certs');
const CAS = [...tls.rootCertificates,
    ...(fs.existsSync(DIR_CERTS) ? fs.readdirSync(DIR_CERTS).filter(f => f.endsWith('.pem'))
        .map(f => fs.readFileSync(path.join(DIR_CERTS, f), 'utf8')) : [])];
const AGENTE = new https.Agent({ ca: CAS, keepAlive: false });

// Cabeçalhos de navegador: alguns portais (gov.br) recusam clientes "desconhecidos".
const CAB_NAVEGADOR = {
    'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 CompareCidades-carga/1.0',
    'Accept': '*/*', 'Accept-Language': 'pt-BR,pt;q=0.9'
};

// GET com redirecionamento; devolve { status, headers, corpo: Buffer }
// opções: metodo, cabecalhos (extra), intervalo [ini, fim] (HTTP Range, bytes inclusive),
//         envio (corpo do POST: string ou Buffer)
function baixar(url, { metodo = 'GET', limite = 5, cabecalhos = {}, intervalo = null, envio = null } = {}) {
    return new Promise((resolve, reject) => {
        const u = new URL(url);
        const headers = { ...CAB_NAVEGADOR, ...cabecalhos };
        if (intervalo) headers.Range = `bytes=${intervalo[0]}-${intervalo[1] ?? ''}`;
        if (envio != null) headers['Content-Length'] = Buffer.byteLength(envio);
        const mod = u.protocol === 'http:' ? http : https;
        const req = mod.request(url, { method: metodo, headers, ...(mod === https ? { agent: AGENTE } : {}) }, res => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && limite > 0) {
                res.resume();
                return resolve(baixar(new URL(res.headers.location, url).toString(), { metodo, limite: limite - 1, cabecalhos, intervalo }));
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
        req.end(envio ?? undefined);
    });
}

// Falhas de rede passageiras que valem nova tentativa. Olha o código e a mensagem
// (no Node 20+, "connect ECONNREFUSED" pode vir num AggregateError com mensagem vazia).
const ERROS_REDE = /ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|EPIPE|socket hang up|tempo esgotado/i;
function falhaDeRede(e) {
    const partes = [e && e.code, e && e.message, ...((e && e.errors) || []).map(x => `${x.code} ${x.message}`)];
    return ERROS_REDE.test(partes.filter(Boolean).join(' '));
}
// Espera entre as tentativas: 5 s, 15 s, 30 s (4 tentativas no total)
const ESPERAS_MS = [5000, 15000, 30000];
const descricaoErro = e => [e && e.code, e && e.message].filter(Boolean).join(' ') || String(e);

async function comNovasTentativas(url, acao) {
    for (let tentativa = 0; ; tentativa++) {
        try { return await acao(); }
        catch (e) {
            if (tentativa >= ESPERAS_MS.length || !falhaDeRede(e)) {
                if (!e.message) e.message = descricaoErro(e);
                if (falhaDeRede(e)) e.message = `${descricaoErro(e)} em ${url} (depois de ${tentativa + 1} tentativas)`;
                throw e;
            }
            console.warn(`  rede: ${descricaoErro(e)} em ${url} — nova tentativa em ${ESPERAS_MS[tentativa] / 1000} s`);
            await new Promise(ok => setTimeout(ok, ESPERAS_MS[tentativa]));
        }
    }
}

// Como baixar(), mas com novas tentativas em falha de rede; devolve a resposta com qualquer status
// (para quem precisa tratar 404 como "não existe", ex.: procurar a edição mais recente).
const baixarTentando = (url, opcoes = {}) => comNovasTentativas(url, () => baixar(url, opcoes));

async function baixarOk(url, opcoes = {}) {
    const r = await comNovasTentativas(url, () => baixar(url, opcoes));
    const esperado = opcoes.intervalo ? 206 : 200;
    verificarBloqueio(r, url);
    if (r.status !== esperado) throw new Error(`HTTP ${r.status} em ${url}`);
    return r;
}

// Firewalls de portais do governo respondem "200 OK" com uma página HTML de bloqueio
// (ex.: INEP "Request Rejected" quando há muitos downloads seguidos). Vira erro claro.
function verificarBloqueio(r, url) {
    const tipo = String(r.headers['content-type'] || '');
    if (/text\/html/i.test(tipo) && r.corpo && /Request Rejected|Access Denied|requested URL was rejected/i.test(r.corpo.toString('latin1', 0, 2000))) {
        throw new Error(`o servidor recusou o download (firewall/bloqueio temporário por excesso de acessos) em ${url}. Tente de novo mais tarde.`);
    }
}

// O arquivo existe? (HEAD, com novas tentativas se a conexão cair)
async function existe(url) {
    // GET de 1 byte em vez de HEAD: assim dá para ver se veio o arquivo ou uma página de bloqueio
    const r = await comNovasTentativas(url, () => baixar(url, { intervalo: [0, 0] }));
    verificarBloqueio(r, url);
    return (r.status === 206 || r.status === 200) && !/text\/html/i.test(String(r.headers['content-type'] || ''));
}

// Zip remoto grande: lê só o diretório central (fim do arquivo) e depois baixa
// apenas os arquivos internos pedidos, com HTTP Range. Devolve Map nome → { tamanho, baixar() → Buffer }.
async function zipRemoto(url) {
    // tamanho total: "Content-Range: bytes 0-0/TOTAL" (alguns servidores não mandam Content-Length no HEAD)
    const cab = await baixarOk(url, { intervalo: [0, 0] });
    const total = Number(((cab.headers['content-range'] || '').match(/\/(\d+)$/) || [])[1]);
    if (!total) throw new Error('o servidor não aceita download por intervalo (Range): ' + url);
    const ini = Math.max(0, total - 1024 * 1024);
    let fimArq = (await baixarOk(url, { intervalo: [ini, total - 1] })).corpo;
    // monta um "zip falso" só com o fim: os deslocamentos do diretório central são absolutos
    const ler = () => {
        let fim = -1;
        for (let i = fimArq.length - 22; i >= 0; i--) if (fimArq.readUInt32LE(i) === 0x06054b50) { fim = i; break; }
        if (fim < 0) throw new Error('zip remoto: fim do diretório não encontrado');
        let n = fimArq.readUInt16LE(fim + 10), p = fimArq.readUInt32LE(fim + 16);
        if ((n === 0xffff || p === 0xffffffff) && fimArq.readUInt32LE(fim - 20) === 0x07064b50) {
            const f64 = Number(fimArq.readBigUInt64LE(fim - 20 + 8)) - ini;
            n = Number(fimArq.readBigUInt64LE(f64 + 32)); p = Number(fimArq.readBigUInt64LE(f64 + 48));
        }
        return { n, p: p - ini };
    };
    const { n, p: p0 } = ler();
    if (p0 < 0) throw new Error('zip remoto: diretório central maior que 1 MB');
    const itens = new Map();
    let p = p0;
    for (let k = 0; k < n; k++) {
        const metodo = fimArq.readUInt16LE(p + 10);
        let tamComp = fimArq.readUInt32LE(p + 20), tamOrig = fimArq.readUInt32LE(p + 24);
        const tn = fimArq.readUInt16LE(p + 28), te = fimArq.readUInt16LE(p + 30), tc = fimArq.readUInt16LE(p + 32);
        let local = fimArq.readUInt32LE(p + 42);
        const nome = fimArq.toString('utf8', p + 46, p + 46 + tn);
        if (tamComp === 0xffffffff || tamOrig === 0xffffffff || local === 0xffffffff) {
            for (let e = p + 46 + tn; e + 4 <= p + 46 + tn + te;) {
                const id = fimArq.readUInt16LE(e), tam = fimArq.readUInt16LE(e + 2);
                if (id === 1) {
                    let q = e + 4;
                    if (tamOrig === 0xffffffff) { tamOrig = Number(fimArq.readBigUInt64LE(q)); q += 8; }
                    if (tamComp === 0xffffffff) { tamComp = Number(fimArq.readBigUInt64LE(q)); q += 8; }
                    if (local === 0xffffffff) { local = Number(fimArq.readBigUInt64LE(q)); }
                }
                e += 4 + tam;
            }
        }
        itens.set(nome, {
            tamanho: tamOrig,
            async baixar() {
                const h = (await baixarOk(url, { intervalo: [local, local + 29] })).corpo;
                const inicio = local + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
                const dados = tamComp ? (await baixarOk(url, { intervalo: [inicio, inicio + tamComp - 1] })).corpo : Buffer.alloc(0);
                if (metodo === 0) return dados;
                if (metodo === 8) return zlib.inflateRawSync(dados);
                throw new Error(`método de compressão ${metodo} não suportado (${nome})`);
            }
        });
        p += 46 + tn + te + tc;
    }
    return itens;
}

// Percorre um Buffer de texto grande linha a linha (sem criar uma string gigante)
function linhasDoBuffer(buf, cb, codificacao = 'utf8') {
    const dec = new (require('string_decoder').StringDecoder)(codificacao);
    let resto = '';
    for (let i = 0; i < buf.length; i += 1 << 20) {
        const partes = (resto + dec.write(buf.subarray(i, i + (1 << 20)))).split(/\r?\n/);
        resto = partes.pop();
        for (const l of partes) cb(l);
    }
    const f = resto + dec.end();
    if (f) cb(f);
}

// Modo offline (teste): node scripts/x.js --arquivo caminho/do/arquivo → usa o arquivo local
function argArquivo() {
    const i = process.argv.indexOf('--arquivo');
    return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
}

// Nome normalizado para casar municípios por nome + UF (sem acento, minúsculas, sem pontuação)
function normalizarNome(t) {
    return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
        .replace(/[''`´]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

// Lista oficial de municípios do IBGE → { id, nome, uf } e um índice "uf|nome normalizado" → id
let _municipios = null;
async function municipiosIbge() {
    if (_municipios) return _municipios;
    const r = await baixarOk('https://servicodados.ibge.gov.br/api/v1/localidades/municipios');
    const lista = JSON.parse(r.corpo.toString('utf8')).map(m => ({
        id: m.id, nome: m.nome,
        uf: (m.microrregiao ? m.microrregiao.mesorregiao.UF.sigla : m['regiao-imediata']['regiao-intermediaria'].UF.sigla)
    }));
    const indice = new Map(lista.map(m => [m.uf + '|' + normalizarNome(m.nome), m.id]));
    _municipios = { lista, indice, porId: new Map(lista.map(m => [m.id, m])) };
    return _municipios;
}

// Nomes por extenso das UFs (algumas fontes trazem "São Paulo" em vez de "SP")
const UF_POR_NOME = Object.fromEntries(Object.entries({
    AC: 'Acre', AL: 'Alagoas', AP: 'Amapá', AM: 'Amazonas', BA: 'Bahia', CE: 'Ceará', DF: 'Distrito Federal',
    ES: 'Espírito Santo', GO: 'Goiás', MA: 'Maranhão', MT: 'Mato Grosso', MS: 'Mato Grosso do Sul', MG: 'Minas Gerais',
    PA: 'Pará', PB: 'Paraíba', PR: 'Paraná', PE: 'Pernambuco', PI: 'Piauí', RJ: 'Rio de Janeiro', RN: 'Rio Grande do Norte',
    RS: 'Rio Grande do Sul', RO: 'Rondônia', RR: 'Roraima', SC: 'Santa Catarina', SP: 'São Paulo', SE: 'Sergipe', TO: 'Tocantins'
}).map(([s, n]) => [normalizarNome(n), s]));
function siglaUf(t) {
    const s = String(t || '').trim();
    return /^[A-Za-z]{2}$/.test(s) ? s.toUpperCase() : (UF_POR_NOME[normalizarNome(s)] || null);
}

// Data (AAAA-MM-DD) do cabeçalho Last-Modified
function dataDoCabecalho(headers) {
    const d = headers['last-modified'] ? new Date(headers['last-modified']) : null;
    return d && !isNaN(d) ? d.toISOString().slice(0, 10) : null;
}

// Lê um .zip (com ZIP64). Devolve Map nome → função que extrai o conteúdo (Buffer).
// Cada função também tem .linhas(cb, codificacao): percorre um arquivo de texto grande
// linha a linha, descompactando aos poucos (para CSVs de centenas de MB).
function lerZip(buf) {
    let fim = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { fim = i; break; }
    }
    if (fim < 0) throw new Error('zip inválido: diretório central não encontrado');
    let total = buf.readUInt16LE(fim + 10);
    let p = buf.readUInt32LE(fim + 16);
    // ZIP64: o registro de fim tem 0xFFFF/0xFFFFFFFF e o verdadeiro fica no "zip64 end of central directory"
    if ((total === 0xffff || p === 0xffffffff) && fim >= 20 && buf.readUInt32LE(fim - 20) === 0x07064b50) {
        const fim64 = Number(buf.readBigUInt64LE(fim - 20 + 8));
        if (buf.readUInt32LE(fim64) !== 0x06064b50) throw new Error('zip64 inválido');
        total = Number(buf.readBigUInt64LE(fim64 + 32));
        p = Number(buf.readBigUInt64LE(fim64 + 48));
    }
    const arquivos = new Map();
    for (let k = 0; k < total; k++) {
        if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip inválido: entrada corrompida');
        const metodo   = buf.readUInt16LE(p + 10);
        let tamComp    = buf.readUInt32LE(p + 20);
        let tamOrig    = buf.readUInt32LE(p + 24);
        const tamNome  = buf.readUInt16LE(p + 28);
        const tamExtra = buf.readUInt16LE(p + 30);
        const tamCom   = buf.readUInt16LE(p + 32);
        let local      = buf.readUInt32LE(p + 42);
        const nome     = buf.toString('utf8', p + 46, p + 46 + tamNome);
        if (tamComp === 0xffffffff || tamOrig === 0xffffffff || local === 0xffffffff) {
            // campo extra 0x0001 traz, nesta ordem, só os valores que estouraram 32 bits
            let e = p + 46 + tamNome;
            const fimExtra = e + tamExtra;
            while (e + 4 <= fimExtra) {
                const id = buf.readUInt16LE(e), tam = buf.readUInt16LE(e + 2);
                if (id === 0x0001) {
                    let q = e + 4;
                    if (tamOrig === 0xffffffff) { tamOrig = Number(buf.readBigUInt64LE(q)); q += 8; }
                    if (tamComp === 0xffffffff) { tamComp = Number(buf.readBigUInt64LE(q)); q += 8; }
                    if (local === 0xffffffff)   { local = Number(buf.readBigUInt64LE(q)); q += 8; }
                }
                e += 4 + tam;
            }
        }
        const bruto = () => {
            const ini = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
            return buf.subarray(ini, ini + tamComp);
        };
        const extrair = () => {
            if (metodo === 0) return bruto();
            if (metodo === 8) return zlib.inflateRawSync(bruto());
            throw new Error(`método de compressão ${metodo} não suportado (${nome})`);
        };
        extrair.tamanho = tamOrig;
        extrair.linhas = (cb, codificacao = 'utf8') => new Promise((resolve, reject) => {
            if (metodo !== 0 && metodo !== 8) return reject(new Error(`método ${metodo} não suportado (${nome})`));
            const dec = new (require('string_decoder').StringDecoder)(codificacao);
            let resto = '';
            const tratar = pedaco => {
                const partes = (resto + dec.write(pedaco)).split(/\r?\n/);
                resto = partes.pop();
                for (const l of partes) cb(l);
            };
            const terminar = () => { const f = resto + dec.end(); if (f) cb(f); resolve(); };
            if (metodo === 0) {
                const dados = bruto();
                for (let i = 0; i < dados.length; i += 1 << 20) tratar(dados.subarray(i, i + (1 << 20)));
                return terminar();
            }
            const z = zlib.createInflateRaw();
            z.on('data', tratar); z.on('end', terminar); z.on('error', reject);
            const dados = bruto();
            for (let i = 0; i < dados.length; i += 1 << 20) z.write(dados.subarray(i, i + (1 << 20)));
            z.end();
        });
        arquivos.set(nome, extrair);
        p += 46 + tamNome + tamExtra + tamCom;
    }
    return arquivos;
}

// Lê um .xlsx (zip de XML) → { nomeDaAba: [[célula, ...], ...] }.
// Células vêm como texto (números em formato JS, sem a formatação do Excel).
function lerXlsx(buf, abasDesejadas = null) {
    const z = lerZip(buf);
    const txt = nome => { const f = z.get(nome); return f ? f().toString('utf8') : ''; };
    const desfazer = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
                           .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n))
                           .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
    const compart = [];
    for (const si of txt('xl/sharedStrings.xml').match(/<si>[\s\S]*?<\/si>/g) || []) {
        compart.push(desfazer((si.match(/<t[^>]*>[\s\S]*?<\/t>/g) || []).map(t => t.replace(/<[^>]+>/g, '')).join('')));
    }
    const rels = {};
    for (const r of txt('xl/_rels/workbook.xml.rels').match(/<Relationship [^>]*>/g) || []) {
        const id = (r.match(/Id="([^"]+)"/) || [])[1], alvo = (r.match(/Target="([^"]+)"/) || [])[1];
        if (id && alvo) rels[id] = alvo.replace(/^\/?xl\//, '').replace(/^\//, '');
    }
    const col = ref => { let n = 0; for (const c of ref.replace(/\d+/g, '')) n = n * 26 + c.charCodeAt(0) - 64; return n - 1; };
    const abas = {};
    for (const s of txt('xl/workbook.xml').match(/<sheet [^>]*>/g) || []) {
        const nome = desfazer((s.match(/name="([^"]+)"/) || [])[1] || '');
        const rid = (s.match(/r:id="([^"]+)"/) || [])[1];
        if (abasDesejadas && !(typeof abasDesejadas === 'function' ? abasDesejadas(nome) : abasDesejadas.includes(nome))) continue;
        const xml = txt('xl/' + rels[rid]);
        const linhas = [];
        for (const row of xml.match(/<row[^>]*>[\s\S]*?<\/row>|<row[^>]*\/>/g) || []) {
            const idx = +((row.match(/<row[^>]* r="(\d+)"/) || [])[1] || linhas.length + 1) - 1;
            const cel = [];
            for (const c of row.match(/<c [^>]*\/>|<c [^>]*>[\s\S]*?<\/c>/g) || []) {
                const ref = (c.match(/ r="([A-Z]+\d+)"/) || [])[1];
                const tipo = (c.match(/ t="([^"]+)"/) || [])[1];
                let v = (c.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
                if (tipo === 's' && v != null) v = compart[+v];
                else if (tipo === 'inlineStr') v = desfazer(((c.match(/<is>([\s\S]*?)<\/is>/) || [])[1] || '').replace(/<[^>]+>/g, ''));
                else if (v != null) v = desfazer(v);
                cel[ref ? col(ref) : cel.length] = v ?? '';
            }
            linhas[idx] = Array.from(cel, x => x ?? '');
        }
        abas[nome] = Array.from(linhas, x => x || []);
    }
    return abas;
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

module.exports = { argArquivo, baixar, baixarTentando, baixarOk, existe, zipRemoto, linhasDoBuffer, dataDoCabecalho, lerZip, lerXlsx, linhaCsv, lerCsv, lerDbf,
    nomeProprio, normalizarNome, municipiosIbge, siglaUf, gravarSql, jsonSql, textoSql, SAIDA };
