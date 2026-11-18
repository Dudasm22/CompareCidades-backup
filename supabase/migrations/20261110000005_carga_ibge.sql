-- =====================================================================
-- CompareCidades · Migration 5/5 · CARGA IBGE
-- Cria a função carregar_ibge(), que busca na API pública do IBGE:
--   - os 27 estados
--   - os ~5.570 municípios (código, meso, micro, regiões imediata/intermediária)
--   - população e área do Censo 2022 (tabela 4714)
-- e publica os 5 indicadores de origem 'ibge' em valores.
--
-- Esta migration NÃO executa a carga. Depois de colar, rode:
--   set statement_timeout = '5min';
--   select public.carregar_ibge();
-- Pode rodar de novo quando quiser: atualiza sem duplicar.
-- =====================================================================

create extension if not exists http with schema extensions;

create or replace function public.carregar_ibge(p_incluir_censo boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status      integer;
  v_content     text;
  v_json        jsonb;
  v_estados     integer := 0;
  v_municipios  integer := 0;
  v_censo       integer := 0;
  v_valores     integer := 0;
  v_erro_censo  text;
begin
  -- pelo SQL Editor (sem usuário) ou por admin logado
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;

  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '180');

  -- 1. Estados ----------------------------------------------------------
  select status, content into v_status, v_content
    from extensions.http_get('https://servicodados.ibge.gov.br/api/v1/localidades/estados');
  if v_status <> 200 then
    raise exception 'IBGE (estados) respondeu HTTP %', v_status;
  end if;
  v_json := v_content::jsonb;

  insert into public.estados (id, sigla, nome, regiao)
  select (e ->> 'id')::smallint, e ->> 'sigla', e ->> 'nome', e #>> '{regiao,nome}'
    from jsonb_array_elements(v_json) e
  on conflict (id) do update
     set sigla = excluded.sigla, nome = excluded.nome, regiao = excluded.regiao;
  get diagnostics v_estados = row_count;

  -- 2. Municípios -------------------------------------------------------
  select status, content into v_status, v_content
    from extensions.http_get('https://servicodados.ibge.gov.br/api/v1/localidades/municipios');
  if v_status <> 200 then
    raise exception 'IBGE (municípios) respondeu HTTP %', v_status;
  end if;
  v_json := v_content::jsonb;

  insert into public.municipios
    (id, estado_id, nome, mesorregiao, microrregiao, regiao_imediata, regiao_intermediaria)
  select (m ->> 'id')::integer,
         coalesce(m #>> '{microrregiao,mesorregiao,UF,id}',
                  m #>> '{regiao-imediata,regiao-intermediaria,UF,id}')::smallint,
         m ->> 'nome',
         m #>> '{microrregiao,mesorregiao,nome}',
         m #>> '{microrregiao,nome}',
         m #>> '{regiao-imediata,nome}',
         m #>> '{regiao-imediata,regiao-intermediaria,nome}'
    from jsonb_array_elements(v_json) m
  on conflict (id) do update
     set estado_id            = excluded.estado_id,
         nome                 = excluded.nome,
         mesorregiao          = excluded.mesorregiao,
         microrregiao         = excluded.microrregiao,
         regiao_imediata      = excluded.regiao_imediata,
         regiao_intermediaria = excluded.regiao_intermediaria;
  get diagnostics v_municipios = row_count;

  -- 3. Censo 2022: população (var. 93) e área (var. 6318) ----------------
  -- Se falhar, a carga de estados/municípios continua valendo.
  if p_incluir_censo then
    begin
      select status, content into v_status, v_content
        from extensions.http_get(
          'https://servicodados.ibge.gov.br/api/v3/agregados/4714/periodos/2022/variaveis/93%7C6318?localidades=N6%5Ball%5D');
      if v_status <> 200 then
        raise exception 'IBGE (censo) respondeu HTTP %', v_status;
      end if;
      v_json := v_content::jsonb;

      with s as (
        select v ->> 'id'                         as variavel,
               (sr #>> '{localidade,id}')::integer as municipio_id,
               sr #>> '{serie,2022}'               as valor
          from jsonb_array_elements(v_json) v
          cross join lateral jsonb_array_elements(v -> 'resultados') r
          cross join lateral jsonb_array_elements(r -> 'series') sr
      ), p as (
        select municipio_id,
               max(case when variavel = '93'   and valor ~ '^[0-9]+(\.[0-9]+)?$' then valor::numeric end) as populacao,
               max(case when variavel = '6318' and valor ~ '^[0-9]+(\.[0-9]+)?$' then valor::numeric end) as area
          from s group by municipio_id
      )
      update public.municipios m
         set populacao = p.populacao::bigint,
             area_km2  = p.area
        from p
       where m.id = p.municipio_id
         and (m.populacao is distinct from p.populacao::bigint or m.area_km2 is distinct from p.area);
      get diagnostics v_censo = row_count;
    exception when others then
      v_erro_censo := sqlerrm;
    end;
  end if;

  -- 4. Publica os indicadores de origem IBGE em valores ------------------
  insert into public.valores as val
    (municipio_id, indicador_id, valor_num, valor_texto, valor_exibicao,
     fonte_nome, fonte_url, data_referencia, status, coletado_em)
  select m.id, i.id,
         case i.chave
           when 'codigo_ibge' then m.id::numeric
           when 'hab'         then m.populacao::numeric
           when 'area'        then m.area_km2
         end,
         case i.chave
           when 'meso'  then m.mesorregiao
           when 'micro' then m.microrregiao
         end,
         case i.chave
           when 'codigo_ibge' then m.id::text
           when 'meso'        then m.mesorregiao
           when 'micro'       then m.microrregiao
           when 'hab'         then translate(to_char(m.populacao, 'FM999,999,999'), ',', '.')
           when 'area'        then translate(to_char(m.area_km2, 'FM999,999,990.00'), ',.', '.,') || ' km²'
         end,
         i.fonte_sugerida,
         case when i.chave in ('hab', 'area')
              then 'https://sidra.ibge.gov.br/tabela/4714'
              else 'https://servicodados.ibge.gov.br/api/docs/localidades' end,
         case when i.chave in ('hab', 'area')
              then date '2022-07-31'
              else (now() at time zone 'America/Sao_Paulo')::date end,
         'publicado',
         now()
    from public.municipios m
   cross join public.indicadores i
   where i.origem = 'ibge' and i.ativo
     and case i.chave
           when 'hab'   then m.populacao   is not null
           when 'area'  then m.area_km2    is not null
           when 'meso'  then m.mesorregiao is not null
           when 'micro' then m.microrregiao is not null
           else true
         end
  on conflict (municipio_id, indicador_id) do update
     set valor_num       = excluded.valor_num,
         valor_texto     = excluded.valor_texto,
         valor_exibicao  = excluded.valor_exibicao,
         fonte_nome      = excluded.fonte_nome,
         fonte_url       = excluded.fonte_url,
         data_referencia = excluded.data_referencia,
         status          = 'publicado',
         coletado_em     = excluded.coletado_em
   where val.valor_exibicao is distinct from excluded.valor_exibicao
      or val.status <> 'publicado';
  get diagnostics v_valores = row_count;

  return jsonb_build_object(
    'estados',            v_estados,
    'municipios',         v_municipios,
    'censo_atualizados',  v_censo,
    'valores_ibge',       v_valores,
    'erro_censo',         v_erro_censo
  );
end;
$$;

revoke execute on function public.carregar_ibge(boolean) from public, anon, authenticated;
grant  execute on function public.carregar_ibge(boolean) to service_role;
