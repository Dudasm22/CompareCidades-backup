-- =====================================================================
-- CompareCidades · Migration 15 · Corrige dois nomes de indicadores de Educação
--   "Ensino Média"       → "Ensino Médio"
--   "Engenharia Mecania" → "Engenharia Mecânica"
-- Só troca o texto do nome (chaves e valores não mudam). Pode rodar de novo.
-- =====================================================================

update public.indicadores set nome = 'Escola (Primeiro Ano do Ensino Médio)'
 where chave = 'eMedio' and nome is distinct from 'Escola (Primeiro Ano do Ensino Médio)';

update public.indicadores set nome = 'Faculdade (Engenharia Mecânica)'
 where chave = 'fEng' and nome is distinct from 'Faculdade (Engenharia Mecânica)';
