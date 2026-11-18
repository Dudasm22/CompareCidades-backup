-- =====================================================================
-- CompareCidades · Migration 8 · DADOS ABERTOS — CARGAS
--
-- Fontes automáticas (rodam no banco via extensão http):
--   carga_ibge_populacao ...... IBGE tabela 6579 (estimativa anual), reserva Censo 2022
--   carga_ibge_area ........... IBGE Cidades, indicador 29167 (área territorial anual)
--   carga_ibge_idade_mediana .. IBGE tabela 9515 (Censo, idade mediana)
--   carga_distancias .......... capital mais próxima, km e 3 cidades mais próximas,
--                               em linha reta, a partir das coordenadas das sedes
--   carregar_dados_abertos() .. roda todas acima e devolve um resumo por fonte
--   carregar_ibge() ........... (redefinida) estados, municípios, código, meso, micro
--
-- Fontes manuais (script em scripts/ gera um .sql que chama):
--   importar_sedes(...) ........... coordenadas das sedes (IBGE Localidades)
--   importar_valores_fonte(...) ... DDD (Anatel) e prefeitos (TSE)
--
-- Regras de toda carga:
--   - descobre o período mais recente publicado; se for o mesmo já carregado,
--     não baixa nem grava nada e registra 'sem_novidade';
--   - só grava um valor se o período (data_referencia) for mais novo que o do
--     banco, ou se o conteúdo mudou no mesmo período (correção da fonte);
--   - todo valor gravado vai com fonte_nome, fonte_url e data_referencia, e o
--     valor anterior vai para public.historico;
--   - cada rodada fica em public.execucoes (fonte, municípios, erro, custo 0)
--     e atualiza public.fontes_dados.
-- Pode rodar de novo sem duplicar nada.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Utilitários
-- ---------------------------------------------------------------------
create or replace function public.fmt_numero_br(n numeric, casas integer default 0)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when n is null then null else
    translate(to_char(round(n, casas),
              'FM999,999,999,999,990' || case when casas > 0 then '.' || repeat('0', casas) else '' end),
              ',.', '.,')
  end
$$;

-- Distância em linha reta (haversine), em km.
-- Sem "set search_path" de propósito: assim o Postgres embute a fórmula na consulta
-- (≈7× mais rápido no cálculo das distâncias). Só usa funções de pg_catalog, qualificadas.
create or replace function public.distancia_km(lat1 double precision, lon1 double precision,
                                               lat2 double precision, lon2 double precision)
returns double precision
language sql
immutable
parallel safe
as $$
  select 2 * 6371.0088 * pg_catalog.asin(least(1, pg_catalog.sqrt(
           pg_catalog.power(pg_catalog.sin(pg_catalog.radians(lat2 - lat1) / 2), 2)
         + pg_catalog.cos(pg_catalog.radians(lat1)) * pg_catalog.cos(pg_catalog.radians(lat2))
           * pg_catalog.power(pg_catalog.sin(pg_catalog.radians(lon2 - lon1) / 2), 2))))
$$;

create or replace function public.http_json(p_url text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status  integer;
  v_content text;
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '180');
  select status, content into v_status, v_content from extensions.http_get(p_url);
  if v_status is distinct from 200 then
    raise exception 'HTTP % em %', v_status, p_url;
  end if;
  return v_content::jsonb;
end;
$$;

create or replace function public.somar_resumos(a jsonb, b jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'consultados', coalesce((a ->> 'consultados')::int, 0) + coalesce((b ->> 'consultados')::int, 0),
    'alterados',   coalesce((a ->> 'alterados')::int, 0)   + coalesce((b ->> 'alterados')::int, 0),
    'municipios',  coalesce((a ->> 'municipios')::int, 0)  + coalesce((b ->> 'municipios')::int, 0))
$$;

