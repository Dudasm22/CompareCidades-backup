-- =====================================================================
-- CompareCidades · Migration 2/5 · SEGURANÇA
-- - Visitante (anon) só lê o que o site mostra.
-- - Admin (tabela admins) edita tudo.
-- - A Edge Function de coleta usa a service_role, que ignora RLS.
-- - Bucket "banners" para upload de imagem.
-- - Realtime em valores (campos "coletando…" se preenchem sozinhos).
-- =====================================================================

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins a where a.user_id = auth.uid());
$$;

-- ---------------------------------------------------------------------
-- RLS em todas as tabelas
-- ---------------------------------------------------------------------
alter table public.estados        enable row level security;
alter table public.municipios     enable row level security;
alter table public.grupos         enable row level security;
alter table public.indicadores    enable row level security;
alter table public.valores        enable row level security;
alter table public.historico      enable row level security;
alter table public.execucoes      enable row level security;
alter table public.fila_coleta    enable row level security;
alter table public.configuracoes  enable row level security;
alter table public.banners        enable row level security;
alter table public.eventos_uso    enable row level security;
alter table public.admins         enable row level security;

-- ---------------------------------------------------------------------
-- Tabelas que o site lê: leitura pública + escrita só admin
-- ---------------------------------------------------------------------
create policy estados_leitura on public.estados for select to anon, authenticated using (true);
create policy estados_admin_ins on public.estados for insert to authenticated with check ((select public.is_admin()));
create policy estados_admin_upd on public.estados for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy estados_admin_del on public.estados for delete to authenticated using ((select public.is_admin()));

create policy municipios_leitura on public.municipios for select to anon, authenticated using (true);
create policy municipios_admin_ins on public.municipios for insert to authenticated with check ((select public.is_admin()));
create policy municipios_admin_upd on public.municipios for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy municipios_admin_del on public.municipios for delete to authenticated using ((select public.is_admin()));

-- visitante vê só indicadores ativos; admin vê todos
create policy indicadores_leitura on public.indicadores for select to anon, authenticated
  using (ativo or (select public.is_admin()));
create policy indicadores_admin_ins on public.indicadores for insert to authenticated with check ((select public.is_admin()));
create policy indicadores_admin_upd on public.indicadores for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy indicadores_admin_del on public.indicadores for delete to authenticated using ((select public.is_admin()));

create policy valores_leitura on public.valores for select to anon, authenticated using (true);
create policy valores_admin_ins on public.valores for insert to authenticated with check ((select public.is_admin()));
create policy valores_admin_upd on public.valores for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy valores_admin_del on public.valores for delete to authenticated using ((select public.is_admin()));

-- visitante vê só banners ativos e dentro do período; admin vê todos
create policy banners_leitura on public.banners for select to anon, authenticated
  using (
    (ativo and (inicio is null or inicio <= now()) and (fim is null or fim >= now()))
    or (select public.is_admin())
  );
create policy banners_admin_ins on public.banners for insert to authenticated with check ((select public.is_admin()));
create policy banners_admin_upd on public.banners for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy banners_admin_del on public.banners for delete to authenticated using ((select public.is_admin()));

-- ---------------------------------------------------------------------
-- Tabelas internas: só admin
-- (eventos_uso é gravado pelas funções registrar_acesso / registrar_pesquisa)
-- ---------------------------------------------------------------------
create policy grupos_admin        on public.grupos        for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy historico_admin     on public.historico     for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy execucoes_admin     on public.execucoes     for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy fila_coleta_admin   on public.fila_coleta   for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy configuracoes_admin on public.configuracoes for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy eventos_uso_admin   on public.eventos_uso   for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy admins_admin        on public.admins        for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- ---------------------------------------------------------------------
-- Storage: bucket público "banners" (leitura via URL pública, upload só admin)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('banners', 'banners', true, 2097152,               -- 2 MB
        array['image/png','image/jpeg','image/webp','image/gif'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy banners_storage_admin_sel on storage.objects for select to authenticated
  using (bucket_id = 'banners' and (select public.is_admin()));
create policy banners_storage_admin_ins on storage.objects for insert to authenticated
  with check (bucket_id = 'banners' and (select public.is_admin()));
create policy banners_storage_admin_upd on storage.objects for update to authenticated
  using (bucket_id = 'banners' and (select public.is_admin()))
  with check (bucket_id = 'banners' and (select public.is_admin()));
create policy banners_storage_admin_del on storage.objects for delete to authenticated
  using (bucket_id = 'banners' and (select public.is_admin()));

-- ---------------------------------------------------------------------
-- Realtime: valores (site), fila_coleta e execucoes (painel admin).
-- O Realtime respeita o RLS: visitante só recebe mudanças de valores.
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['valores','fila_coleta','execucoes'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
