-- =====================================================================
-- CompareCidades · Migration 11 · DADOS ABERTOS — LEVA 2 (estrutura e regras)
--
-- 1. Configurações: coleta_ia_ativa (site mostra "em breve"), rankings (direção
--    configurável) e fonte_gratuita (regra de cobertura parcial).
-- 2. valores.fonte_gratuita + TRAVA: valor de fonte gratuita não pode ser
--    sobrescrito por gravação que não seja de fonte gratuita (ex.: a IA).
-- 3. Cobertura parcial: valor gratuito com mais de N períodos de atraso perde a
--    marca e a IA assume (liberar_gratuitos_desatualizados).
-- 4. Fila da IA (registrar_pesquisa, enfileirar_agendadas) pula município ×
--    indicador que já tem dado gratuito; gravar_valores_fonte marca fonte_gratuita.
-- 5. Fontes novas em fontes_dados e catálogo: indicadores que saem da IA.
-- Pode rodar de novo sem duplicar nada.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Configurações novas (não sobrescrevem o que o admin ajustar)
-- ---------------------------------------------------------------------
insert into public.configuracoes (chave, valor, descricao) values
  ('coleta_ia_ativa', 'false'::jsonb,
   'false = coleta com IA desligada: o site mostra "em breve" nos indicadores da IA sem valor. true = mostra "coletando…".'),
  ('rankings', '[
     {"base": "ideb",  "rk_uf": "rkEdEst",  "rk_br": "rkEdBr",  "direcao": "maior", "rotulo": "IDEB"},
     {"base": "hom",   "rk_uf": "rkSegEst", "rk_br": "rkSegBr", "direcao": "menor", "rotulo": "taxa de homicídios"},
     {"base": "san",   "rk_uf": "rkSanEst", "rk_br": "rkSanBr", "direcao": "maior", "rotulo": "atendimento de esgoto"},
     {"base": "txDes", "rk_uf": "rkEst",    "rk_br": "rkBr",    "direcao": "menor", "rotulo": "taxa de desemprego"}
   ]'::jsonb,
   'Rankings calculados. direcao "maior" = 1º é o maior valor; "menor" = 1º é o menor valor.'),
  ('fonte_gratuita', '{
     "periodos_tolerados": 2,
     "meses_por_periodo": {"padrao": 12, "ideb": 24, "cGas": 1, "cAlc": 1}
   }'::jsonb,
   'Indicador da IA com dado gratuito parcial: se o valor gratuito de um município ficar mais de N períodos atrás do mais recente da fonte, a marca fonte_gratuita sai e a IA assume.')
on conflict (chave) do nothing;

-- O site (visitante) lê só estas chaves; o resto continua só admin.
drop policy if exists configuracoes_leitura_publica on public.configuracoes;
create policy configuracoes_leitura_publica on public.configuracoes
  for select to anon, authenticated
  using (chave in ('parametros_calculo', 'coleta_ia_ativa'));

-- ---------------------------------------------------------------------
-- Marca de fonte gratuita nos valores
--   true  = gravado por uma carga de fonte aberta (IBGE, DATASUS, INEP…) ou cálculo
--   false = gravado pela IA (ou ainda sem valor)
-- ---------------------------------------------------------------------
alter table public.valores add column if not exists fonte_gratuita boolean not null default false;

-- valores já gravados pelas cargas de fonte aberta (execuções com fonte preenchida)
update public.valores v
   set fonte_gratuita = true
  from public.execucoes e
 where e.id = v.execucao_id and e.fonte is not null
   and v.status = 'publicado' and not v.fonte_gratuita;

