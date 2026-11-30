-- =====================================================================
-- Testes da migration 19 (habilitar/desabilitar espaço de banner). Só em banco de TESTE.
-- =====================================================================
\set ON_ERROR_STOP 1
set client_min_messages = notice;

create or replace function pg_temp.afirmar(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FALHOU: %', msg; end if;
end $$;

grant select, insert, update, delete on all tables in schema public to anon, authenticated;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a1', 'admin@teste')
on conflict do nothing;
insert into public.admins (user_id, nome) values ('00000000-0000-0000-0000-0000000000a1', 'Admin teste') on conflict do nothing;

-- 1. padrão: todos os espaços habilitados
do $$ begin
  perform pg_temp.afirmar((select count(*) from public.banners where exibir) = 4, '4 espaços habilitados por padrão');
  raise notice 'ok: padrão habilitado';
end $$;

-- 2. admin desabilita o esquerdo (mesmo caminho do painel)
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
do $$ declare n int; begin
  update public.banners set exibir = false where posicao = 'esq';
  get diagnostics n = row_count;
  perform pg_temp.afirmar(n = 1, 'admin desabilita');
  raise notice 'ok: admin desabilita';
end $$;
reset role;

-- 3. visitante vê que o esquerdo está desabilitado (para esconder) e não vê os outros vazios
set role anon;
select set_config('request.jwt.claim.sub', '', false);
do $$ declare n int; begin
  perform pg_temp.afirmar((select exibir from public.banners where posicao = 'esq') = false, 'visitante lê o espaço desabilitado');
  perform pg_temp.afirmar((select count(*) from public.banners) = 1, 'espaços vazios e habilitados continuam invisíveis ao visitante');
  update public.banners set exibir = true where posicao = 'esq';
  get diagnostics n = row_count;
  perform pg_temp.afirmar(n = 0, 'visitante não altera');
  raise notice 'ok: visitante lê, não altera';
end $$;
reset role;

-- 4. rodar a migration de novo não muda o que o admin escolheu
alter table public.banners add column if not exists exibir boolean not null default true;
do $$ begin
  perform pg_temp.afirmar((select exibir from public.banners where posicao = 'esq') = false, 'reexecução mantém desabilitado');
  raise notice 'ok: reexecução segura';
end $$;
select 'BANNERS_EXIBIR PASSOU' as resultado;