-- ---------------------------------------------------------------------
-- Execução de uma fonte: abre o registro em execucoes / fecha e atualiza fontes_dados
-- ---------------------------------------------------------------------
create or replace function public.fonte_iniciar(p_fonte text, p_origem text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare v_id bigint;
begin
  if p_origem not in ('agendada', 'manual', 'sob_demanda') then
    raise exception 'origem inválida: %', p_origem;
  end if;
  insert into public.execucoes (origem, status, fonte, custo_usd)
  values (p_origem, 'rodando', p_fonte, 0)
  returning id into v_id;
  update public.fontes_dados set ultima_verificacao = now() where id = p_fonte;
  return v_id;
end;
$$;

create or replace function public.fonte_finalizar(p_execucao bigint, p_fonte text, p_status text,
                                                  p_periodo text, p_resumo jsonb, p_erro text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_res    jsonb   := coalesce(p_resumo, '{}'::jsonb);
  v_alt    integer := coalesce((v_res ->> 'alterados')::int, 0);
  v_status text    := case when p_status = 'sucesso' and v_alt = 0 then 'sem_novidade' else p_status end;
begin
  update public.execucoes
     set status             = v_status,
         fim                = now(),
         municipios         = coalesce((v_res ->> 'municipios')::int, 0),
         campos_consultados = coalesce((v_res ->> 'consultados')::int, 0),
         campos_alterados   = v_alt,
         custo_usd          = 0,
         erro               = p_erro
   where id = p_execucao;

  update public.fontes_dados
     set ultimo_status      = v_status,
         ultimo_resumo      = v_res || jsonb_build_object('periodo', p_periodo, 'erro', p_erro, 'execucao_id', p_execucao),
         ultimo_periodo     = case when v_status <> 'erro' and p_periodo is not null then p_periodo else ultimo_periodo end,
         ultima_atualizacao = case when v_alt > 0 then now() else ultima_atualizacao end
   where id = p_fonte;

  return jsonb_build_object('fonte', p_fonte, 'status', v_status, 'periodo', p_periodo,
                            'municipios', coalesce((v_res ->> 'municipios')::int, 0),
                            'alterados', v_alt, 'erro', p_erro);
end;
$$;

-- ---------------------------------------------------------------------
-- Grava um lote de valores com a regra de período + histórico
-- p_linhas: [{ m: municipio_id, c: chave_indicador, n: número, t: texto,
--              e: exibição, r: 'AAAA-MM-DD', fn: fonte_nome?, u: fonte_url? }]
-- p_modo: 'periodo'  → grava se a data_referencia for mais nova, ou se o
--                      conteúdo mudou na mesma data (correção)
--         'conteudo' → grava só se o conteúdo mudou (fontes sem período)
-- ---------------------------------------------------------------------
create or replace function public.gravar_valores_fonte(p_execucao bigint, p_fonte_nome text, p_fonte_url text,
                                                       p_linhas jsonb, p_modo text default 'periodo')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cons integer;
  v_alt  integer;
  v_mun  integer;
begin
  if p_modo not in ('periodo', 'conteudo') then
    raise exception 'modo inválido: %', p_modo;
  end if;

  with novos as (
    select distinct on (x.m, i.id)
           x.m as municipio_id, i.id as indicador_id,
           x.n as num, nullif(x.t, '') as txt, coalesce(nullif(x.e, ''), nullif(x.t, ''), x.n::text) as exib,
           x.r as ref,
           coalesce(nullif(x.fn, ''), p_fonte_nome) as fonte_nome,
           coalesce(nullif(x.u, ''),  p_fonte_url)  as fonte_url
      from jsonb_to_recordset(coalesce(p_linhas, '[]'::jsonb))
             as x(m integer, c text, n numeric, t text, e text, r date, fn text, u text)
      join public.indicadores i  on i.chave = x.c
      join public.municipios  mu on mu.id = x.m
     where x.n is not null or nullif(x.t, '') is not null or nullif(x.e, '') is not null
     order by x.m, i.id, x.r desc nulls last
  ),
  mudou as (
    select n.*, v.valor_num as a_num, v.valor_texto as a_txt, v.valor_exibicao as a_exib,
           (v.municipio_id is null) as novo
      from novos n
      left join public.valores v on v.municipio_id = n.municipio_id and v.indicador_id = n.indicador_id
     where v.municipio_id is null
        or v.status <> 'publicado'
        or (p_modo = 'periodo'
            and (n.ref > coalesce(v.data_referencia, '-infinity'::date)
                 or (n.ref is not distinct from v.data_referencia
                     and (n.num is distinct from v.valor_num or n.txt is distinct from v.valor_texto
                          or n.exib is distinct from v.valor_exibicao))))
        or (p_modo = 'conteudo'
            and (n.num is distinct from v.valor_num or n.txt is distinct from v.valor_texto
                 or n.exib is distinct from v.valor_exibicao))
  ),
  hist as (
    insert into public.historico
      (municipio_id, indicador_id, execucao_id,
       valor_anterior_num, valor_anterior_texto, valor_anterior_exibicao,
       valor_novo_num, valor_novo_texto, valor_novo_exibicao, variacao_pct,
       fonte_nome, fonte_url, data_referencia, status, motivo)
    select municipio_id, indicador_id, p_execucao,
           a_num, a_txt, a_exib,
           num, txt, exib,
           case when a_num is not null and a_num <> 0 and num is not null
                then greatest(least(round((num - a_num) / abs(a_num) * 100, 3), 9999999), -9999999) end,
           fonte_nome, fonte_url, ref, 'publicado',
           case when novo then 'primeira carga da fonte' else 'atualização da fonte' end
      from mudou
    returning 1
  ),
  gravados as (
    insert into public.valores as v
      (municipio_id, indicador_id, valor_num, valor_texto, valor_exibicao,
       fonte_nome, fonte_url, data_referencia, status, coletado_em, execucao_id)
    select municipio_id, indicador_id, num, txt, exib, fonte_nome, fonte_url, ref, 'publicado', now(), p_execucao
      from mudou
    on conflict (municipio_id, indicador_id) do update
       set valor_num       = excluded.valor_num,
           valor_texto     = excluded.valor_texto,
           valor_exibicao  = excluded.valor_exibicao,
           fonte_nome      = excluded.fonte_nome,
           fonte_url       = excluded.fonte_url,
           data_referencia = excluded.data_referencia,
           status          = 'publicado',
           coletado_em     = excluded.coletado_em,
           execucao_id     = excluded.execucao_id
    returning v.municipio_id
  )
  select (select count(*) from novos),
         (select count(*) from gravados),
         (select count(distinct municipio_id) from gravados)
    into v_cons, v_alt, v_mun;

  return jsonb_build_object('consultados', v_cons, 'alterados', v_alt, 'municipios', v_mun);
end;
$$;

-- ---------------------------------------------------------------------
-- IBGE — População estimada (tabela 6579, variável 9324)
-- Período mais recente via /periodos. Município sem estimativa usa o Censo 2022.
-- ---------------------------------------------------------------------
create or replace function public.carga_ibge_populacao(p_origem text default 'manual', p_forcar boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_fonte  constant text := 'ibge_populacao';
  v_exec   bigint := public.fonte_iniciar(c_fonte, p_origem);
  v_periodo text;
  v_json   jsonb;
  v_est    jsonb;
  v_censo  jsonb;
  v_r1     jsonb;
  v_r2     jsonb;
begin
  begin
    select max((p ->> 'id')::int)::text into v_periodo
      from jsonb_array_elements(public.http_json('https://servicodados.ibge.gov.br/api/v3/agregados/6579/periodos')) p;
    if v_periodo is null then raise exception 'IBGE 6579: nenhum período publicado'; end if;

    if not p_forcar and v_periodo = (select ultimo_periodo from public.fontes_dados where id = c_fonte) then
      return public.fonte_finalizar(v_exec, c_fonte, 'sem_novidade', v_periodo, '{}'::jsonb, null);
    end if;

    v_json := public.http_json(format(
      'https://servicodados.ibge.gov.br/api/v3/agregados/6579/periodos/%s/variaveis/9324?localidades=N6%%5Ball%%5D', v_periodo));

    select coalesce(jsonb_agg(jsonb_build_object(
             'm', x.mid, 'c', 'hab', 'n', x.valor,
             'e', public.fmt_numero_br(x.valor, 0), 'r', v_periodo || '-07-01')), '[]'::jsonb)
      into v_est
      from (select (sr #>> '{localidade,id}')::integer as mid,
                   case when (sr #>> array['serie', v_periodo]) ~ '^[0-9]+$'
                        then (sr #>> array['serie', v_periodo])::numeric end as valor
              from jsonb_array_elements(v_json) v
              cross join lateral jsonb_array_elements(v -> 'resultados') r
              cross join lateral jsonb_array_elements(r -> 'series') sr) x
     where x.valor is not null;

    v_r1 := public.gravar_valores_fonte(v_exec,
              'IBGE — Estimativas da População ' || v_periodo || ' (tabela 6579)',
              'https://sidra.ibge.gov.br/tabela/6579', v_est, 'periodo');

    -- Reserva: Censo 2022 (colunas preenchidas por carregar_ibge) para quem ficou sem estimativa
    select coalesce(jsonb_agg(jsonb_build_object(
             'm', m.id, 'c', 'hab', 'n', m.populacao,
             'e', public.fmt_numero_br(m.populacao, 0), 'r', '2022-07-31')), '[]'::jsonb)
      into v_censo
      from public.municipios m
     where m.populacao is not null
       and m.id not in (select (l ->> 'm')::integer from jsonb_array_elements(v_est) l);

    v_r2 := public.gravar_valores_fonte(v_exec, 'IBGE — Censo 2022 (tabela 4714)',
              'https://sidra.ibge.gov.br/tabela/4714', v_censo, 'periodo');

    return public.fonte_finalizar(v_exec, c_fonte, 'sucesso', v_periodo,
             public.somar_resumos(v_r1, v_r2)
             || jsonb_build_object('municipios_estimativa', jsonb_array_length(v_est),
                                   'municipios_censo', jsonb_array_length(v_censo)), null);
  exception when others then
    return public.fonte_finalizar(v_exec, c_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- IBGE Cidades — Área da unidade territorial (indicador 29167), série anual.
-- A API usa o código de 6 dígitos (sem o dígito verificador).
-- Usa o ano mais recente de cada município. Sem dado: Censo 2022.
-- ---------------------------------------------------------------------
create or replace function public.carga_ibge_area(p_origem text default 'manual', p_forcar boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_fonte  constant text := 'ibge_area';
  c_url    constant text := 'https://servicodados.ibge.gov.br/api/v1/pesquisas/indicadores/29167/resultados/N6';
  v_exec   bigint := public.fonte_iniciar(c_fonte, p_origem);
  v_json   jsonb;
  v_periodo text;
  v_ano    text;
  v_linhas jsonb;
  v_res    jsonb := '{}'::jsonb;
  v_n      integer := 0;
begin
  begin
    v_json := public.http_json(c_url);

    create temp table if not exists _cc_area (municipio_id integer primary key, ano text, area numeric) on commit drop;
    truncate _cc_area;
    insert into _cc_area (municipio_id, ano, area)
    select distinct on (m.id) m.id, y.key, y.value::numeric
      from jsonb_array_elements(v_json) ind
      cross join lateral jsonb_array_elements(ind -> 'res') l
      cross join lateral jsonb_each_text(l -> 'res') y
      join public.municipios m on m.id / 10 = (l ->> 'localidade')::integer
     where (l ->> 'localidade') ~ '^[0-9]{6}$'
       and y.value ~ '^[0-9]+(\.[0-9]+)?$'
     order by m.id, y.key desc;

    select max(ano) into v_periodo from _cc_area;
    if v_periodo is null then raise exception 'IBGE 29167: nenhum valor de área'; end if;

    if not p_forcar and v_periodo = (select ultimo_periodo from public.fontes_dados where id = c_fonte) then
      return public.fonte_finalizar(v_exec, c_fonte, 'sem_novidade', v_periodo, '{}'::jsonb, null);
    end if;

    for v_ano in select distinct ano from _cc_area order by 1 loop
      select coalesce(jsonb_agg(jsonb_build_object(
               'm', a.municipio_id, 'c', 'area', 'n', a.area,
               'e', public.fmt_numero_br(a.area, 2) || ' km²', 'r', v_ano || '-01-01')), '[]'::jsonb)
        into v_linhas
        from _cc_area a where a.ano = v_ano;
      v_n := v_n + jsonb_array_length(v_linhas);
      v_res := public.somar_resumos(v_res, public.gravar_valores_fonte(v_exec,
                 'IBGE — Área Territorial Brasileira ' || v_ano || ' (IBGE Cidades, indicador 29167)',
                 'https://cidades.ibge.gov.br', v_linhas, 'periodo'));
    end loop;

    -- Reserva: área do Censo 2022 para quem não veio na série anual
    select coalesce(jsonb_agg(jsonb_build_object(
             'm', m.id, 'c', 'area', 'n', m.area_km2,
             'e', public.fmt_numero_br(m.area_km2, 2) || ' km²', 'r', '2022-07-31')), '[]'::jsonb)
      into v_linhas
      from public.municipios m
     where m.area_km2 is not null and not exists (select 1 from _cc_area a where a.municipio_id = m.id);
    v_res := public.somar_resumos(v_res, public.gravar_valores_fonte(v_exec, 'IBGE — Censo 2022 (tabela 4714)',
               'https://sidra.ibge.gov.br/tabela/4714', v_linhas, 'periodo'));

    return public.fonte_finalizar(v_exec, c_fonte, 'sucesso', v_periodo,
             v_res || jsonb_build_object('municipios_serie_anual', v_n,
                                         'municipios_censo', jsonb_array_length(v_linhas)), null);
  exception when others then
    return public.fonte_finalizar(v_exec, c_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- IBGE — Idade mediana (tabela 9515, variável 10613), Censo Demográfico
-- ---------------------------------------------------------------------
create or replace function public.carga_ibge_idade_mediana(p_origem text default 'manual', p_forcar boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_fonte  constant text := 'ibge_idade_mediana';
  v_exec   bigint := public.fonte_iniciar(c_fonte, p_origem);
  v_periodo text;
  v_json   jsonb;
  v_linhas jsonb;
begin
  begin
    select max((p ->> 'id')::int)::text into v_periodo
      from jsonb_array_elements(public.http_json('https://servicodados.ibge.gov.br/api/v3/agregados/9515/periodos')) p;
    if v_periodo is null then raise exception 'IBGE 9515: nenhum período publicado'; end if;

    if not p_forcar and v_periodo = (select ultimo_periodo from public.fontes_dados where id = c_fonte) then
      return public.fonte_finalizar(v_exec, c_fonte, 'sem_novidade', v_periodo, '{}'::jsonb, null);
    end if;

    v_json := public.http_json(format(
      'https://servicodados.ibge.gov.br/api/v3/agregados/9515/periodos/%s/variaveis/10613?localidades=N6%%5Ball%%5D', v_periodo));

    select coalesce(jsonb_agg(jsonb_build_object(
             'm', x.mid, 'c', 'idade_media', 'n', x.valor,
             'e', public.fmt_numero_br(x.valor, case when x.valor = trunc(x.valor) then 0 else 1 end) || ' anos',
             'r', v_periodo || '-07-31')), '[]'::jsonb)
      into v_linhas
      from (select (sr #>> '{localidade,id}')::integer as mid,
                   case when (sr #>> array['serie', v_periodo]) ~ '^[0-9]+(\.[0-9]+)?$'
                        then (sr #>> array['serie', v_periodo])::numeric end as valor
              from jsonb_array_elements(v_json) v
              cross join lateral jsonb_array_elements(v -> 'resultados') r
              cross join lateral jsonb_array_elements(r -> 'series') sr) x
     where x.valor is not null;

    return public.fonte_finalizar(v_exec, c_fonte, 'sucesso', v_periodo,
             public.gravar_valores_fonte(v_exec,
               'IBGE — Censo ' || v_periodo || ', idade mediana (tabela 9515)',
               'https://sidra.ibge.gov.br/tabela/9515', v_linhas, 'periodo'), null);
  exception when others then
    return public.fonte_finalizar(v_exec, c_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- Distâncias em linha reta entre sedes (coordenadas IBGE Localidades)
--   capNome ............ capital (estadual ou federal) mais próxima
--   capKm .............. km até ela
--   cidades_proximas ... as 3 sedes municipais mais próximas
-- Recalcula só quando a carga das coordenadas (ibge_sedes) tem período novo.
-- ---------------------------------------------------------------------
create or replace function public.carga_distancias(p_origem text default 'manual', p_forcar boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_fonte  constant text := 'distancias';
  v_exec   bigint := public.fonte_iniciar(c_fonte, p_origem);
  v_periodo text;
  v_data   date;
  v_url    text;
  v_nome   text;
  v_linhas jsonb;
begin
  begin
    select f.ultimo_periodo, (f.ultimo_resumo ->> 'data_arquivo')::date, f.url
      into v_periodo, v_data, v_url
      from public.fontes_dados f where f.id = 'ibge_sedes';

    if v_periodo is null or not exists (select 1 from public.municipios where latitude is not null) then
      raise exception 'Coordenadas das sedes ainda não carregadas: rode node scripts/ibge-sedes.js e cole o .sql gerado';
    end if;
    if not exists (select 1 from public.municipios where capital and latitude is not null) then
      raise exception 'Nenhuma capital marcada nas coordenadas carregadas';
    end if;

    if not p_forcar and v_periodo = (select ultimo_periodo from public.fontes_dados where id = c_fonte) then
      return public.fonte_finalizar(v_exec, c_fonte, 'sem_novidade', v_periodo, '{}'::jsonb, null);
    end if;

    v_data := coalesce(v_data, (now() at time zone 'America/Sao_Paulo')::date);
    v_nome := 'Cálculo CompareCidades — distância em linha reta entre sedes (coordenadas IBGE Localidades ' || v_periodo || ')';

    with base as (
      select m.id, m.nome, e.sigla as uf, m.latitude as lat, m.longitude as lon
        from public.municipios m
        join public.estados e on e.id = m.estado_id
       where m.latitude is not null and m.longitude is not null
    ),
    cap as (
      select distinct on (b.id) b.id, c.nome as cap_nome, c.uf as cap_uf,
             public.distancia_km(b.lat, b.lon, c.lat, c.lon) as km
        from base b
        cross join (select bb.* from base bb join public.municipios mm on mm.id = bb.id and mm.capital) c
       order by b.id, public.distancia_km(b.lat, b.lon, c.lat, c.lon)
    ),
    -- primeiro procura numa caixa de ±1,5° de latitude (rápido, usa o índice de latitude)
    viz_caixa as (
      select b.id, count(*) as n,
             string_agg(case when t.uf = b.uf then t.nome else t.nome || '/' || t.uf end, ', ' order by t.km) as nomes
        from base b
        cross join lateral (
          select o.nome, eo.sigla as uf, public.distancia_km(b.lat, b.lon, o.latitude, o.longitude) as km
            from public.municipios o
            join public.estados eo on eo.id = o.estado_id
           where o.id <> b.id
             and o.latitude  between b.lat - 1.5 and b.lat + 1.5
             and o.longitude between b.lon - 2 and b.lon + 2
           order by 3
           limit 3) t
       group by b.id
    ),
    -- se a caixa tiver menos de 3 sedes (ex.: interior da Amazônia), procura em todo o país
    viz as (
      select b.id,
             coalesce(case when vc.n >= 3 then vc.nomes end, vt.nomes) as nomes
        from base b
        left join viz_caixa vc on vc.id = b.id
        left join lateral (
          select string_agg(case when t.uf = b.uf then t.nome else t.nome || '/' || t.uf end, ', ' order by t.km) as nomes
            from (select o.nome, eo.sigla as uf, public.distancia_km(b.lat, b.lon, o.latitude, o.longitude) as km
                    from public.municipios o
                    join public.estados eo on eo.id = o.estado_id
                   where (vc.n is null or vc.n < 3)
                     and o.id <> b.id and o.latitude is not null
                   order by 3
                   limit 3) t) vt on true
    )
    select coalesce(jsonb_agg(l), '[]'::jsonb) into v_linhas
      from (
        select jsonb_build_object('m', c.id, 'c', 'capNome', 't', c.cap_nome || ' / ' || c.cap_uf,
                                  'e', c.cap_nome || ' / ' || c.cap_uf, 'r', v_data) as l
          from cap c
        union all
        select jsonb_build_object('m', c.id, 'c', 'capKm', 'n', round(c.km::numeric),
                                  'e', public.fmt_numero_br(round(c.km::numeric), 0) || ' km (linha reta)', 'r', v_data)
          from cap c
        union all
        select jsonb_build_object('m', v.id, 'c', 'cidades_proximas', 't', v.nomes, 'e', v.nomes, 'r', v_data)
          from viz v where v.nomes is not null
      ) x;

    return public.fonte_finalizar(v_exec, c_fonte, 'sucesso', v_periodo,
             public.gravar_valores_fonte(v_exec, v_nome, v_url, v_linhas, 'periodo'), null);
  exception when others then
    return public.fonte_finalizar(v_exec, c_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- Carga geral das fontes automáticas
-- Ex.: select public.carregar_dados_abertos();            -- manual
--      select public.carregar_dados_abertos('manual', true); -- força recarregar
-- ---------------------------------------------------------------------
create or replace function public.carregar_dados_abertos(p_origem text default 'manual', p_forcar boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pop  jsonb;
  v_area jsonb;
  v_idad jsonb;
  v_dist jsonb;
begin
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;
  v_pop  := public.carga_ibge_populacao(p_origem, p_forcar);
  v_area := public.carga_ibge_area(p_origem, p_forcar);
  v_idad := public.carga_ibge_idade_mediana(p_origem, p_forcar);
  v_dist := public.carga_distancias(p_origem, p_forcar);
  return jsonb_build_object('quando', now(), 'fontes', jsonb_build_array(v_pop, v_area, v_idad, v_dist));
end;
$$;

-- ---------------------------------------------------------------------
-- carregar_ibge (redefinida): estados, municípios, código IBGE, meso, micro
-- e as colunas de Censo 2022 (população e área) usadas como reserva.
-- Habitantes e Tamanho passam a ser publicados por carregar_dados_abertos().
-- ---------------------------------------------------------------------
drop function if exists public.carregar_ibge(boolean);
drop function if exists public.carregar_ibge(boolean, text);

create function public.carregar_ibge(p_incluir_censo boolean default true, p_origem text default 'manual')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_fonte       constant text := 'ibge_localidades';
  v_exec        bigint;
  v_status      integer;
  v_content     text;
  v_json        jsonb;
  v_estados     integer := 0;
  v_municipios  integer := 0;
  v_censo       integer := 0;
  v_erro_censo  text;
  v_hoje        date := (now() at time zone 'America/Sao_Paulo')::date;
  v_linhas      jsonb;
  v_res         jsonb;
begin
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;
  v_exec := public.fonte_iniciar(c_fonte, p_origem);

  begin
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '180');

    -- 1. Estados
    select status, content into v_status, v_content
      from extensions.http_get('https://servicodados.ibge.gov.br/api/v1/localidades/estados');
    if v_status <> 200 then raise exception 'IBGE (estados) respondeu HTTP %', v_status; end if;
    v_json := v_content::jsonb;

    insert into public.estados (id, sigla, nome, regiao)
    select (e ->> 'id')::smallint, e ->> 'sigla', e ->> 'nome', e #>> '{regiao,nome}'
      from jsonb_array_elements(v_json) e
    on conflict (id) do update
       set sigla = excluded.sigla, nome = excluded.nome, regiao = excluded.regiao;
    get diagnostics v_estados = row_count;

    -- 2. Municípios
    select status, content into v_status, v_content
      from extensions.http_get('https://servicodados.ibge.gov.br/api/v1/localidades/municipios');
    if v_status <> 200 then raise exception 'IBGE (municípios) respondeu HTTP %', v_status; end if;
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
           regiao_intermediaria = excluded.regiao_intermediaria
     where (public.municipios.estado_id, public.municipios.nome, public.municipios.mesorregiao,
            public.municipios.microrregiao, public.municipios.regiao_imediata, public.municipios.regiao_intermediaria)
           is distinct from
           (excluded.estado_id, excluded.nome, excluded.mesorregiao,
            excluded.microrregiao, excluded.regiao_imediata, excluded.regiao_intermediaria);
    get diagnostics v_municipios = row_count;

    -- 3. Censo 2022 (população e área) — guardado em municipios como reserva
    if p_incluir_censo then
      begin
        select status, content into v_status, v_content
          from extensions.http_get(
            'https://servicodados.ibge.gov.br/api/v3/agregados/4714/periodos/2022/variaveis/93%7C6318?localidades=N6%5Ball%5D');
        if v_status <> 200 then raise exception 'IBGE (censo) respondeu HTTP %', v_status; end if;
        v_json := v_content::jsonb;

        with s as (
          select v ->> 'id' as variavel, (sr #>> '{localidade,id}')::integer as municipio_id, sr #>> '{serie,2022}' as valor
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
           set populacao = p.populacao::bigint, area_km2 = p.area
          from p
         where m.id = p.municipio_id
           and (m.populacao is distinct from p.populacao::bigint or m.area_km2 is distinct from p.area);
        get diagnostics v_censo = row_count;
      exception when others then
        v_erro_censo := sqlerrm;
      end;
    end if;

    -- 4. Código IBGE, meso e micro (sem período: grava só o que mudou)
    select coalesce(jsonb_agg(l), '[]'::jsonb) into v_linhas
      from (
        select jsonb_build_object('m', m.id, 'c', 'codigo_ibge', 'n', m.id, 'e', m.id::text, 'r', v_hoje) as l
          from public.municipios m
        union all
        select jsonb_build_object('m', m.id, 'c', 'meso', 't', m.mesorregiao, 'e', m.mesorregiao, 'r', v_hoje)
          from public.municipios m where m.mesorregiao is not null
        union all
        select jsonb_build_object('m', m.id, 'c', 'micro', 't', m.microrregiao, 'e', m.microrregiao, 'r', v_hoje)
          from public.municipios m where m.microrregiao is not null
      ) x;

    v_res := public.gravar_valores_fonte(v_exec, 'IBGE — API de Localidades',
               'https://servicodados.ibge.gov.br/api/docs/localidades', v_linhas, 'conteudo');

    -- municipios muda também quando o IBGE altera nomes ou regiões
    v_res := v_res || jsonb_build_object('alterados', (v_res ->> 'alterados')::int + v_municipios);

    return public.fonte_finalizar(v_exec, c_fonte, 'sucesso', v_hoje::text,
             v_res || jsonb_build_object('estados', v_estados, 'municipios_atualizados', v_municipios,
                                         'censo_atualizados', v_censo, 'erro_censo', v_erro_censo), null);
  exception when others then
    return public.fonte_finalizar(v_exec, c_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- Importação manual (o .sql gerado pelos scripts chama estas funções)
-- ---------------------------------------------------------------------
create or replace function public.importar_valores_fonte(p_fonte text, p_periodo text, p_fonte_nome text,
                                                         p_fonte_url text, p_linhas jsonb, p_modo text default 'periodo')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_exec bigint := public.fonte_iniciar(p_fonte, 'manual');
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
  c_fonte constant text := 'ibge_sedes';
  v_exec  bigint := public.fonte_iniciar(c_fonte, 'manual');
  v_n     integer;
  v_sedes jsonb;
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
  return jsonb_build_array(v_sedes, public.carga_distancias('manual', false));
end;
$$;

-- ---------------------------------------------------------------------
-- Permissões: só o banco (SQL Editor / pg_cron) e a service_role rodam cargas
-- ---------------------------------------------------------------------
revoke execute on function
  public.fmt_numero_br(numeric, integer),
  public.distancia_km(double precision, double precision, double precision, double precision),
  public.somar_resumos(jsonb, jsonb),
  public.http_json(text),
  public.fonte_iniciar(text, text),
  public.fonte_finalizar(bigint, text, text, text, jsonb, text),
  public.gravar_valores_fonte(bigint, text, text, jsonb, text),
  public.carga_ibge_populacao(text, boolean),
  public.carga_ibge_area(text, boolean),
  public.carga_ibge_idade_mediana(text, boolean),
  public.carga_distancias(text, boolean),
  public.carregar_dados_abertos(text, boolean),
  public.carregar_ibge(boolean, text),
  public.importar_valores_fonte(text, text, text, text, jsonb, text),
  public.importar_sedes(text, date, text, jsonb)
from public, anon, authenticated;

grant execute on function
  public.carregar_dados_abertos(text, boolean),
  public.carregar_ibge(boolean, text)
to service_role;

-- Extensão http (requisições de saída): visitante e usuário logado não podem chamar.
-- As cargas continuam funcionando porque são security definer (rodam como o dono).
do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure
      from pg_depend d
      join pg_extension e on e.oid = d.refobjid and e.extname = 'http'
      join pg_proc p on p.oid = d.objid
     where d.deptype = 'e' and d.classid = 'pg_proc'::regclass
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
end $$;
