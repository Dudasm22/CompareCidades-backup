-- =====================================================================
-- CompareCidades · Migration 12 · DADOS ABERTOS — LEVA 2 (cargas)
--
-- No banco (pg_cron dia 5, carregar_dados_abertos):
--   carga_ibge_salario ....... IBGE 9509 (salário médio em R$)
--   carga_ibge_pib_setores ... IBGE 5938 (setores no VAB → atividade_1/2/3/outras)
--   carga_ibge_censo_extra ... IBGE Censo: desemprego (6580), arborização (6591), esgoto (6805)
--   carga_idhm ............... IDHM (Atlas Brasil via IBGE Cidades 329756)
--   carga_rankings ........... rankings estado/Brasil (direção em configuracoes.rankings)
-- De arquivo (GitHub Actions dia 6; scripts/ geram .sql que chamam):
--   importar_valores_fonte ... INEP, DATASUS, CNES, SINISA, MUNIC, ANCINE, CAPAG, ANP, DIEESE
--   importar_aeroportos ...... ANAC (+ aeroporto mais próximo)
--   importar_normais_clima ... INMET (estação mais próxima, estações do ano)
--   finalizar_cargas() ....... rankings + liberação de valores gratuitos desatualizados
-- Pode rodar de novo sem duplicar nada.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Utilitário: linhas de uma resposta da API de agregados do IBGE (v3)
-- → município, variável, categorias (ids das classificações, '|'), valor.
-- '-' (zero absoluto no SIDRA) vira 0; '...', 'X', '..' (sem dado / sigilo) viram null.
-- ---------------------------------------------------------------------
create or replace function public.ibge_linhas(p_json jsonb, p_periodo text)
returns table (municipio_id integer, variavel text, categorias text, valor numeric)
language sql
immutable
set search_path = ''
as $$
  select (sr #>> '{localidade,id}')::integer,
         v ->> 'id',
         coalesce((select string_agg(k, '|' order by k)
                     from jsonb_array_elements(r -> 'classificacoes') c
                     cross join lateral jsonb_object_keys(c -> 'categoria') k), ''),
         case when (sr #>> array['serie', p_periodo]) ~ '^-?[0-9]+(\.[0-9]+)?$' then (sr #>> array['serie', p_periodo])::numeric
              when (sr #>> array['serie', p_periodo]) = '-' then 0 end
    from jsonb_array_elements(p_json) v
    cross join lateral jsonb_array_elements(v -> 'resultados') r
    cross join lateral jsonb_array_elements(r -> 'series') sr
   where (sr #>> '{localidade,id}') ~ '^[0-9]{7}$'
$$;

-- Último período publicado de uma tabela do IBGE
create or replace function public.ibge_ultimo_periodo(p_tabela integer)
returns text
language sql
set search_path = ''
as $$
  select max((p ->> 'id')::int)::text
    from jsonb_array_elements(public.http_json(
           format('https://servicodados.ibge.gov.br/api/v3/agregados/%s/periodos', p_tabela))) p
$$;

-- ---------------------------------------------------------------------
-- IBGE — Salário médio mensal (Cadastro Central de Empresas, tabela 9509).
-- A variável 10143 já vem EM REAIS (a 1606 é em salários mínimos): usamos a de R$.
-- ---------------------------------------------------------------------
create or replace function public.carga_ibge_salario(p_origem text default 'manual', p_forcar boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_fonte  constant text := 'ibge_salario';
  v_exec   bigint := public.fonte_iniciar(c_fonte, p_origem);
  v_per    text;
  v_json   jsonb;
  v_linhas jsonb;
begin
  begin
    v_per := public.ibge_ultimo_periodo(9509);
    if v_per is null then raise exception 'IBGE 9509: nenhum período publicado'; end if;
    if not p_forcar and v_per = (select ultimo_periodo from public.fontes_dados where id = c_fonte) then
      return public.fonte_finalizar(v_exec, c_fonte, 'sem_novidade', v_per, '{}'::jsonb, null);
    end if;

    v_json := public.http_json(format(
      'https://servicodados.ibge.gov.br/api/v3/agregados/9509/periodos/%s/variaveis/10143|1606?localidades=N6%%5Ball%%5D', v_per));

    select coalesce(jsonb_agg(jsonb_build_object(
             'm', r.municipio_id, 'c', 'salMed', 'n', r.valor,
             'e', 'R$ ' || public.fmt_numero_br(r.valor, 2)
                  || coalesce(' (' || public.fmt_numero_br(sm.valor, 1) || ' salários mínimos)', ''),
             'r', v_per || '-12-31')), '[]'::jsonb)
      into v_linhas
      from public.ibge_linhas(v_json, v_per) r
      left join public.ibge_linhas(v_json, v_per) sm on sm.municipio_id = r.municipio_id and sm.variavel = '1606'
     where r.variavel = '10143' and r.valor > 0;

    return public.fonte_finalizar(v_exec, c_fonte, 'sucesso', v_per,
             public.gravar_valores_fonte(v_exec,
               'IBGE — Cadastro Central de Empresas ' || v_per || ', salário médio mensal dos assalariados (tabela 9509; valor em R$ publicado pelo IBGE)',
               'https://sidra.ibge.gov.br/tabela/9509', v_linhas, 'periodo'), null);
  exception when others then
    return public.fonte_finalizar(v_exec, c_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- IBGE — PIB dos Municípios (tabela 5938): participação de cada setor no
-- valor adicionado bruto (VAB). Os anos mais novos às vezes saem só com o PIB
-- total (setores "..."): usa o ano mais recente QUE TEM os setores.
--   atividade_1/2/3 = 1º, 2º, 3º setor; atividade_outras = o 4º.
-- ---------------------------------------------------------------------
create or replace function public.carga_ibge_pib_setores(p_origem text default 'manual', p_forcar boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_fonte  constant text := 'ibge_pib_setores';
  v_exec   bigint := public.fonte_iniciar(c_fonte, p_origem);
  v_per    text;
  v_json   jsonb;
  v_linhas jsonb;
  v_ok     boolean := false;
begin
  begin
    for v_per in
      select (p ->> 'id') from jsonb_array_elements(public.http_json(
        'https://servicodados.ibge.gov.br/api/v3/agregados/5938/periodos')) p
       order by (p ->> 'id')::int desc limit 4
    loop
      if not p_forcar and v_per = (select ultimo_periodo from public.fontes_dados where id = c_fonte) then
        return public.fonte_finalizar(v_exec, c_fonte, 'sem_novidade', v_per, '{}'::jsonb, null);
      end if;
      v_json := public.http_json(format(
        'https://servicodados.ibge.gov.br/api/v3/agregados/5938/periodos/%s/variaveis/516|520|6574|528?localidades=N6%%5Ball%%5D', v_per));
      if (select count(*) from public.ibge_linhas(v_json, v_per) where valor is not null) > 4 * 5000 then
        v_ok := true; exit;
      end if;
    end loop;
    if not v_ok then raise exception 'IBGE 5938: nenhum dos 4 anos mais recentes tem os setores do VAB'; end if;

    with s as (
      select l.municipio_id, l.valor,
             case l.variavel when '516' then 'Agropecuária' when '520' then 'Indústria'
                             when '6574' then 'Serviços' else 'Administração Pública' end as setor
        from public.ibge_linhas(v_json, v_per) l
       where l.valor is not null
    ),
    o as (
      select s.*, row_number() over (partition by s.municipio_id order by s.valor desc, s.setor) as pos
        from s
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'm', o.municipio_id,
             'c', case o.pos when 1 then 'atividade_1' when 2 then 'atividade_2' when 3 then 'atividade_3' else 'atividade_outras' end,
             't', o.setor || ' – ' || public.fmt_numero_br(o.valor, 1) || '%',
             'n', o.valor,
             'r', v_per || '-12-31')), '[]'::jsonb)
      into v_linhas
      from o where o.pos <= 4;

    return public.fonte_finalizar(v_exec, c_fonte, 'sucesso', v_per,
             public.gravar_valores_fonte(v_exec,
               'IBGE — PIB dos Municípios ' || v_per || ', participação do setor no valor adicionado bruto (tabela 5938; último ano com setores)',
               'https://sidra.ibge.gov.br/tabela/5938', v_linhas, 'periodo'), null);
  exception when others then
    return public.fonte_finalizar(v_exec, c_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- IBGE — Censo 2022 (tabelas de período único, descobertas sozinhas):
--   ibge_desemprego  (txDes)     tabela 6580: desocupados ÷ força de trabalho
--   ibge_arborizacao (areaVerde) tabela 6591: % moradores com árvore no entorno
--   ibge_esgoto_censo (san)      tabela 6805: % domicílios ligados à rede geral
--                                ou pluvial (reserva do SINISA, que é mais novo)
-- ---------------------------------------------------------------------
create or replace function public.carga_ibge_censo_extra(p_fonte text, p_origem text default 'manual', p_forcar boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_exec   bigint := public.fonte_iniciar(p_fonte, p_origem);
  v_tab    integer := case p_fonte when 'ibge_desemprego' then 6580 when 'ibge_arborizacao' then 6591
                                   when 'ibge_esgoto_censo' then 6805 end;
  v_per    text;
  v_json   jsonb;
  v_linhas jsonb;
  v_nome   text;
begin
  begin
    if v_tab is null then raise exception 'fonte desconhecida: %', p_fonte; end if;
    v_per := public.ibge_ultimo_periodo(v_tab);
    if v_per is null then raise exception 'IBGE %: nenhum período publicado', v_tab; end if;
    if not p_forcar and v_per = (select ultimo_periodo from public.fontes_dados where id = p_fonte) then
      return public.fonte_finalizar(v_exec, p_fonte, 'sem_novidade', v_per, '{}'::jsonb, null);
    end if;

    if p_fonte = 'ibge_desemprego' then
      v_json := public.http_json(format('https://servicodados.ibge.gov.br/api/v3/agregados/6580/periodos/%s/variaveis/1641'
                || '?localidades=N6%%5Ball%%5D&classificacao=629%%5B32386,32446%%5D%%7C2%%5B6794%%5D%%7C58%%5B95253%%5D', v_per));
      select coalesce(jsonb_agg(jsonb_build_object('m', ft.municipio_id, 'c', 'txDes',
               'n', round(des.valor / ft.valor * 100, 2),
               'e', public.fmt_numero_br(des.valor / ft.valor * 100, 1) || '%',
               'r', v_per || '-07-31')), '[]'::jsonb)
        into v_linhas
        from public.ibge_linhas(v_json, v_per) ft
        join public.ibge_linhas(v_json, v_per) des on des.municipio_id = ft.municipio_id and des.categorias like '%32446%'
       where ft.categorias like '%32386%' and ft.valor > 0 and des.valor is not null;
      v_nome := 'IBGE — Censo ' || v_per || ', taxa de desocupação = pessoas desocupadas ÷ força de trabalho, 14 anos ou mais (tabela 6580)';

    elsif p_fonte = 'ibge_arborizacao' then
      v_json := public.http_json(format('https://servicodados.ibge.gov.br/api/v3/agregados/6591/periodos/%s/variaveis/1009598'
                || '?localidades=N6%%5Ball%%5D&classificacao=2%%5B6794%%5D%%7C58%%5B95253%%5D%%7C14%%5B72279,72280,72281%%5D', v_per));
      select coalesce(jsonb_agg(jsonb_build_object('m', x.municipio_id, 'c', 'areaVerde',
               'n', x.pct, 'e', public.fmt_numero_br(x.pct, 1) || '%', 'r', v_per || '-07-31')), '[]'::jsonb)
        into v_linhas
        from (select municipio_id, sum(valor) as pct, count(valor) as n
                from public.ibge_linhas(v_json, v_per) group by municipio_id) x
       where x.n = 3;
      v_nome := 'IBGE — Censo ' || v_per || ', entorno dos domicílios: % de moradores com 1 ou mais árvores na face de quadra (tabela 6591)';

    else
      v_json := public.http_json(format('https://servicodados.ibge.gov.br/api/v3/agregados/6805/periodos/%s/variaveis/1000381'
                || '?localidades=N6%%5Ball%%5D&classificacao=11558%%5B72110%%5D', v_per));
      select coalesce(jsonb_agg(jsonb_build_object('m', l.municipio_id, 'c', 'san',
               'n', l.valor, 'e', public.fmt_numero_br(l.valor, 1) || '%', 'r', v_per || '-07-31')), '[]'::jsonb)
        into v_linhas
        from public.ibge_linhas(v_json, v_per) l where l.valor is not null;
      v_nome := 'IBGE — Censo ' || v_per || ', % de domicílios com esgoto ligado à rede geral ou pluvial (tabela 6805)';
    end if;

    return public.fonte_finalizar(v_exec, p_fonte, 'sucesso', v_per,
             public.gravar_valores_fonte(v_exec, v_nome, 'https://sidra.ibge.gov.br/tabela/' || v_tab, v_linhas, 'periodo'), null);
  exception when others then
    return public.fonte_finalizar(v_exec, p_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- IDHM (Atlas do Desenvolvimento Humano — PNUD/Ipea/FJP) via IBGE Cidades,
-- indicador 329756 (código de 6 dígitos). O IDHM municipal mais recente é o
-- de 2010 (os anos seguintes do Atlas são só por UF/região metropolitana).
-- ---------------------------------------------------------------------
create or replace function public.carga_idhm(p_origem text default 'manual', p_forcar boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_fonte  constant text := 'atlas_idhm';
  v_exec   bigint := public.fonte_iniciar(c_fonte, p_origem);
  v_json   jsonb;
  v_per    text;
  v_linhas jsonb;
begin
  begin
    v_json := public.http_json('https://servicodados.ibge.gov.br/api/v1/pesquisas/indicadores/329756/resultados/N6');
    with x as (
      select distinct on (m.id) m.id, y.key as ano, y.value::numeric as idhm
        from jsonb_array_elements(v_json) ind
        cross join lateral jsonb_array_elements(ind -> 'res') l
        cross join lateral jsonb_each_text(l -> 'res') y
        join public.municipios m on m.id / 10 = (l ->> 'localidade')::integer
       where (l ->> 'localidade') ~ '^[0-9]{6}$' and y.value ~ '^[0-9]+(\.[0-9]+)?$'
       order by m.id, y.key desc
    )
    select max(ano), coalesce(jsonb_agg(jsonb_build_object('m', id, 'c', 'idh', 'n', idhm,
             'e', replace(to_char(idhm, 'FM0.000'), '.', ',') || ' (' || ano || ')', 'r', ano || '-08-01')), '[]'::jsonb)
      into v_per, v_linhas from x;
    if v_per is null then raise exception 'IDHM: resposta vazia'; end if;
    if not p_forcar and v_per = (select ultimo_periodo from public.fontes_dados where id = c_fonte) then
      return public.fonte_finalizar(v_exec, c_fonte, 'sem_novidade', v_per, '{}'::jsonb, null);
    end if;

    return public.fonte_finalizar(v_exec, c_fonte, 'sucesso', v_per,
             public.gravar_valores_fonte(v_exec,
               'Atlas do Desenvolvimento Humano no Brasil (PNUD/Ipea/FJP) — IDHM ' || v_per || ', último ano municipal (via IBGE Cidades)',
               'http://www.atlasbrasil.org.br/ranking', v_linhas, 'periodo'), null);
  exception when others then
    return public.fonte_finalizar(v_exec, c_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- Rankings (calculados a partir dos indicadores-base já carregados)
-- A lista e a DIREÇÃO de cada ranking ficam em configuracoes.rankings (editável):
--   ideb  → rkEdEst / rkEdBr   direcao "maior" (1º = maior IDEB)
--   hom   → rkSegEst / rkSegBr direcao "menor" (1º = menos homicídios)
--   san   → rkSanEst / rkSanBr direcao "maior" (1º = maior atendimento de esgoto)
--   txDes → rkEst / rkBr       direcao "menor" (1º = menor desemprego)
-- Só entram no ranking os municípios com o dado-base do período MAIS RECENTE
-- (mesma data_referencia), para não comparar anos diferentes; quem ficou fora
-- perde a posição antiga (o site mostra "—"). Ex.: esgoto = SINISA (~2.700
-- municípios que responderam); os que só têm o Censo 2022 ficam sem ranking.
-- Empates recebem a mesma posição (1º, 2º, 2º, 4º…).
-- Recalcula sempre que roda: se o dado-base mudou, as posições mudam e vão
-- para o histórico; se nada mudou, a fonte fica "sem novidade".
-- ---------------------------------------------------------------------
create or replace function public.carga_rankings(p_origem text default 'manual', p_forcar boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_fonte  constant text := 'rankings';
  v_exec   bigint := public.fonte_iniciar(c_fonte, p_origem);
  r        record;
  v_ref    date;
  v_fonte  text;
  v_linhas jsonb;
  v_res    jsonb := '{}'::jsonb;
  v_per    text[] := '{}';
begin
  begin
    for r in
      select x.base, x.rk_uf, x.rk_br, x.rotulo,
             (lower(x.direcao) = 'menor') as menor_melhor
        from jsonb_to_recordset(coalesce(
               (select valor from public.configuracoes where chave = 'rankings'), '[]'::jsonb))
             as x(base text, rk_uf text, rk_br text, direcao text, rotulo text)
       where lower(coalesce(x.direcao, '')) in ('maior', 'menor')
    loop
      select max(v.data_referencia) into v_ref
        from public.valores v join public.indicadores i on i.id = v.indicador_id
       where i.chave = r.base and v.status = 'publicado' and v.valor_num is not null;
      continue when v_ref is null;   -- dado-base ainda não carregado

      select v.fonte_nome into v_fonte
        from public.valores v join public.indicadores i on i.id = v.indicador_id
       where i.chave = r.base and v.status = 'publicado' and v.data_referencia = v_ref
       group by v.fonte_nome order by count(*) desc limit 1;

      with base as (
        select v.municipio_id, v.valor_num, m.estado_id, e.sigla as uf
          from public.valores v
          join public.indicadores i on i.id = v.indicador_id
          join public.municipios m  on m.id = v.municipio_id
          join public.estados e     on e.id = m.estado_id
         where i.chave = r.base and v.status = 'publicado'
           and v.valor_num is not null and v.data_referencia = v_ref
      ),
      pos as (
        select b.*,
               rank() over (partition by b.estado_id
                            order by case when r.menor_melhor then b.valor_num else -b.valor_num end) as pos_uf,
               count(*) over (partition by b.estado_id) as tot_uf,
               rank() over (order by case when r.menor_melhor then b.valor_num else -b.valor_num end) as pos_br,
               count(*) over () as tot_br
          from base b
      )
      select coalesce(jsonb_agg(l), '[]'::jsonb) into v_linhas
        from (
          select jsonb_build_object('m', p.municipio_id, 'c', r.rk_uf, 'n', p.pos_uf,
                   'e', p.pos_uf || 'º de ' || public.fmt_numero_br(p.tot_uf, 0) || ' (' || p.uf || ')', 'r', v_ref) as l
            from pos p
          union all
          select jsonb_build_object('m', p.municipio_id, 'c', r.rk_br, 'n', p.pos_br,
                   'e', p.pos_br || 'º de ' || public.fmt_numero_br(p.tot_br, 0) || ' (Brasil)', 'r', v_ref)
            from pos p
        ) x;

      -- quem não está no dado-base mais recente não tem posição (evita ranking antigo de outra base)
      delete from public.valores v
       using public.indicadores i
       where i.id = v.indicador_id and i.chave in (r.rk_uf, r.rk_br)
         and not exists (
           select 1 from public.valores b join public.indicadores bi on bi.id = b.indicador_id
            where bi.chave = r.base and b.municipio_id = v.municipio_id and b.status = 'publicado'
              and b.valor_num is not null and b.data_referencia = v_ref);

      v_res := public.somar_resumos(v_res, public.gravar_valores_fonte(v_exec,
                 'Cálculo CompareCidades — ranking pela ' || r.rotulo || ' (' ||
                 case when r.menor_melhor then 'menor' else 'maior' end || ' = 1º), base: ' || coalesce(v_fonte, r.base),
                 null, v_linhas, 'periodo'));
      v_per := v_per || (r.base || ' ' || to_char(v_ref, 'YYYY-MM-DD'));
    end loop;

    if array_length(v_per, 1) is null then
      -- banco novo, ainda sem nenhum dado-base: não é erro, só não há o que ranquear
      return public.fonte_finalizar(v_exec, c_fonte, 'sem_novidade', null,
               jsonb_build_object('aviso', 'nenhum dado-base (IDEB, homicídios, esgoto, desemprego) carregado ainda'), null);
    end if;
    return public.fonte_finalizar(v_exec, c_fonte, 'sucesso', array_to_string(v_per, '; '), v_res, null);
  exception when others then
    return public.fonte_finalizar(v_exec, c_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- ANAC: aeroportos com voo regular (script anac-aeroportos.js)
-- p_linhas: [{ icao, nome, m: município IBGE, lat, lon, voos }]
--   aero = nº de aeroportos com voo regular no município;
--   sem aeroporto: mostra o mais próximo com voo regular (linha reta entre a sede
--   do município e o aeroporto; precisa das coordenadas das sedes).
-- ---------------------------------------------------------------------
create or replace function public.importar_aeroportos(p_periodo text, p_data date, p_url text, p_linhas jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_fonte  constant text := 'anac_aeroportos';
  v_exec   bigint := public.fonte_iniciar(c_fonte, public.origem_sessao());
  v_linhas jsonb;
begin
  begin
    with a as (
      select x.icao, x.nome, x.m, x.lat, x.lon, x.voos, mm.nome as cidade, e.sigla as uf
        from jsonb_to_recordset(p_linhas) as x(icao text, nome text, m integer, lat double precision, lon double precision, voos integer)
        join public.municipios mm on mm.id = x.m
        join public.estados e on e.id = mm.estado_id
    ),
    no_mun as (
      select a.m, count(*) as n,
             string_agg(a.nome || ' (' || a.icao || ')', ', ' order by a.voos desc) as nomes
        from a group by a.m
    ),
    proximo as (
      select m.id, p.icao, p.nome, p.cidade, p.uf, p.km
        from public.municipios m
        cross join lateral (
          select a.icao, a.nome, a.cidade, a.uf, public.distancia_km(m.latitude, m.longitude, a.lat, a.lon) as km
            from a order by 5 limit 1) p
       where m.latitude is not null
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'm', m.id, 'c', 'aero', 'n', coalesce(nm.n, 0),
             't', case when nm.n is not null then nm.n || ' — ' || nm.nomes
                       when p.id is not null then 'Nenhum com voo regular — mais próximo: ' || p.nome || ' (' || p.icao || '), '
                                                  || p.cidade || '/' || p.uf || ', ' || public.fmt_numero_br(round(p.km::numeric), 0) || ' km em linha reta'
                       else 'Nenhum com voo regular' end,
             'r', p_data)), '[]'::jsonb)
      into v_linhas
      from public.municipios m
      left join no_mun nm on nm.m = m.id
      left join proximo p on p.id = m.id;

    return public.fonte_finalizar(v_exec, c_fonte, 'sucesso', p_periodo,
             public.gravar_valores_fonte(v_exec,
               'ANAC — aeródromos públicos com voo regular realizado (VRA), ' || p_periodo, p_url, v_linhas, 'conteudo')
             || jsonb_build_object('aeroportos', jsonb_array_length(p_linhas)), null);
  exception when others then
    return public.fonte_finalizar(v_exec, c_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- INMET: normais climatológicas (script inmet-clima.js)
-- p_linhas: [{ cod, nome, uf, lat, lon, alt, tmin: [12], tmax: [12] }]
-- Cada município usa a estação mais próxima (linha reta, coordenadas das sedes);
-- estações do ano no hemisfério sul: verão dez/jan/fev, outono mar/abr/mai,
-- inverno jun/jul/ago, primavera set/out/nov (média das mínimas e das máximas).
-- ---------------------------------------------------------------------
create or replace function public.importar_normais_clima(p_periodo text, p_data date, p_url text, p_linhas jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_fonte  constant text := 'inmet_clima';
  v_exec   bigint := public.fonte_iniciar(c_fonte, public.origem_sessao());
  v_linhas jsonb;
  v_sem    integer;
begin
  begin
    select count(*) into v_sem from public.municipios where latitude is null;
    if v_sem = (select count(*) from public.municipios) then
      raise exception 'Coordenadas das sedes ainda não carregadas (scripts/ibge-sedes.js)';
    end if;

    with est as (
      select x.cod, x.nome, x.uf, x.lat, x.lon, x.alt,
             array(select jsonb_array_elements_text(x.tmin)::numeric) as mn,
             array(select jsonb_array_elements_text(x.tmax)::numeric) as mx
        from jsonb_to_recordset(p_linhas)
             as x(cod text, nome text, uf text, lat double precision, lon double precision, alt numeric, tmin jsonb, tmax jsonb)
       where jsonb_array_length(x.tmin) = 12 and jsonb_array_length(x.tmax) = 12
    ),
    perto as (
      select m.id, s.*
        from public.municipios m
        cross join lateral (
          select e.*, public.distancia_km(m.latitude, m.longitude, e.lat, e.lon) as km
            from est e order by km limit 1) s
       where m.latitude is not null
    ),
    estacoes(chave, i1, i2, i3) as (
      values ('climVer', 12, 1, 2), ('climOut', 3, 4, 5), ('climInv', 6, 7, 8), ('climPri', 9, 10, 11)
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'm', p.id, 'c', t.chave,
             't', round((p.mn[t.i1] + p.mn[t.i2] + p.mn[t.i3]) / 3) || '°C a ' || round((p.mx[t.i1] + p.mx[t.i2] + p.mx[t.i3]) / 3) || '°C',
             'r', p_data,
             'fn', 'INMET — Normais Climatológicas 1991–2020, estação ' || p.nome || '/' || p.uf
                   || ' (' || p.cod || ', a ' || public.fmt_numero_br(round(p.km::numeric), 0) || ' km da sede'
                   || coalesce(', altitude ' || public.fmt_numero_br(round(p.alt), 0) || ' m', '') || ')')), '[]'::jsonb)
      into v_linhas
      from perto p cross join estacoes t;

    return public.fonte_finalizar(v_exec, c_fonte, 'sucesso', p_periodo,
             public.gravar_valores_fonte(v_exec, 'INMET — Normais Climatológicas 1991–2020', p_url, v_linhas, 'conteudo')
             || jsonb_build_object('estacoes', jsonb_array_length(p_linhas), 'sem_coordenada', v_sem), null);
  exception when others then
    return public.fonte_finalizar(v_exec, c_fonte, 'erro', null, '{}'::jsonb, sqlerrm);
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- Carga geral das fontes automáticas DO BANCO (pg_cron dia 5).
-- As de arquivo rodam no GitHub Actions (dia 6), que no fim chama
-- public.finalizar_cargas() para recalcular rankings e liberar valores desatualizados.
-- ---------------------------------------------------------------------
create or replace function public.finalizar_cargas(p_origem text default 'manual')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rk  jsonb;
  v_lib integer;
begin
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;
  v_rk  := public.carga_rankings(p_origem, false);
  v_lib := public.liberar_gratuitos_desatualizados();
  return jsonb_build_object('rankings', v_rk, 'liberados_para_ia', v_lib);
end;
$$;

create or replace function public.carregar_dados_abertos(p_origem text default 'manual', p_forcar boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_f   jsonb := '[]'::jsonb;
  v_fim jsonb;
begin
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;
  v_f := v_f || public.carga_ibge_populacao(p_origem, p_forcar);
  v_f := v_f || public.carga_ibge_area(p_origem, p_forcar);
  v_f := v_f || public.carga_ibge_idade_mediana(p_origem, p_forcar);
  v_f := v_f || public.carga_ibge_salario(p_origem, p_forcar);
  v_f := v_f || public.carga_ibge_pib_setores(p_origem, p_forcar);
  v_f := v_f || public.carga_ibge_censo_extra('ibge_desemprego', p_origem, p_forcar);
  v_f := v_f || public.carga_ibge_censo_extra('ibge_arborizacao', p_origem, p_forcar);
  v_f := v_f || public.carga_ibge_censo_extra('ibge_esgoto_censo', p_origem, p_forcar);
  v_f := v_f || public.carga_idhm(p_origem, p_forcar);
  v_f := v_f || public.carga_distancias(p_origem, p_forcar);
  v_fim := public.finalizar_cargas(p_origem);
  return jsonb_build_object('quando', now(), 'fontes', v_f || jsonb_build_array(v_fim -> 'rankings'),
                            'liberados_para_ia', v_fim -> 'liberados_para_ia');
end;
$$;

-- ---------------------------------------------------------------------
-- Permissões: visitante e usuário logado não executam nada disto
-- ---------------------------------------------------------------------
revoke execute on function
  public.ibge_linhas(jsonb, text),
  public.ibge_ultimo_periodo(integer),
  public.carga_ibge_salario(text, boolean),
  public.carga_ibge_pib_setores(text, boolean),
  public.carga_ibge_censo_extra(text, text, boolean),
  public.carga_idhm(text, boolean),
  public.carga_rankings(text, boolean),
  public.importar_aeroportos(text, date, text, jsonb),
  public.importar_normais_clima(text, date, text, jsonb),
  public.finalizar_cargas(text),
  public.carregar_dados_abertos(text, boolean)
from public, anon, authenticated;

grant execute on function
  public.carregar_dados_abertos(text, boolean),
  public.finalizar_cargas(text)
to service_role;
