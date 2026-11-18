-- =====================================================================
-- CompareCidades · Migration 3/5 · FUNÇÕES
-- - buscar_municipios ........ busca sem acento (site)
-- - registrar_acesso ......... conta acesso (site)
-- - registrar_pesquisa ....... conta pesquisa + fila sob demanda (site)
-- - atualizar_temperaturas ... ativa / morna / fria (cron diário)
-- - enfileirar_agendadas ..... rotina: só cidades ativas e mornas (cron diário)
-- - rodar_agora .............. botão "rodar agora" (admin)
-- - definir_prioritaria ...... marca cidade como sempre ativa (admin)
-- - estatisticas ............. painel de estatísticas (admin)
-- - sugestoes_intervalo ...... sugere aumentar intervalo de grupos estáveis (admin)
-- - aprovar_revisao / rejeitar_revisao (admin)
-- =====================================================================

-- Lê um inteiro de configuracoes.<chave>.<campo>, com valor padrão.
create or replace function public.cfg_int(p_chave text, p_campo text, p_padrao integer)
returns integer
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select (c.valor ->> p_campo)::integer from public.configuracoes c where c.chave = p_chave),
    p_padrao
  );
$$;

-- ---------------------------------------------------------------------
-- Busca de cidades sem acento: "sao jose" encontra "São José do Rio Preto"
-- ---------------------------------------------------------------------
create or replace function public.buscar_municipios(p_termo text, p_limite integer default 10)
returns table (
  id           integer,
  nome         text,
  uf           text,
  rotulo       text,
  temperatura  text,
  tem_dados    boolean
)
language sql
stable
set search_path = public, extensions
as $$
  with t as (
    select regexp_replace(lower(public.f_unaccent(trim(coalesce(p_termo, '')))), '[%_\\]', '', 'g') as q
  )
  select m.id, m.nome, e.sigla, m.nome || ' / ' || e.sigla, m.temperatura, m.ultima_coleta is not null
  from public.municipios m
  join public.estados e on e.id = m.estado_id
  cross join t
  where length(t.q) >= 2
    and (m.nome_busca like t.q || '%'
         or m.nome_busca like '% ' || t.q || '%'
         or m.nome_busca % t.q)
  order by (m.nome_busca like t.q || '%') desc,
           m.total_pesquisas desc,
           similarity(m.nome_busca, t.q) desc,
           m.nome
  limit least(greatest(coalesce(p_limite, 10), 1), 50);
$$;

