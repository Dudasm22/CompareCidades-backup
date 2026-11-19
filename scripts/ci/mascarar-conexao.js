// Uso só no GitHub Actions: pede ao GitHub para mascarar no log as partes da
// URL de conexão (host, usuário, senha). Não imprime nada além dos comandos
// ::add-mask::, que o GitHub consome e não mostra.
'use strict';

const bruta = process.env.SUPABASE_DB_URL || '';
let u;
try { u = new URL(bruta); } catch {
    console.log('::error::SUPABASE_DB_URL não é uma URI válida (esperado postgresql://usuario:senha@host:porta/postgres).');
    process.exit(1);
}
if (!/^postgres(ql)?:$/.test(u.protocol)) {
    const dica = /^https?:$/.test(u.protocol)
        ? ' Parece a URL do projeto (https://...supabase.co), que é a do site. Use a do banco: Supabase → Connect → Session pooler.'
        : '';
    console.log('::error::SUPABASE_DB_URL deve começar com postgresql://.' + dica);
    process.exit(1);
}
const partes = new Set([u.hostname, u.username, decodeURIComponent(u.username), u.password, decodeURIComponent(u.password)]);
for (const p of partes) if (p && p.length >= 4) console.log(`::add-mask::${p}`);
if (/\[YOUR-PASSWORD\]/i.test(bruta) || /YOUR-PASSWORD/i.test(decodeURIComponent(u.password))) {
    console.log('::error::Troque [YOUR-PASSWORD] pela senha do banco no secret SUPABASE_DB_URL.');
    process.exit(1);
}
// A conexão direta (db.<ref>.supabase.co) só tem IPv6, e o GitHub Actions não tem IPv6.
if (/^db\.[a-z0-9]+\.supabase\.co$/i.test(u.hostname)) {
    console.log('::error::SUPABASE_DB_URL usa a conexão DIRETA (host db.<projeto>.supabase.co), que só funciona por IPv6 — o GitHub não tem IPv6. ' +
                'Use a do Session pooler: Supabase → Connect → Direct → Connection method: Session pooler. ' +
                'O host deve terminar em pooler.supabase.com e o usuário deve ser postgres.<projeto>.');
    process.exit(1);
}
if (/pooler\.supabase\.com$/i.test(u.hostname) && !/^postgres\.[a-z0-9]+$/i.test(decodeURIComponent(u.username))) {
    console.log('::error::No Session pooler o usuário deve ser postgres.<projeto> (com o código do projeto), não só "postgres".');
    process.exit(1);
}
if (/pooler\.supabase\.com$/i.test(u.hostname) && u.port === '6543') {
    console.log('::warning::Porta 6543 é o Transaction pooler. Prefira o Session pooler (porta 5432).');
}
console.log('Conexão configurada (dados mascarados).');
