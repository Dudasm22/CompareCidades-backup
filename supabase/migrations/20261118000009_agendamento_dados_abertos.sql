-- =====================================================================
-- CompareCidades · Migration 9 · AGENDAMENTO MENSAL (pg_cron)
-- Dia 5 de cada mês, de madrugada no horário de Brasília (UTC−3):
--   02:00 BRT (05:00 UTC) → carregar_ibge()          (localidades + Censo)
--   02:30 BRT (05:30 UTC) → carregar_dados_abertos() (população, área, idade, distâncias)
-- Cada carga descobre sozinha o período mais recente e só grava se houver novidade.
--
-- Se o pg_cron não estiver ativo e esta migration não conseguir ativá-lo,
-- ela só avisa (NOTICE). Ative em Database → Extensions → pg_cron e rode de novo.
-- Pode rodar de novo sem duplicar os agendamentos.
-- =====================================================================

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    begin
      create extension pg_cron with schema pg_catalog;
    exception when others then
      raise notice 'pg_cron não está ativo (%). Ative em Database → Extensions → pg_cron e rode esta migration de novo.', sqlerrm;
      return;
    end;
  end if;

  perform cron.unschedule(j.jobid)
     from cron.job j
    where j.jobname in ('cc-carregar-ibge', 'cc-dados-abertos');

  perform cron.schedule('cc-carregar-ibge', '0 5 5 * *',
    $job$ set statement_timeout = '15min'; select public.carregar_ibge(true, 'agendada'); $job$);

  perform cron.schedule('cc-dados-abertos', '30 5 5 * *',
    $job$ set statement_timeout = '15min'; select public.carregar_dados_abertos('agendada'); $job$);

  raise notice 'Agendado: cc-carregar-ibge (dia 5, 02:00 BRT) e cc-dados-abertos (dia 5, 02:30 BRT).';
end;
$$;