-- ---------------------------------------------------------------------
-- Temperatura: ativa (≤ 30 dias ou prioritária) · morna (≤ 180 dias) · fria
-- p_municipio null = recalcula todas (rodar 1x por dia no cron)
-- ---------------------------------------------------------------------
create or replace function public.atualizar_temperaturas(p_municipio integer default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ativa integer := public.cfg_int('temperatura', 'ativa_dias', 30);
  v_morna integer := public.cfg_int('temperatura', 'morna_dias', 180);
  v_n     integer;
begin
  update public.municipios m
     set temperatura = calc.nova
    from (
      select x.id,
             case
               when x.prioritaria
                 or x.ultima_pesquisa >= now() - make_interval(days => v_ativa) then 'ativa'
               when x.ultima_pesquisa >= now() - make_interval(days => v_morna) then 'morna'
               else 'fria'
             end as nova
        from public.municipios x
       where p_municipio is null or x.id = p_municipio
    ) calc
   where m.id = calc.id
     and m.temperatura is distinct from calc.nova;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ---------------------------------------------------------------------
-- Acesso ao site (ignora repetição da mesma sessão em 30 min)
-- ---------------------------------------------------------------------
create or replace function public.registrar_acesso(p_sessao text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  p_sessao := left(nullif(trim(p_sessao), ''), 64);
  if p_sessao is not null and exists (
    select 1 from public.eventos_uso
     where sessao = p_sessao and tipo = 'acesso' and criado_em > now() - interval '30 minutes'
  ) then
    return;
  end if;
  insert into public.eventos_uso (tipo, sessao) values ('acesso', p_sessao);
end;
$$;

-- ---------------------------------------------------------------------
-- Pesquisa de 1 ou 2 cidades.
-- 1. Conta a pesquisa (ignora repetição da mesma sessão em N min).
-- 2. Marca a cidade como ativa.
-- 3. Para cada grupo com dados faltando ou vencidos, coloca na fila:
--    - dentro do limite diário → sob demanda (prioridade 1)
--    - acima do limite         → rotina normal (prioridade 3)
--    O índice único da fila garante uma coleta por cidade × grupo por vez.
-- 4. Cria os campos faltantes como 'coletando' (o site mostra "coletando…"
--    e o Realtime avisa quando a IA preencher).
-- ---------------------------------------------------------------------
create or replace function public.registrar_pesquisa(
  p_municipio_a integer,
  p_municipio_b integer default null,
  p_sessao      text    default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids        integer[];
  v_id         integer;
  v_dup        boolean := false;
  v_dedup_min  integer := public.cfg_int('estatisticas', 'dedup_minutos', 10);
  v_limite     integer := public.cfg_int('fila', 'max_cidades_sob_demanda_por_dia', 30);
  v_hoje       timestamptz := date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
  v_usadas     integer;
  v_sob_dem    boolean;
  v_enf        integer := 0;
  v_rotina     integer := 0;
  v_n          integer;
  g            record;
begin
  if p_municipio_b = p_municipio_a then p_municipio_b := null; end if;
  if not exists (select 1 from public.municipios where id = p_municipio_a)
     or (p_municipio_b is not null and not exists (select 1 from public.municipios where id = p_municipio_b)) then
    raise exception 'Município inválido' using errcode = '22023';
  end if;

  p_sessao := left(nullif(trim(p_sessao), ''), 64);
  v_ids    := array_remove(array[p_municipio_a, p_municipio_b], null);

  -- 1 e 2. estatística + temperatura
  if p_sessao is not null then
    select exists (
      select 1 from public.eventos_uso
       where sessao = p_sessao
         and municipio_a = p_municipio_a
         and municipio_b is not distinct from p_municipio_b
         and criado_em > now() - make_interval(mins => v_dedup_min)
    ) into v_dup;
  end if;

  if not v_dup then
    insert into public.eventos_uso (tipo, municipio_a, municipio_b, sessao)
    values (case when p_municipio_b is null then 'pesquisa1' else 'pesquisa2' end,
            p_municipio_a, p_municipio_b, p_sessao);
    update public.municipios
       set total_pesquisas = total_pesquisas + 1
     where id = any (v_ids);
  end if;

  update public.municipios
     set ultima_pesquisa = now(),
         temperatura     = 'ativa'
   where id = any (v_ids);

  -- 3 e 4. fila
  foreach v_id in array v_ids loop
    -- cidades distintas já colocadas sob demanda hoje (esta não conta se já estiver lá)
    select count(distinct f.municipio_id) into v_usadas
      from public.fila_coleta f
     where f.motivo = 'pesquisa' and f.criado_em >= v_hoje and f.municipio_id <> v_id;
    v_sob_dem := v_usadas < v_limite
                 or exists (select 1 from public.fila_coleta f
                             where f.motivo = 'pesquisa' and f.criado_em >= v_hoje and f.municipio_id = v_id);

    for g in
      select gr.id, gr.intervalo_dias
        from public.grupos gr
       where gr.ativo
         and exists (
           select 1
             from public.indicadores i
             left join public.valores v on v.indicador_id = i.id and v.municipio_id = v_id
            where i.grupo_id = gr.id and i.origem = 'ia' and i.ativo
              and (v.municipio_id is null
                   or v.status <> 'publicado'
                   or (gr.intervalo_dias is not null
                       and v.coletado_em < now() - make_interval(days => gr.intervalo_dias)))
         )
    loop
      insert into public.fila_coleta (municipio_id, grupo_id, prioridade, motivo)
      values (v_id, g.id,
              case when v_sob_dem then 1 else 3 end,
              case when v_sob_dem then 'pesquisa' else 'agendada' end)
      on conflict do nothing;
      get diagnostics v_n = row_count;
      if v_sob_dem then v_enf := v_enf + v_n; else v_rotina := v_rotina + v_n; end if;

      insert into public.valores (municipio_id, indicador_id, status)
      select v_id, i.id, 'coletando'
        from public.indicadores i
       where i.grupo_id = g.id and i.origem = 'ia' and i.ativo
      on conflict (municipio_id, indicador_id) do nothing;
    end loop;
  end loop;

  return jsonb_build_object(
    'registrado',             not v_dup,
    'sob_demanda',            v_enf,
    'rotina',                 v_rotina,
    'limite_diario_atingido', v_rotina > 0
  );
end;
$$;

-- ---------------------------------------------------------------------
-- Rotina diária: enfileira cidades ativas (intervalo normal) e mornas
-- (intervalo × multiplicador). Frias ficam de fora.
-- Grupos sem intervalo (fixo, eventual) só entram se faltar dado.
-- Não reenfileira município × grupo que deu erro nos últimos 7 dias.
-- ---------------------------------------------------------------------
create or replace function public.enfileirar_agendadas()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mult integer := public.cfg_int('temperatura', 'multiplicador_morna', 2);
  v_n    integer;
begin
  perform public.atualizar_temperaturas();

  insert into public.fila_coleta (municipio_id, grupo_id, prioridade, motivo)
  select m.id, g.id, case m.temperatura when 'ativa' then 2 else 4 end, 'agendada'
    from public.municipios m
   cross join public.grupos g
   where m.temperatura in ('ativa', 'morna')
     and g.ativo
     and exists (
       select 1
         from public.indicadores i
         left join public.valores v on v.indicador_id = i.id and v.municipio_id = m.id
        where i.grupo_id = g.id and i.origem = 'ia' and i.ativo
          and (v.municipio_id is null
               or v.status <> 'publicado'
               or (g.intervalo_dias is not null
                   and v.coletado_em < now() - make_interval(
                         days => g.intervalo_dias * case when m.temperatura = 'morna' then v_mult else 1 end)))
     )
     and not exists (
       select 1 from public.fila_coleta f
        where f.municipio_id = m.id and f.grupo_id = g.id
          and f.status = 'erro' and f.concluido_em > now() - interval '7 days'
     )
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ---------------------------------------------------------------------
-- Botão "Rodar agora" (admin): um grupo para uma cidade ou para todas as ativas.
-- Ignora o intervalo — recoleta mesmo que o dado esteja em dia.
-- ---------------------------------------------------------------------
create or replace function public.rodar_agora(p_grupo_id smallint, p_municipio_id integer default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare v_n integer;
begin
  if not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;

  insert into public.fila_coleta (municipio_id, grupo_id, prioridade, motivo)
  select m.id, p_grupo_id, 0, 'manual'
    from public.municipios m
   where (p_municipio_id is not null and m.id = p_municipio_id)
      or (p_municipio_id is null and m.temperatura = 'ativa')
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ---------------------------------------------------------------------
-- Marca/desmarca cidade prioritária (sempre ativa) — admin
-- ---------------------------------------------------------------------
create or replace function public.definir_prioritaria(p_municipio_id integer, p_prioritaria boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare v_temp text;
begin
  if not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;
  update public.municipios set prioritaria = p_prioritaria where id = p_municipio_id;
  perform public.atualizar_temperaturas(p_municipio_id);
  select temperatura into v_temp from public.municipios where id = p_municipio_id;
  return v_temp;
end;
$$;

-- ---------------------------------------------------------------------
-- Estatísticas do painel (admin). Datas no fuso de São Paulo.
-- ---------------------------------------------------------------------
create or replace function public.estatisticas(
  p_de  date default (now() at time zone 'America/Sao_Paulo')::date - 30,
  p_ate date default (now() at time zone 'America/Sao_Paulo')::date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_ini timestamptz := p_de::timestamp at time zone 'America/Sao_Paulo';
  v_fim timestamptz := (p_ate + 1)::timestamp at time zone 'America/Sao_Paulo';
  v     jsonb;
begin
  if not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;

  with ev as (
    select * from public.eventos_uso where criado_em >= v_ini and criado_em < v_fim
  )
  select jsonb_build_object(
    'periodo',     jsonb_build_object('de', p_de, 'ate', p_ate),
    'acessos',     (select count(*) from ev where tipo = 'acesso'),
    'pesquisas1',  (select count(*) from ev where tipo = 'pesquisa1'),
    'pesquisas2',  (select count(*) from ev where tipo = 'pesquisa2'),
    'comparacoes', (select count(*) from ev where tipo = 'pesquisa2'),
    'top_cidades', coalesce((
      select jsonb_agg(x order by x.total desc)
        from (select m.id, m.nome || ' / ' || e.sigla as nome, count(*) as total
                from ev
                join public.municipios m on m.id = ev.municipio_a
                join public.estados e on e.id = m.estado_id
               where ev.tipo = 'pesquisa1'
               group by m.id, m.nome, e.sigla
               order by total desc
               limit 10) x), '[]'::jsonb),
    'top_pares', coalesce((
      select jsonb_agg(x order by x.total desc)
        from (select a.id as id_a, a.nome || ' / ' || ea.sigla as nome_a,
                     b.id as id_b, b.nome || ' / ' || eb.sigla as nome_b,
                     count(*) as total
                from ev
                join public.municipios a on a.id = least(ev.municipio_a, ev.municipio_b)
                join public.municipios b on b.id = greatest(ev.municipio_a, ev.municipio_b)
                join public.estados ea on ea.id = a.estado_id
                join public.estados eb on eb.id = b.estado_id
               where ev.tipo = 'pesquisa2'
               group by a.id, a.nome, ea.sigla, b.id, b.nome, eb.sigla
               order by total desc
               limit 10) x), '[]'::jsonb),
    'por_dia', coalesce((
      select jsonb_agg(d order by d.dia)
        from (select (criado_em at time zone 'America/Sao_Paulo')::date as dia,
                     count(*) filter (where tipo = 'acesso')    as acessos,
                     count(*) filter (where tipo = 'pesquisa1') as pesquisas1,
                     count(*) filter (where tipo = 'pesquisa2') as pesquisas2
                from ev group by 1) d), '[]'::jsonb),
    'temperaturas', coalesce((
      select jsonb_object_agg(t.temperatura, t.total)
        from (select temperatura, count(*) as total
                from public.municipios
               where ultima_pesquisa is not null or prioritaria
               group by temperatura) t), '{}'::jsonb),
    'custo_ia_usd', (select coalesce(sum(custo_usd), 0) from public.execucoes
                      where inicio >= v_ini and inicio < v_fim),
    'revisoes_pendentes', (select count(*) from public.historico where status = 'pendente')
  ) into v;

  return v;
end;
$$;

-- ---------------------------------------------------------------------
-- Sugestão de intervalo: grupos cujas últimas N execuções concluídas
-- tiveram variação média abaixo do limite (configuracoes 'sugestao_intervalo').
-- ---------------------------------------------------------------------
create or replace function public.sugestoes_intervalo()
returns table (
  grupo_id            smallint,
  grupo               text,
  intervalo_atual     integer,
  intervalo_sugerido  integer,
  variacao_media_pct  numeric,
  execucoes           integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_n   integer := public.cfg_int('sugestao_intervalo', 'execucoes_consecutivas', 3);
  v_max numeric := coalesce(
          (select (valor ->> 'variacao_media_max_pct')::numeric
             from public.configuracoes where chave = 'sugestao_intervalo'), 2);
begin
  if not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;

  return query
  select g.id, g.nome, g.intervalo_dias, g.intervalo_dias * 2,
         round(avg(u.variacao_media_pct), 3), count(*)::integer
    from public.grupos g
    cross join lateral (
      select e.variacao_media_pct
        from public.execucoes e
       where e.grupo_id = g.id and e.status in ('sucesso', 'parcial')
         and e.variacao_media_pct is not null
       order by e.inicio desc
       limit v_n
    ) u
   where g.ativo and g.intervalo_dias is not null
   group by g.id, g.nome, g.intervalo_dias
  having count(*) >= v_n and max(u.variacao_media_pct) < v_max;
end;
$$;

-- ---------------------------------------------------------------------
-- Fila de revisão: aprovar (opcionalmente corrigindo o valor) ou rejeitar
-- ---------------------------------------------------------------------
create or replace function public.aprovar_revisao(
  p_historico_id   bigint,
  p_valor_num      numeric default null,
  p_valor_texto    text    default null,
  p_valor_exibicao text    default null,
  p_obs            text    default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  h       public.historico%rowtype;
  v_num   numeric;
  v_txt   text;
  v_exib  text;
  v_edit  boolean := p_valor_num is not null or p_valor_texto is not null or p_valor_exibicao is not null;
begin
  if not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;

  select * into h from public.historico where id = p_historico_id for update;
  if not found or h.status <> 'pendente' then
    raise exception 'Item de revisão não encontrado ou já revisado' using errcode = '22023';
  end if;

  v_num  := case when v_edit then p_valor_num   else h.valor_novo_num   end;
  v_txt  := case when v_edit then p_valor_texto else h.valor_novo_texto end;
  v_exib := coalesce(case when v_edit then p_valor_exibicao end, h.valor_novo_exibicao, v_txt, v_num::text);

  insert into public.valores as v (
    municipio_id, indicador_id, valor_num, valor_texto, valor_exibicao,
    fonte_nome, fonte_url, data_referencia, status, coletado_em, execucao_id
  ) values (
    h.municipio_id, h.indicador_id, v_num, v_txt, v_exib,
    case when v_edit then coalesce(h.fonte_nome || ' (corrigido pelo admin)', 'Admin') else h.fonte_nome end,
    h.fonte_url, h.data_referencia, 'publicado', h.criado_em, h.execucao_id
  )
  on conflict (municipio_id, indicador_id) do update
     set valor_num       = excluded.valor_num,
         valor_texto     = excluded.valor_texto,
         valor_exibicao  = excluded.valor_exibicao,
         fonte_nome      = excluded.fonte_nome,
         fonte_url       = excluded.fonte_url,
         data_referencia = excluded.data_referencia,
         status          = 'publicado',
         coletado_em     = excluded.coletado_em,
         execucao_id     = excluded.execucao_id;

  update public.historico
     set status              = 'aprovado',
         valor_novo_num      = v_num,
         valor_novo_texto    = v_txt,
         valor_novo_exibicao = v_exib,
         revisado_por        = auth.uid(),
         revisado_em         = now(),
         obs                 = p_obs
   where id = p_historico_id;
end;
$$;

create or replace function public.rejeitar_revisao(p_historico_id bigint, p_obs text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;

  update public.historico
     set status = 'rejeitado', revisado_por = auth.uid(), revisado_em = now(), obs = p_obs
   where id = p_historico_id and status = 'pendente';
  if not found then
    raise exception 'Item de revisão não encontrado ou já revisado' using errcode = '22023';
  end if;

  -- se era a primeira coleta (campo ainda 'coletando'), marca como erro
  update public.valores v
     set status = 'erro'
    from public.historico h
   where h.id = p_historico_id
     and v.municipio_id = h.municipio_id and v.indicador_id = h.indicador_id
     and v.status = 'coletando';
end;
$$;

-- ---------------------------------------------------------------------
-- Permissões de execução
-- (o Supabase dá EXECUTE para anon/authenticated por padrão — restringimos)
-- ---------------------------------------------------------------------
revoke execute on function
  public.cfg_int(text, text, integer),
  public.buscar_municipios(text, integer),
  public.atualizar_temperaturas(integer),
  public.registrar_acesso(text),
  public.registrar_pesquisa(integer, integer, text),
  public.enfileirar_agendadas(),
  public.rodar_agora(smallint, integer),
  public.definir_prioritaria(integer, boolean),
  public.estatisticas(date, date),
  public.sugestoes_intervalo(),
  public.aprovar_revisao(bigint, numeric, text, text, text),
  public.rejeitar_revisao(bigint, text)
from public, anon, authenticated;

-- site (visitante)
grant execute on function
  public.buscar_municipios(text, integer),
  public.registrar_acesso(text),
  public.registrar_pesquisa(integer, integer, text)
to anon, authenticated;

-- painel (checam is_admin() por dentro)
grant execute on function
  public.rodar_agora(smallint, integer),
  public.definir_prioritaria(integer, boolean),
  public.estatisticas(date, date),
  public.sugestoes_intervalo(),
  public.aprovar_revisao(bigint, numeric, text, text, text),
  public.rejeitar_revisao(bigint, text)
to authenticated;

-- rotinas internas (cron / Edge Function)
grant execute on function
  public.cfg_int(text, text, integer),
  public.atualizar_temperaturas(integer),
  public.enfileirar_agendadas()
to service_role;
