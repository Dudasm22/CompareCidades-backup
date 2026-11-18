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
    console.log('::error::SUPABASE_DB_URL deve começar com postgresql://');
    process.exit(1);
}
const partes = new Set([u.hostname, u.username, decodeURIComponent(u.username), u.password, decodeURIComponent(u.password)]);
for (const p of partes) if (p && p.length >= 4) console.log(`::add-mask::${p}`);
if (/\[YOUR-PASSWORD\]/i.test(bruta) || /YOUR-PASSWORD/i.test(decodeURIComponent(u.password))) {
    console.log('::error::Troque [YOUR-PASSWORD] pela senha do banco no secret SUPABASE_DB_URL.');
    process.exit(1);
}
console.log('Conexão configurada (dados mascarados).');
