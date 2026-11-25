-- =====================================================================
-- CompareCidades · Migration 14 · Fontes do gov.br pelo runner no seu computador
--
-- Tesouro CAPAG, SINISA e ANP voltam a ser automáticas: o workflow do GitHub
-- ("Cargas de dados abertos", dia 6) gera os .sql no SEU computador (runner
-- self-hosted, IP do Brasil — o gov.br corta conexões vindas do GitHub nos EUA)
-- e aplica no banco a partir do GitHub. Plano B, se o computador estiver desligado:
--   node scripts/cargas-manuais.js  →  colar supabase/cargas/cargas_manuais.sql no SQL Editor
-- Substitui o que a migration 13 gravou. Pode rodar de novo sem duplicar nada.
-- =====================================================================

update public.fontes_dados
   set modo       = 'automatica',
       frequencia = 'mensal (GitHub Actions dia 6, gerado no seu computador — runner self-hosted)',
       como_rodar = 'Automático todo dia 6 se o computador estiver ligado. Para rodar agora: GitHub → Actions → '
                    || '"Cargas de dados abertos" → Run workflow. Sem o computador: node scripts/cargas-manuais.js '
                    || 'e colar supabase/cargas/cargas_manuais.sql no SQL Editor.'
 where id in ('tesouro_capag', 'sinisa_esgoto', 'anp_combustiveis');