-- ---------------------------------------------------------------------
-- TRAVA: valor de fonte gratuita não pode ser sobrescrito por quem não é fonte gratuita.
-- "Quem grava" é identificado pela execução: cargas de fonte aberta abrem a execução
-- com execucoes.fonte preenchida (fonte_iniciar); a IA abre execuções SEM fonte.
--   - Valor gratuito + gravação que não é de fonte gratuita mudando o conteúdo → ERRO.
--   - Retirar só a marca (sem mudar o conteúdo) é permitido: é o que
--     liberar_gratuitos_desatualizados() faz para a IA assumir.
--   - Em toda gravação que muda conteúdo, a marca passa a refletir quem gravou.
-- Etapa da IA: grave com execucao_id de uma execução SEM fonte; não precisa (nem
-- adianta) mexer em fonte_gratuita.
-- ---------------------------------------------------------------------
create or replace function public.valores_protege_gratuito()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_livre   boolean;
  v_mudou   boolean;
begin
  v_livre := new.execucao_id is not null
             and exists (select 1 from public.execucoes e where e.id = new.execucao_id and e.fonte is not null);

  if tg_op = 'INSERT' then
    v_mudou := new.status = 'publicado';
  else
    v_mudou := new.valor_num       is distinct from old.valor_num
            or new.valor_texto     is distinct from old.valor_texto
            or new.valor_exibicao  is distinct from old.valor_exibicao
            or new.fonte_nome      is distinct from old.fonte_nome
            or new.data_referencia is distinct from old.data_referencia
            or (new.status is distinct from old.status and new.status <> 'publicado');

    if old.fonte_gratuita and v_mudou and not v_livre then
      raise exception 'Valor de fonte gratuita (município %, indicador %) não pode ser sobrescrito pela IA',
                      new.municipio_id, new.indicador_id using errcode = '42501';
    end if;
  end if;

  if v_mudou then
    new.fonte_gratuita := v_livre;
  end if;
  return new;
end;
$$;

drop trigger if exists valores_protege_gratuito on public.valores;
create trigger valores_protege_gratuito before insert or update on public.valores
  for each row execute function public.valores_protege_gratuito();

-- ---------------------------------------------------------------------
-- REGRA de cobertura parcial: fonte gratuita que deixa de cobrir um município.
-- Só para indicadores de origem 'ia' (os de cobertura parcial, ex.: combustível
-- da ANP). Para cada indicador, a referência mais recente das fontes gratuitas é
-- max(data_referencia). Um valor gratuito com data_referencia mais de
-- N períodos atrás dela (N = configuracoes.fonte_gratuita.periodos_tolerados,
-- período = meses_por_periodo[chave] ou o padrão) perde a marca fonte_gratuita:
-- o valor continua no site até a IA coletar um novo.
-- Roda no fim de carregar_dados_abertos(); devolve quantos valores foram liberados.
-- ---------------------------------------------------------------------
create or replace function public.liberar_gratuitos_desatualizados()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cfg jsonb := coalesce((select valor from public.configuracoes where chave = 'fonte_gratuita'), '{}'::jsonb);
  v_n   integer;
