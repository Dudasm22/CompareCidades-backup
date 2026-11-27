-- =====================================================================
-- Testes dos padrões da coleta (migration 18). Rodar SÓ num banco de TESTE.
-- Parte 1: padrões aplicados, salvar como admin, voltar ao padrão, não-admin barrado.
-- (o teste "rodar a migration 2 vezes sem sobrescrever o admin" fica no roteiro:
--  ele altera um grupo, roda a migration de novo e confere — veja o fim deste arquivo)
-- =====================================================================
\set ON_ERROR_STOP 1
set client_min_messages = notice;

create or replace function pg_temp.afirmar(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FALHOU: %', msg; end if;
end $$;

-- o Supabase já dá estes grants às tabelas do schema public; o banco local de teste não
grant select, insert, update, delete on all tables in schema public to anon, authenticated;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@teste'), ('00000000-0000-0000-0000-0000000000b2', 'visitante@teste')
on conflict do nothing;
insert into public.admins (user_id, nome) values ('00000000-0000-0000-0000-0000000000a1', 'Admin teste') on conflict do nothing;

-- 1. padrões de fábrica aplicados
do $$
begin
  perform pg_temp.afirmar((select intervalo_dias from public.grupos where chave = 'mensal') = 90, 'mensal = 90');
  perform pg_temp.afirmar((select intervalo_dias from public.grupos where chave = 'custo_anual') = 365, 'custo_anual = 365');
  perform pg_temp.afirmar((select intervalo_dias from public.grupos where chave = 'anual') = 365, 'anual = 365');
  perform pg_temp.afirmar((select count(*) from public.grupos where chave in ('fixo', 'eventual') and intervalo_dias is null) = 2, 'fixo e eventual null');
  perform pg_temp.afirmar((select valor #>> '{grupos,mensal,idade_minima_sob_demanda_dias}' from public.configuracoes where chave = 'padroes_coleta') = '90', 'padrão idade mensal');
  raise notice 'ok: padrões de fábrica aplicados';
end $$;

-- 2. admin altera e salva pelo mesmo caminho do painel (RLS), e o valor persiste
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
do $$
declare n int;
begin
  update public.grupos set intervalo_dias = 45 where chave = 'mensal';
  get diagnostics n = row_count;
  perform pg_temp.afirmar(n = 1, 'admin salva o grupo');
  update public.configuracoes
     set valor = jsonb_set(valor, '{idade_minima_sob_demanda_dias,mensal}', '20') || '{"pesquisas_para_ativar": 7, "morna_dias": 99}'
   where chave = 'temperatura';
  get diagnostics n = row_count;
  perform pg_temp.afirmar(n = 1, 'admin salva a temperatura');
end $$;
-- "recarregar o painel": nova leitura
do $$
begin
  perform pg_temp.afirmar((select intervalo_dias from public.grupos where chave = 'mensal') = 45, 'valor persiste (45)');
  perform pg_temp.afirmar((select (valor ->> 'pesquisas_para_ativar')::int from public.configuracoes where chave = 'temperatura') = 7, 'temperatura persiste (7)');
  raise notice 'ok: admin altera, salva e o valor persiste';
end $$;

-- 3. voltar ao padrão
do $$
declare t jsonb;
begin
  perform public.restaurar_padrao_grupo((select id from public.grupos where chave = 'mensal'));
  perform pg_temp.afirmar((select intervalo_dias from public.grupos where chave = 'mensal') = 90, 'grupo volta a 90');
  select valor into t from public.configuracoes where chave = 'temperatura';
  perform pg_temp.afirmar((t #>> '{idade_minima_sob_demanda_dias,mensal}')::int = 90, 'idade mínima volta a 90');
  perform pg_temp.afirmar((t #>> '{idade_minima_sob_demanda_dias,anual}')::int = 365, 'idade dos outros grupos intacta');
  perform pg_temp.afirmar((t ->> 'pesquisas_para_ativar')::int = 7, 'grupo não mexe na temperatura');

  perform public.restaurar_padrao_temperatura();
  select valor into t from public.configuracoes where chave = 'temperatura';
  perform pg_temp.afirmar((t ->> 'pesquisas_para_ativar')::int = 3 and (t ->> 'morna_dias')::int = 180, 'temperatura volta ao padrão');
  perform pg_temp.afirmar((t #>> '{idade_minima_sob_demanda_dias,mensal}')::int = 90, 'temperatura não apaga idades');

  perform public.restaurar_padrao_grupo((select id from public.grupos where chave = 'fixo'));
  perform pg_temp.afirmar((select intervalo_dias from public.grupos where chave = 'fixo') is null, 'fixo volta a null');
  raise notice 'ok: voltar ao padrão (grupo e temperatura)';
end $$;

-- 4. quem não é admin não salva
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b2', false);
do $$
declare n int;
begin
  update public.grupos set intervalo_dias = 7 where chave = 'mensal';
  get diagnostics n = row_count;
  perform pg_temp.afirmar(n = 0, 'não-admin não altera grupos');
  update public.configuracoes set valor = valor || '{"ativa_dias": 1}' where chave = 'temperatura';
  get diagnostics n = row_count;
  perform pg_temp.afirmar(n = 0, 'não-admin não altera configurações');
  begin
    perform public.restaurar_padrao_grupo(5::smallint);
    perform pg_temp.afirmar(false, 'não-admin não restaura grupo');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.restaurar_padrao_temperatura();
    perform pg_temp.afirmar(false, 'não-admin não restaura temperatura');
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok: não-admin não consegue salvar nem restaurar';
end $$;
reset role;
set role anon;
do $$
begin
  begin
    perform public.restaurar_padrao_temperatura();
    raise exception 'FALHOU: visitante executou restaurar_padrao_temperatura';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok: visitante sem acesso';
end $$;
reset role;

-- deixa o mensal "ajustado pelo admin" para o roteiro rodar a migration 18 de novo e conferir
update public.grupos set intervalo_dias = 45 where chave = 'mensal';
select 'PARTE 1 PASSOU' as resultado;
