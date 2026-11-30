-- =====================================================================
-- CompareCidades · Migration 19 · Habilitar / desabilitar cada espaço de banner
--
-- banners.exibir: false = o espaço some do site (nem anúncio direto, nem AdSense,
-- nem demonstração). As configurações do espaço continuam guardadas.
-- O visitante precisa ler as linhas desabilitadas para saber que deve esconder o espaço.
-- Pode rodar de novo sem duplicar nada.
-- =====================================================================

alter table public.banners
  add column if not exists exibir boolean not null default true;

drop policy if exists banners_leitura on public.banners;
create policy banners_leitura on public.banners for select to anon, authenticated
  using (
    (ativo and (inicio is null or inicio <= now()) and (fim is null or fim >= now()))
    or adsense_slot is not null
    or not exibir
    or (select public.is_admin())
  );
