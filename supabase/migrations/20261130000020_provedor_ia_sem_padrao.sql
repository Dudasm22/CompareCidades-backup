-- =====================================================================
-- CompareCidades · Migration 20 · Provedor de IA começa sem escolha
--
-- A migration 17 gravava "claude_web_search" + "claude-haiku-5-5" como padrão em
-- configuracoes.coleta_ia. A busca e o modelo são escolha do admin: ficam vazios até
-- ele escolher no painel (cartão Provedor de IA), e a coleta não roda sem eles.
-- Só apaga se a IA nunca rodou de verdade (nenhuma execução com provedor) — se já
-- houve coleta, a escolha em uso é mantida.
-- Pode rodar de novo sem efeito colateral.
-- =====================================================================

update public.configuracoes
   set valor = valor - 'busca' - 'modelo'
 where chave = 'coleta_ia'
   and not exists (select 1 from public.execucoes where provedor_busca is not null);
