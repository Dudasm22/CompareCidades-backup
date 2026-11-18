-- =====================================================================
-- CompareCidades — Migration 10: cargas de arquivo automatizadas (GitHub Actions)
--
-- As 3 fontes que dependem de arquivo grande (IBGE sedes, Anatel DDD, TSE
-- prefeitos) passam a rodar sozinhas todo dia 6 pelo GitHub Actions
-- (.github/workflows/dados-abertos.yml), que gera os .sql e aplica com psql.
--
-- Também: as funções de importação passam a registrar a ORIGEM certa em
-- `execucoes`. O workflow abre a sessão com `set cc.origem = 'agendada'`
-- (agendamento) ou 'manual' (botão "Run workflow"); sem a variável — colando
-- no SQL Editor — continua 'manual'.
--
-- Pode rodar de novo sem duplicar nada.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Painel: as 3 fontes viram automáticas
-- ---------------------------------------------------------------------
update public.fontes_dados
   set modo       = 'automatica',
       frequencia = 'mensal (GitHub Actions, dia 6)',
       como_rodar = case id
         when 'ibge_sedes'    then 'Automático todo dia 6. Para rodar agora: GitHub → Actions → "Cargas de dados abertos" → Run workflow. (Alternativa: node scripts/ibge-sedes.js e colar supabase/cargas/ibge_sedes.sql no SQL Editor.)'
         when 'anatel_ddd'    then 'Automático todo dia 6. Para rodar agora: GitHub → Actions → "Cargas de dados abertos" → Run workflow. (Alternativa: node scripts/anatel-ddd.js e colar supabase/cargas/anatel_ddd.sql no SQL Editor.)'
         when 'tse_prefeitos' then 'Automático todo dia 6. Para rodar agora: GitHub → Actions → "Cargas de dados abertos" → Run workflow. (Alternativa: node scripts/tse-prefeitos.js e colar supabase/cargas/tse_prefeitos.sql no SQL Editor.)'
       end
 where id in ('ibge_sedes', 'anatel_ddd', 'tse_prefeitos');

-- ---------------------------------------------------------------------
-- 2. Origem da execução vinda da sessão (cc.origem)
-- ---------------------------------------------------------------------
create or replace function public.origem_sessao()
returns text
language sql
stable
set search_path = ''
as $$
  select case when current_setting('cc.origem', true) in ('agendada', 'manual', 'sob_demanda')
              then current_setting('cc.origem', true)
              else 'manual' end
$$;

create or replace function public.importar_valores_fonte(p_fonte text, p_periodo text, p_fonte_nome text,
                                                         p_fonte_url text, p_linhas jsonb, p_modo text default 'periodo')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_exec bigint := public.fonte_iniciar(p_fonte, public.origem_sessao());
begin
  begin
    return public.fonte_finalizar(v_exec, p_fonte, 'sucesso', p_periodo,
             public.gravar_valores_fonte(v_exec, p_fonte_nome, p_fonte_url, p_linhas, p_modo)
             || jsonb_build_object('linhas_arquivo', jsonb_array_length(p_linhas)), null);
  exception when others then
    return public.fonte_finalizar(v_exec, p_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- p_linhas: [{ m: municipio_id, lat, lon, cap: true se capital }]
create or replace function public.importar_sedes(p_periodo text, p_data date, p_url text, p_linhas jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_fonte  constant text := 'ibge_sedes';
  v_origem text   := public.origem_sessao();
  v_exec   bigint := public.fonte_iniciar(c_fonte, v_origem);
  v_n      integer;
  v_sedes  jsonb;
begin
  begin
    update public.municipios m
       set latitude  = x.lat,
           longitude = x.lon,
           capital   = coalesce(x.cap, false)
      from jsonb_to_recordset(p_linhas) as x(m integer, lat double precision, lon double precision, cap boolean)
     where m.id = x.m
       and (m.latitude is distinct from x.lat or m.longitude is distinct from x.lon
            or m.capital is distinct from coalesce(x.cap, false));
    get diagnostics v_n = row_count;

    update public.fontes_dados set url = coalesce(p_url, url) where id = c_fonte;

    v_sedes := public.fonte_finalizar(v_exec, c_fonte, 'sucesso', p_periodo,
                 jsonb_build_object('consultados', jsonb_array_length(p_linhas), 'alterados', v_n, 'municipios', v_n,
                                    'data_arquivo', p_data,
                                    'capitais', (select count(*) from public.municipios where capital),
                                    'sem_coordenada', (select count(*) from public.municipios where latitude is null)), null);
  exception when others then
    return jsonb_build_array(public.fonte_finalizar(v_exec, c_fonte, 'erro', null, '{}'::jsonb, sqlerrm));
  end;
  -- recalcula as distâncias na hora (só se o período das coordenadas mudou)
  return jsonb_build_array(v_sedes, public.carga_distancias(v_origem, false));
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Permissões (iguais às da migration 8): visitante não executa
-- ---------------------------------------------------------------------
revoke execute on function
  public.origem_sessao(),
  public.importar_valores_fonte(text, text, text, text, jsonb, text),
  public.importar_sedes(text, date, text, jsonb)
from public, anon, authenticated;
