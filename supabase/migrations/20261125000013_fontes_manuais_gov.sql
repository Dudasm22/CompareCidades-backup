-- =====================================================================
-- CompareCidades · Migration 13 · Fontes do gov.br passam a ser MANUAIS
--
-- Os servidores do Tesouro (tesourotransparente.gov.br) e do gov.br (SINISA, ANP)
-- cortam a conexão vinda do GitHub Actions (servidores nos EUA): ECONNRESET mesmo
-- com novas tentativas. Essas 3 fontes saem do workflow e rodam no computador:
--   node scripts/cargas-manuais.js  →  colar supabase/cargas/cargas_manuais.sql no SQL Editor
-- Pode rodar de novo sem duplicar nada.
-- =====================================================================

update public.fontes_dados
   set modo       = 'manual',
       frequencia = case id
                      when 'tesouro_capag'    then 'manual — ~3x por ano (o Tesouro atualiza a CAPAG em fev, jun e set/nov)'
                      when 'sinisa_esgoto'    then 'manual — 1x por ano (SINISA publica em dezembro)'
                      when 'anp_combustiveis' then 'manual — todo mês (a ANP publica o mês anterior)'
                    end,
       como_rodar = 'No computador: node scripts/cargas-manuais.js e colar supabase/cargas/cargas_manuais.sql no SQL Editor '
                    || '(o gov.br bloqueia o GitHub Actions)'
 where id in ('tesouro_capag', 'sinisa_esgoto', 'anp_combustiveis');
