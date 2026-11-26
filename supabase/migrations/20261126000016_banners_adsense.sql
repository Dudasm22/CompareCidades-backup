-- =====================================================================
-- CompareCidades · Migration 16 · Banners no banco + Google AdSense
--
-- Cada espaço de banner (topo, esq, dir, rod) pode ter os dois:
--   1. Anúncio direto (imagem + link): tem prioridade enquanto estiver ativo e dentro
--      do período (inicio/fim).
--   2. Google AdSense (adsense_slot = data-ad-slot do bloco): aparece quando o direto
--      estiver desligado, vencido ou sem imagem.
-- O ID de editor do AdSense (ca-pub-…) é um só para o site: configuracoes.adsense.
-- Antes, o painel gravava os banners só no navegador do admin (localStorage); agora
-- grava aqui e todos os visitantes veem.
-- Pode rodar de novo sem duplicar nada.
-- =====================================================================

alter table public.banners
  add column if not exists adsense_slot text;

alter table public.banners drop constraint if exists banners_adsense_slot_formato;
alter table public.banners add constraint banners_adsense_slot_formato
  check (adsense_slot is null or adsense_slot ~ '^[0-9]{6,20}$');

alter table public.banners drop constraint if exists banners_imagem_url_formato;
alter table public.banners add constraint banners_imagem_url_formato
  check (imagem_url is null or imagem_url ~* '^https?://');

-- uma linha por espaço (todas desligadas até o admin salvar)
insert into public.banners (posicao, ativo) values ('topo', false), ('esq', false), ('dir', false), ('rod', false)
on conflict (posicao) do nothing;

-- ID de editor do AdSense (vazio até a conta ser aprovada)
insert into public.configuracoes (chave, valor, descricao) values
  ('adsense', '{"cliente": null}'::jsonb,
   'Google AdSense: "cliente" = ID de editor (ca-pub-0000000000000000). Vazio = AdSense desligado no site.')
on conflict (chave) do nothing;

-- Visitante: lê o anúncio direto ativo e no período, ou o espaço que tem AdSense
drop policy if exists banners_leitura on public.banners;
create policy banners_leitura on public.banners for select to anon, authenticated
  using (
    (ativo and (inicio is null or inicio <= now()) and (fim is null or fim >= now()))
    or adsense_slot is not null
    or (select public.is_admin())
  );

-- O site (visitante) lê só estas chaves; o resto continua só admin.
drop policy if exists configuracoes_leitura_publica on public.configuracoes;
create policy configuracoes_leitura_publica on public.configuracoes
  for select to anon, authenticated
  using (chave in ('parametros_calculo', 'coleta_ia_ativa', 'adsense'));