begin
  with ref as (
    select v.indicador_id, i.chave, max(v.data_referencia) as mais_recente
      from public.valores v
      join public.indicadores i on i.id = v.indicador_id
     where v.fonte_gratuita and i.origem = 'ia' and v.data_referencia is not null
     group by v.indicador_id, i.chave
  )
  update public.valores v
     set fonte_gratuita = false
    from ref
   where v.indicador_id = ref.indicador_id
     and v.fonte_gratuita
     and v.data_referencia < ref.mais_recente - make_interval(months =>
           coalesce((v_cfg ->> 'periodos_tolerados')::int, 2)
         * coalesce((v_cfg #>> array['meses_por_periodo', ref.chave])::int,
                    (v_cfg #>> '{meses_por_periodo,padrao}')::int, 12));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ---------------------------------------------------------------------
-- Funções da fila da IA e da gravação (redefinidas: pulam / marcam fonte gratuita)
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
              and not coalesce(v.fonte_gratuita, false)   -- já tem dado de fonte gratuita: a IA pula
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
          and not coalesce(v.fonte_gratuita, false)   -- já tem dado de fonte gratuita: a IA pula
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
       fonte_nome, fonte_url, data_referencia, status, coletado_em, execucao_id, fonte_gratuita)
    select municipio_id, indicador_id, num, txt, exib, fonte_nome, fonte_url, ref, 'publicado', now(), p_execucao, true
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
           execucao_id     = excluded.execucao_id,
           fonte_gratuita  = true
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
-- Fontes de dados novas (painel → aba de atualização)
--   automatica = roda no banco (carregar_dados_abertos, pg_cron dia 5)
--                ou no GitHub Actions (scripts/, dia 6)
-- ---------------------------------------------------------------------
insert into public.fontes_dados (id, nome, url, indicadores, modo, frequencia, como_rodar, ordem) values
  ('ibge_salario', 'IBGE — Cadastro Central de Empresas: salário médio mensal em R$ (tabela 9509)',
   'https://sidra.ibge.gov.br/tabela/9509', array['salMed'], 'automatica', 'Mensal (pg_cron); o IBGE publica 1x por ano',
   'select public.carregar_dados_abertos();', 20),
  ('ibge_pib_setores', 'IBGE — PIB dos Municípios: participação dos setores no valor adicionado (tabela 5938)',
   'https://sidra.ibge.gov.br/tabela/5938', array['atividade_1','atividade_2','atividade_3','atividade_outras'], 'automatica',
   'Mensal (pg_cron); o IBGE publica 1x por ano (setores com ~2 anos de atraso)', 'select public.carregar_dados_abertos();', 21),
  ('ibge_desemprego', 'IBGE — Censo: taxa de desocupação = desocupados ÷ força de trabalho (tabela 6580)',
   'https://sidra.ibge.gov.br/tabela/6580', array['txDes'], 'automatica', 'Mensal (pg_cron); muda só a cada Censo',
   'select public.carregar_dados_abertos();', 22),
  ('ibge_arborizacao', 'IBGE — Censo: moradores com árvores no entorno do domicílio (tabela 6591)',
   'https://sidra.ibge.gov.br/tabela/6591', array['areaVerde'], 'automatica', 'Mensal (pg_cron); muda só a cada Censo',
   'select public.carregar_dados_abertos();', 23),
  ('ibge_esgoto_censo', 'IBGE — Censo: domicílios ligados à rede de esgoto (tabela 6805) — reserva do SINISA',
   'https://sidra.ibge.gov.br/tabela/6805', array['san'], 'automatica', 'Mensal (pg_cron); muda só a cada Censo',
   'select public.carregar_dados_abertos();', 24),
  ('atlas_idhm', 'Atlas do Desenvolvimento Humano (PNUD/Ipea/FJP) — IDHM, via IBGE Cidades (indicador 329756)',
   'http://www.atlasbrasil.org.br/ranking', array['idh'], 'automatica', 'Mensal (pg_cron); último IDHM municipal é de 2010',
   'select public.carregar_dados_abertos();', 25),
  ('rankings', 'Cálculo CompareCidades — rankings estado e Brasil (IDEB, homicídios, esgoto, desemprego)',
   null, array['rkEdEst','rkEdBr','rkSegEst','rkSegBr','rkSanEst','rkSanBr','rkEst','rkBr'], 'automatica',
   'Recalcula no fim de cada carga (pg_cron dia 5 e GitHub Actions dia 6)', 'select public.carga_rankings();', 26),
  ('tesouro_capag', 'Tesouro Nacional — CAPAG Municípios: endividamento (dívida consolidada ÷ receita corrente líquida)',
   'https://www.tesourotransparente.gov.br/ckan/dataset/capag-municipios', array['divida_publica'], 'automatica',
   'mensal (GitHub Actions, dia 6); o Tesouro atualiza ~3x por ano', 'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script tesouro-capag.js)', 30),
  ('datasus_vitais', 'DATASUS — SINASC e SIM (TabNet): natalidade, mortalidade e homicídios por município de residência',
   'http://tabnet.datasus.gov.br/cgi/deftohtm.exe?sim/cnv/obt10br.def', array['natal','mort','hom'], 'automatica',
   'mensal (GitHub Actions, dia 6); ano definitivo novo ~1x por ano', 'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script datasus-vitais.js)', 31),
  ('cnes_hospitais', 'DATASUS — CNES: hospitais ativos públicos e particulares',
   'https://cnes.datasus.gov.br', array['hospPub','hospPriv'], 'automatica', 'mensal (GitHub Actions, dia 6)',
   'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script cnes-hospitais.js)', 32),
  ('inep_ideb', 'INEP — IDEB anos iniciais, rede pública',
   'https://www.gov.br/inep/pt-br/areas-de-atuacao/pesquisas-estatisticas-e-indicadores/ideb/resultados', array['ideb'], 'automatica',
   'mensal (GitHub Actions, dia 6); edição nova a cada 2 anos', 'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script inep-ideb.js)', 33),
  ('inep_escolas', 'INEP — Censo Escolar: escolas de educação básica regular em atividade',
   'https://www.gov.br/inep/pt-br/acesso-a-informacao/dados-abertos/microdados/censo-escolar', array['escPub','escPriv'], 'automatica',
   'mensal (GitHub Actions, dia 6); o INEP publica 1x por ano', 'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script inep-escolas.js)', 34),
  ('inep_superior', 'INEP — Censo da Educação Superior: instituições com graduação presencial no município',
   'https://www.gov.br/inep/pt-br/acesso-a-informacao/dados-abertos/microdados/censo-da-educacao-superior', array['facPub','facPriv'], 'automatica',
   'mensal (GitHub Actions, dia 6); o INEP publica 1x por ano', 'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script inep-superior.js)', 35),
  ('sinisa_esgoto', 'SINISA (Ministério das Cidades) — atendimento da população com rede coletora de esgoto (IES0001)',
   'https://www.gov.br/cidades/pt-br/acesso-a-informacao/acoes-e-programas/saneamento/sinisa/resultados-sinisa', array['san'], 'automatica',
   'mensal (GitHub Actions, dia 6); o SINISA publica 1x por ano', 'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script sinisa-esgoto.js)', 36),
  ('ibge_munic_guarda', 'IBGE — MUNIC: efetivo da guarda municipal',
   'https://ftp.ibge.gov.br/Perfil_Municipios/', array['efet'], 'automatica', 'mensal (GitHub Actions, dia 6); tema em edições alternadas da MUNIC',
   'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script ibge-munic.js)', 37),
  ('ibge_munic_cultura', 'IBGE — MUNIC: bibliotecas públicas mantidas pela prefeitura',
   'https://ftp.ibge.gov.br/Perfil_Municipios/', array['bib'], 'automatica', 'mensal (GitHub Actions, dia 6); tema em edições alternadas da MUNIC',
   'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script ibge-munic.js)', 38),
  ('ancine_cinemas', 'ANCINE — salas de exibição e complexos: cinemas em funcionamento',
   'https://dados.ancine.gov.br/dados-abertos/salas-de-exibicao-e-complexos.csv', array['cine'], 'automatica', 'mensal (GitHub Actions, dia 6)',
   'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script ancine-cinemas.js)', 39),
  ('anac_aeroportos', 'ANAC — aeródromos públicos + Voo Regular Ativo (VRA): aeroportos com voo regular nos últimos 12 meses',
   'https://www.gov.br/anac/pt-br/acesso-a-informacao/dados-abertos', array['aero'], 'automatica', 'mensal (GitHub Actions, dia 6)',
   'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script anac-aeroportos.js)', 40),
  ('inmet_clima', 'INMET — Normais Climatológicas 1991–2020: temperatura mínima e máxima por estação do ano (estação mais próxima)',
   'https://portal.inmet.gov.br/normais', array['climPri','climVer','climOut','climInv'], 'automatica', 'mensal (GitHub Actions, dia 6); normais mudam a cada 30 anos',
   'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script inmet-clima.js)', 41),
  ('anp_combustiveis', 'ANP — Levantamento de Preços de Combustíveis (mensal por município) — PARCIAL: ~420 municípios; o resto fica para a IA',
   'https://www.gov.br/anp/pt-br/assuntos/precos-e-defesa-da-concorrencia/precos/precos-revenda-e-de-distribuicao-combustiveis/serie-historica-do-levantamento-de-precos',
   array['cGas','cAlc'], 'automatica', 'mensal (GitHub Actions, dia 6)',
   'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script anp-combustiveis.js)', 42),
  ('dieese_cesta', 'DIEESE — Cesta Básica — PARCIAL: 27 capitais + Macaé; o resto fica para a IA',
   'https://www.dieese.org.br/cesta/', array['cCesta'], 'automatica', 'mensal (GitHub Actions, dia 6)',
   'GitHub → Actions → "Cargas de dados abertos" → Run workflow (script dieese-cesta.js)', 43)
on conflict (id) do update set
  nome = excluded.nome, url = excluded.url, indicadores = excluded.indicadores, modo = excluded.modo,
  frequencia = excluded.frequencia, como_rodar = excluded.como_rodar, ordem = excluded.ordem;

-- ---------------------------------------------------------------------
-- Catálogo: quem sai da IA (fonte aberta cobre todos os municípios)
-- ---------------------------------------------------------------------
update public.indicadores set origem = 'ibge', unidade = 'R$',
       fonte_sugerida = 'IBGE — Cadastro Central de Empresas (tabela 9509)' where chave = 'salMed';
update public.indicadores set origem = 'ibge', nome = 'Principal Atividade Econômica e seu %',
       fonte_sugerida = 'IBGE — PIB dos Municípios (tabela 5938)' where chave = 'atividade_1';
update public.indicadores set origem = 'ibge', nome = 'Segunda Atividade Econômica e seu %',
       fonte_sugerida = 'IBGE — PIB dos Municípios (tabela 5938)' where chave = 'atividade_2';
update public.indicadores set origem = 'ibge', nome = 'Terceira Atividade Econômica e seu %',
       fonte_sugerida = 'IBGE — PIB dos Municípios (tabela 5938)' where chave = 'atividade_3';
update public.indicadores set origem = 'ibge', nome = 'Outras Atividades Econômicas e seu %',
       fonte_sugerida = 'IBGE — PIB dos Municípios (tabela 5938)' where chave = 'atividade_outras';
update public.indicadores set origem = 'ibge', fonte_sugerida = 'IBGE — Censo 2022 (tabela 6580)' where chave = 'txDes';
update public.indicadores set origem = 'ibge', nome = 'Arborização (moradores com árvores no entorno)', unidade = '%', tipo = 'percentual',
       fonte_sugerida = 'IBGE — Censo 2022, entorno dos domicílios (tabela 6591)' where chave = 'areaVerde';
update public.indicadores set origem = 'dados_abertos', nome = 'IDH Municipal (IDHM)', unidade = 'Índice',
       fonte_sugerida = 'Atlas do Desenvolvimento Humano — PNUD/Ipea/FJP' where chave = 'idh';
update public.indicadores set origem = 'dados_abertos', nome = 'Dívida Pública (endividamento — CAPAG)', unidade = '% da RCL',
       fonte_sugerida = 'Tesouro Nacional — CAPAG Municípios' where chave = 'divida_publica';
update public.indicadores set origem = 'dados_abertos', unidade = 'por mil hab.', tipo = 'numero', faixa_min = 0, faixa_max = 60,
       fonte_sugerida = 'DATASUS — SINASC' where chave = 'natal';
update public.indicadores set origem = 'dados_abertos', unidade = 'por mil hab.', tipo = 'numero', faixa_min = 0, faixa_max = 40,
       fonte_sugerida = 'DATASUS — SIM' where chave = 'mort';
update public.indicadores set origem = 'dados_abertos', nome = 'Homicídios por 100 mil Habitantes', unidade = 'por 100 mil hab.',
       tipo = 'numero', faixa_min = 0, faixa_max = 300, fonte_sugerida = 'DATASUS — SIM (agressões X85–Y09)' where chave = 'hom';
update public.indicadores set origem = 'dados_abertos', nome = 'Hospitais Públicos', fonte_sugerida = 'DATASUS — CNES' where chave = 'hospPub';
update public.indicadores set origem = 'dados_abertos', nome = 'Hospitais Particulares', fonte_sugerida = 'DATASUS — CNES' where chave = 'hospPriv';
update public.indicadores set origem = 'dados_abertos', fonte_sugerida = 'INEP — IDEB' where chave = 'ideb';
update public.indicadores set origem = 'dados_abertos', fonte_sugerida = 'INEP — Censo Escolar' where chave = 'escPub';
update public.indicadores set origem = 'dados_abertos', nome = 'Escolas e Colégios Particulares', fonte_sugerida = 'INEP — Censo Escolar' where chave = 'escPriv';
update public.indicadores set origem = 'dados_abertos', fonte_sugerida = 'INEP — Censo da Educação Superior' where chave in ('facPub', 'facPriv');
update public.indicadores set origem = 'dados_abertos', unidade = '%', fonte_sugerida = 'SINISA / IBGE Censo 2022' where chave = 'san';
update public.indicadores set origem = 'dados_abertos', nome = 'Guarda Municipal (efetivo por habitante)', unidade = 'Texto',
       fonte_sugerida = 'IBGE — MUNIC' where chave = 'efet';
update public.indicadores set origem = 'dados_abertos', nome = 'Bibliotecas Públicas Municipais', fonte_sugerida = 'IBGE — MUNIC' where chave = 'bib';
update public.indicadores set origem = 'dados_abertos', fonte_sugerida = 'ANCINE' where chave = 'cine';
update public.indicadores set origem = 'dados_abertos', nome = 'Aeroporto com Voo Regular', fonte_sugerida = 'ANAC' where chave = 'aero';
update public.indicadores set origem = 'dados_abertos', nome = 'Mínima e Máxima Primavera', fonte_sugerida = 'INMET — Normais 1991–2020' where chave = 'climPri';
update public.indicadores set origem = 'dados_abertos', nome = 'Mínima e Máxima Verão',     fonte_sugerida = 'INMET — Normais 1991–2020' where chave = 'climVer';
update public.indicadores set origem = 'dados_abertos', nome = 'Mínima e Máxima Outono',    fonte_sugerida = 'INMET — Normais 1991–2020' where chave = 'climOut';
update public.indicadores set origem = 'dados_abertos', nome = 'Mínima e Máxima Inverno',   fonte_sugerida = 'INMET — Normais 1991–2020' where chave = 'climInv';
update public.indicadores set origem = 'dados_abertos', fonte_sugerida = 'Cálculo CompareCidades (rankings)'
 where chave in ('rkEdEst', 'rkEdBr', 'rkSegEst', 'rkSegBr', 'rkSanEst', 'rkSanBr', 'rkEst', 'rkBr');
update public.indicadores set nome = 'Ranking Desemprego Estado' where chave = 'rkEst';
update public.indicadores set nome = 'Ranking Desemprego Brasil' where chave = 'rkBr';
update public.indicadores set unidade = 'Posição' where chave in ('rkEdBr', 'rkSanEst', 'rkSanBr');

-- Cobertura PARCIAL (continuam 'ia'; a IA pula quem já tem dado gratuito):
--   cGas, cAlc (ANP ~420 municípios) e cCesta (DIEESE, capitais)
update public.indicadores set fonte_sugerida = 'ANP (municípios pesquisados) / IA no restante' where chave in ('cGas', 'cAlc');
update public.indicadores set fonte_sugerida = 'DIEESE (capitais) / IA no restante' where chave = 'cCesta';

-- "coletando…" antigo de indicadores que saíram da IA
delete from public.valores v
 using public.indicadores i
 where i.id = v.indicador_id and i.origem <> 'ia' and v.status = 'coletando';

-- ---------------------------------------------------------------------
-- Permissões
-- ---------------------------------------------------------------------
revoke execute on function
  public.valores_protege_gratuito(),
  public.liberar_gratuitos_desatualizados()
from public, anon, authenticated;
