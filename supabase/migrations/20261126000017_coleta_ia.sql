-- =====================================================================
-- CompareCidades · Migration 17 · COLETA COM IA
--
-- 1. Configurações: coleta_ia (provedor de busca, modelo, limites, validação),
--    precos_ia (tabela de preços editável) e temperatura (regras novas).
-- 2. indicadores.tema_busca: agrupa indicadores numa mesma busca (ex.: 5 aluguéis).
-- 3. execucoes: buscas, provedor_busca e status 'limite_atingido'.
-- 4. Temperatura: a cidade só fica ativa com N pesquisas em X dias; idade mínima
--    por grupo para a coleta sob demanda (atualizar_temperaturas, registrar_pesquisa,
--    enfileirar_agendadas redefinidas).
-- 5. Funções da Edge Function "coletar" (só service_role): pegar lote da fila,
--    contexto, iniciar/finalizar execução, gravar itens (validação + revisão +
--    trava de fonte gratuita) e concluir item.
-- 6. Piloto: tabelas piloto_rodadas, piloto_tarefas, piloto_resultados (não publica).
-- 7. Painel: coleta_painel(), piloto_criar(), piloto_resumo().
-- 8. Agendamento (pg_cron): disparo da Edge Function a cada minuto via pg_net com
--    segredo guardado no Vault, e rotina diária enfileirar_agendadas().
-- Pode rodar de novo sem duplicar nada e sem apagar o que o admin ajustou.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Configurações (valores do admin têm prioridade: padrão || atual)
-- ---------------------------------------------------------------------
insert into public.configuracoes (chave, valor, descricao) values
  ('coleta_ia', '{}'::jsonb, 'Coleta com IA: provedor de busca, modelo, limites e regras de validação.'),
  ('precos_ia', '{}'::jsonb, 'Tabela de preços usada para calcular o custo de cada execução (editável no painel). Confira os preços no site de cada provedor.')
on conflict (chave) do nothing;

update public.configuracoes c
   set valor = '{
     "busca": "claude_web_search",
     "modelo": "claude-haiku-5-5",
     "max_buscas_por_cidade": 10,
     "max_buscas_por_tema": 3,
     "resultados_por_busca": 6,
     "itens_por_execucao": 3,
     "limite_gasto_mensal_usd": 20,
     "publicar_primeira_coleta": true,
     "revisar_mudanca_texto": true,
     "confianca_minima": 0.5,
     "exigir_data_referencia": false,
     "idade_max_fonte_dias": {"padrao": 1095, "mensal": 730, "custo_anual": 1095, "anual": 1825, "fixo": null, "eventual": null},
     "piloto_combinacoes": [
       {"rotulo": "Gemini + Google Search", "busca": "gemini_grounding", "modelo": "gemini-2.5-flash"},
       {"rotulo": "Serper + Claude Haiku 5.5", "busca": "serper", "modelo": "claude-haiku-5-5"},
       {"rotulo": "Claude Haiku 5.5 + web search", "busca": "claude_web_search", "modelo": "claude-haiku-5-5"}
     ],
     "piloto_cidades": [["Jundiaí", "SP"], ["São Paulo", "SP"], ["Alfenas", "MG"], ["Borá", "SP"], ["Paraisópolis", "MG"]]
   }'::jsonb
   -- herda da configuração antiga ("coleta") o que o admin já tinha ajustado
   || coalesce((select jsonb_strip_nulls(jsonb_build_object(
          'limite_gasto_mensal_usd', o.valor -> 'limite_gasto_mensal_usd',
          'publicar_primeira_coleta', o.valor -> 'publicar_primeira_coleta',
          'revisar_mudanca_texto', o.valor -> 'revisar_mudanca_texto'))
        from public.configuracoes o where o.chave = 'coleta'), '{}'::jsonb)
   || c.valor
 where c.chave = 'coleta_ia';

update public.configuracoes c
   set valor = '{
     "busca": {
       "serper":            {"usd_por_mil": 1.00,  "gratis_mes": 0},
       "brave":             {"usd_por_mil": 5.00,  "gratis_mes": 0},
       "tavily":            {"usd_por_mil": 8.00,  "gratis_mes": 1000},
       "exa":               {"usd_por_mil": 5.00,  "gratis_mes": 0},
       "claude_web_search": {"usd_por_mil": 10.00, "gratis_mes": 0},
       "gemini_grounding":  {"usd_por_mil": 35.00, "gratis_mes": 0}
     },
     "modelos": {
       "claude-haiku-5-5":      {"entrada_usd_por_milhao": 0.10, "saida_usd_por_milhao": 0.50},
       "claude-sonnet-5-5":     {"entrada_usd_por_milhao": 2.00, "saida_usd_por_milhao": 10.00},
       "gemini-2.5-flash":      {"entrada_usd_por_milhao": 0.30, "saida_usd_por_milhao": 2.50},
       "gemini-2.5-flash-lite": {"entrada_usd_por_milhao": 0.10, "saida_usd_por_milhao": 0.40}
     }
   }'::jsonb || c.valor
 where c.chave = 'precos_ia';

update public.configuracoes c
   set valor = '{
     "ativa_dias": 30,
     "morna_dias": 180,
     "multiplicador_morna": 2,
     "pesquisas_para_ativar": 3,
     "janela_ativacao_dias": 30,
     "idade_minima_sob_demanda_dias": {"fixo": null, "eventual": null, "anual": 365, "custo_anual": 365, "mensal": 90}
   }'::jsonb || c.valor,
       descricao = 'Ativa: prioritária ou N pesquisas (sessões distintas) nos últimos X dias. Morna: N pesquisas nos últimos morna_dias (intervalo × multiplicador). Fria: fora da rotina. idade_minima_sob_demanda_dias: por grupo, idade do dado para recoletar quando alguém pesquisa (null = só se faltar).'
 where c.chave = 'temperatura';

update public.configuracoes
   set descricao = 'SUBSTITUÍDA por "coleta_ia" (migration 17). Mantida só por histórico.'
 where chave = 'coleta';

-- ---------------------------------------------------------------------
-- 2. Tema de busca dos indicadores da IA (editável; mesmo tema = mesma busca)
-- ---------------------------------------------------------------------
alter table public.indicadores add column if not exists tema_busca text;

update public.indicadores i set tema_busca = t.tema
  from (values
    ('fundacao', 'história fundação emancipação do município'),
    ('faixa_cep', 'faixa de CEP do município'),
    ('atracoes', 'pontos turísticos e atrações'),
    ('melhor_regiao', 'melhores bairros e regiões para morar'),
    ('empresas', 'maiores empresas empregadoras'),
    ('saudeIdx', 'índice de desempenho da saúde municipal'),
    ('ioeb', 'IOEB índice de oportunidades da educação'),
    ('crim', 'segurança pública criminalidade e delegacias'),
    ('del', 'segurança pública criminalidade e delegacias'),
    ('iqar', 'qualidade do ar IQAr'),
    ('parq', 'quantidade de parques shoppings e teatros'),
    ('shop', 'quantidade de parques shoppings e teatros'),
    ('teat', 'quantidade de parques shoppings e teatros'),
    ('cCasa1', 'preço médio do aluguel de casas e apartamentos'),
    ('cCasa2', 'preço médio do aluguel de casas e apartamentos'),
    ('cCasa3', 'preço médio do aluguel de casas e apartamentos'),
    ('cApto2', 'preço médio do aluguel de casas e apartamentos'),
    ('cApto3', 'preço médio do aluguel de casas e apartamentos'),
    ('cAgua', 'valor médio das contas de água energia e internet'),
    ('cEnergia', 'valor médio das contas de água energia e internet'),
    ('cNet', 'valor médio das contas de água energia e internet'),
    ('cGas', 'preço da gasolina e do etanol nos postos'),
    ('cAlc', 'preço da gasolina e do etanol nos postos'),
    ('cOniM', 'tarifa da passagem de ônibus municipal e intermunicipal'),
    ('cOniI', 'tarifa da passagem de ônibus municipal e intermunicipal'),
    ('cCesta', 'preço da cesta básica e do prato feito'),
    ('cPf', 'preço da cesta básica e do prato feito'),
    ('cIpva', 'IPVA e seguro de carro popular'),
    ('cSeg', 'IPVA e seguro de carro popular'),
    ('cPlano', 'preço de plano de saúde e consultas particulares'),
    ('cMed', 'preço de plano de saúde e consultas particulares'),
    ('cDent', 'preço de plano de saúde e consultas particulares'),
    ('cVet', 'preço de plano de saúde e consultas particulares'),
    ('eJard', 'mensalidade de escola particular'),
    ('ePre', 'mensalidade de escola particular'),
    ('eFund', 'mensalidade de escola particular'),
    ('eMedio', 'mensalidade de escola particular'),
    ('fAdm', 'mensalidade de faculdade particular'),
    ('fEng', 'mensalidade de faculdade particular'),
    ('fMed', 'mensalidade de faculdade particular')
  ) as t(chave, tema)
 where i.chave = t.chave and i.tema_busca is null;

-- ---------------------------------------------------------------------
-- 3. Execuções: buscas, provedor e o status 'limite_atingido'
-- ---------------------------------------------------------------------
alter table public.execucoes add column if not exists buscas integer not null default 0;
alter table public.execucoes add column if not exists provedor_busca text;
alter table public.execucoes drop constraint if exists execucoes_status_check;
alter table public.execucoes add constraint execucoes_status_check
  check (status in ('rodando', 'sucesso', 'parcial', 'erro', 'limite_gasto', 'limite_atingido', 'sem_novidade'));
create index if not exists execucoes_ia_mes_idx on public.execucoes (inicio) where fonte is null;

-- ---------------------------------------------------------------------
-- 6. Piloto (modo teste: grava aqui, nunca em valores)
-- ---------------------------------------------------------------------
create table if not exists public.piloto_rodadas (
  id            bigint generated always as identity primary key,
  combinacoes   jsonb not null,
  municipios    integer[] not null,
  criado_por    uuid references auth.users(id) on delete set null,
  criado_em     timestamptz not null default now()
);

create table if not exists public.piloto_tarefas (
  id              bigint generated always as identity primary key,
  rodada_id       bigint not null references public.piloto_rodadas(id) on delete cascade,
  rotulo          text not null,
  busca           text not null,
  modelo          text not null,
  municipio_id    integer not null references public.municipios(id) on delete cascade,
  grupo_id        smallint not null references public.grupos(id) on delete cascade,
  status          text not null default 'pendente' check (status in ('pendente', 'processando', 'concluida', 'erro')),
  erro            text,
  buscas          integer not null default 0,
  tokens_entrada  integer not null default 0,
  tokens_saida    integer not null default 0,
  custo_usd       numeric(10,4) not null default 0,
  tempo_ms        integer not null default 0,
  iniciado_em     timestamptz,
  concluido_em    timestamptz
);
create index if not exists piloto_tarefas_rodada_idx on public.piloto_tarefas (rodada_id, status);

create table if not exists public.piloto_resultados (
  id               bigint generated always as identity primary key,
  rodada_id        bigint not null references public.piloto_rodadas(id) on delete cascade,
  tarefa_id        bigint not null references public.piloto_tarefas(id) on delete cascade,
  rotulo           text not null,
  municipio_id     integer not null references public.municipios(id) on delete cascade,
  indicador_id     smallint not null references public.indicadores(id) on delete cascade,
  valor_num        numeric,
  valor_texto      text,
  valor_exibicao   text,
  fonte_nome       text,
  fonte_url        text,
  data_referencia  date,
  confianca        numeric,
  situacao         text not null check (situacao in ('valido', 'invalido', 'ausente')),
  motivo           text,
  criado_em        timestamptz not null default now()
);
create index if not exists piloto_resultados_rodada_idx on public.piloto_resultados (rodada_id, indicador_id);

alter table public.piloto_rodadas    enable row level security;
alter table public.piloto_tarefas    enable row level security;
alter table public.piloto_resultados enable row level security;
drop policy if exists piloto_rodadas_admin on public.piloto_rodadas;
drop policy if exists piloto_tarefas_admin on public.piloto_tarefas;
drop policy if exists piloto_resultados_admin on public.piloto_resultados;
create policy piloto_rodadas_admin    on public.piloto_rodadas    for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy piloto_tarefas_admin    on public.piloto_tarefas    for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy piloto_resultados_admin on public.piloto_resultados for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- ---------------------------------------------------------------------
-- Auxiliares
-- ---------------------------------------------------------------------
-- número vindo como texto ("1234.5"); qualquer outra coisa vira null
create or replace function public.numero_seguro(p text)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case when trim(p) ~ '^-?[0-9]+(\.[0-9]+)?$' then trim(p)::numeric end;
$$;

create or replace function public.data_segura(p text)
returns date
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p is null or trim(p) !~ '^[0-9]{4}-[0-9]{2}(-[0-9]{2})?$' then return null; end if;
  return (case when length(trim(p)) = 7 then trim(p) || '-01' else trim(p) end)::date;
exception when others then
  return null;
end;
$$;

-- Texto exibido no site, no padrão brasileiro (independe do locale do banco)
create or replace function public.formatar_valor(p_tipo text, p_unidade text, p_num numeric, p_txt text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_tipo in ('texto', 'faixa') or p_num is null then nullif(trim(p_txt), '')
    when p_tipo = 'moeda' then 'R$ ' || translate(to_char(round(p_num, 2), 'FM999,999,999,990.00'), ',.', '.,')
    when p_tipo = 'percentual' then translate(to_char(round(p_num, 1), 'FM999,990.0'), ',.', '.,') || '%'
    when p_tipo = 'posicao' then round(p_num)::text || 'º'
    when p_unidade = 'Ano' then round(p_num)::text
    when p_num = trunc(p_num) then translate(to_char(p_num, 'FM999,999,999,990'), ',', '.')
    else translate(to_char(round(p_num, 2), 'FM999,999,999,990.00'), ',.', '.,')
  end;
$$;

-- Validação de um item vindo da IA. Devolve o motivo (texto) ou null se válido.
create or replace function public.coleta_validar(p_ind public.indicadores, p_item jsonb, p_idade_max_dias integer, p_exigir_data boolean)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_num  numeric := public.numero_seguro(p_item ->> 'valor_num');
  v_txt  text    := nullif(trim(p_item ->> 'valor_texto'), '');
  v_url  text    := nullif(trim(p_item ->> 'fonte_url'), '');
  v_dtxt text    := nullif(trim(p_item ->> 'data_referencia'), '');
  v_data date    := public.data_segura(p_item ->> 'data_referencia');
  v_hoje date    := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if p_ind.tipo in ('moeda', 'numero', 'percentual', 'posicao') then
    if v_num is null then return 'sem valor numérico'; end if;
    if p_ind.faixa_min is not null and v_num < p_ind.faixa_min then
      return format('valor %s abaixo do mínimo da faixa (%s)', v_num, p_ind.faixa_min);
    end if;
    if p_ind.faixa_max is not null and v_num > p_ind.faixa_max then
      return format('valor %s acima do máximo da faixa (%s)', v_num, p_ind.faixa_max);
    end if;
    if p_ind.tipo = 'posicao' and v_num < 1 then return 'posição menor que 1'; end if;
  else
    if v_txt is null then return 'sem texto'; end if;
    if length(v_txt) > 500 then return 'texto com mais de 500 caracteres'; end if;
    if p_ind.chave = 'faixa_cep' and v_txt !~ '^[0-9]{5}-?[0-9]{3} a [0-9]{5}-?[0-9]{3}$' then
      return 'faixa de CEP fora do formato 00000-000 a 00000-000';
    end if;
  end if;

  if v_url is null then return 'sem fonte_url'; end if;
  if v_url !~* '^https?://[^[:space:]/]+\.[^[:space:]]+$' then return 'fonte_url não é um link http(s) válido'; end if;

  if v_dtxt is not null and v_data is null then return format('data_referencia inválida (%s)', v_dtxt); end if;
  if v_data is null and p_exigir_data then return 'sem data_referencia'; end if;
  if v_data > v_hoje then return format('data_referencia no futuro (%s)', v_data); end if;
  if v_data is not null and p_idade_max_dias is not null and v_data < v_hoje - p_idade_max_dias then
    return format('dado antigo demais (%s; máximo %s dias)', v_data, p_idade_max_dias);
  end if;
  return null;
end;
$$;

-- O grupo precisa de coleta para a cidade? (pula indicadores de fonte gratuita)
--   p_idade_dias null → só se faltar dado (ou erro com mais de 30 dias)
--   p_idade_dias N    → também se a última tentativa tiver mais de N dias
create or replace function public.grupo_precisa_coleta(p_municipio integer, p_grupo smallint, p_idade_dias integer)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
      from public.indicadores i
      left join public.valores v on v.indicador_id = i.id and v.municipio_id = p_municipio
     where i.grupo_id = p_grupo and i.origem = 'ia' and i.ativo
       and not coalesce(v.fonte_gratuita, false)
       and (v.municipio_id is null
            or v.coletado_em is null
            or (p_idade_dias is not null and v.coletado_em < now() - make_interval(days => p_idade_dias))
            or (v.status <> 'publicado' and v.coletado_em < now() - make_interval(days => coalesce(p_idade_dias, 30))))
  );
$$;

create or replace function public.coleta_ia_ativa()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((select (valor #>> '{}')::boolean from public.configuracoes where chave = 'coleta_ia_ativa'), false);
$$;

-- ---------------------------------------------------------------------
-- 4. Temperatura com regras configuráveis
--   ativa : prioritária, ou ≥ N pesquisas (sessões distintas) nos últimos
--           janela_ativacao_dias e a última há no máximo ativa_dias
--   morna : ≥ N pesquisas nos últimos morna_dias
--   fria  : o resto (fora da rotina; coleta só sob demanda)
-- ---------------------------------------------------------------------
create or replace function public.atualizar_temperaturas(p_municipio integer default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ativa   integer := public.cfg_int('temperatura', 'ativa_dias', 30);
  v_morna   integer := public.cfg_int('temperatura', 'morna_dias', 180);
  v_minimo  integer := greatest(public.cfg_int('temperatura', 'pesquisas_para_ativar', 3), 1);
  v_janela  integer := public.cfg_int('temperatura', 'janela_ativacao_dias', 30);
  v_n       integer;
begin
  with ev as (
    select x.mun, x.chave, x.criado_em
      from (select e.municipio_a as mun, coalesce(e.sessao, e.id::text) as chave, e.criado_em
              from public.eventos_uso e
             where e.municipio_a is not null and e.criado_em >= now() - make_interval(days => greatest(v_janela, v_morna))
            union all
            select e.municipio_b, coalesce(e.sessao, e.id::text), e.criado_em
              from public.eventos_uso e
             where e.municipio_b is not null and e.criado_em >= now() - make_interval(days => greatest(v_janela, v_morna))) x
     where p_municipio is null or x.mun = p_municipio
  ),
  cont as (
    select mun,
           count(distinct chave) filter (where criado_em >= now() - make_interval(days => v_janela)) as n_janela,
           count(distinct chave) filter (where criado_em >= now() - make_interval(days => v_morna))  as n_morna
      from ev group by mun
  ),
  calc as (
    select m.id,
           case
             when m.prioritaria then 'ativa'
             when coalesce(c.n_janela, 0) >= v_minimo
                  and m.ultima_pesquisa >= now() - make_interval(days => v_ativa) then 'ativa'
             when coalesce(c.n_morna, 0) >= v_minimo
                  and m.ultima_pesquisa >= now() - make_interval(days => v_morna) then 'morna'
             else 'fria'
           end as nova
      from public.municipios m
      left join cont c on c.mun = m.id
     where (p_municipio is null and (m.temperatura <> 'fria' or c.mun is not null or m.prioritaria))
        or m.id = p_municipio
  )
  update public.municipios m
     set temperatura = calc.nova
    from calc
   where m.id = calc.id
     and m.temperatura is distinct from calc.nova;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Pesquisa de 1 ou 2 cidades (site).
-- 1. Conta a pesquisa (ignora repetição da mesma sessão em N min).
-- 2. Recalcula a temperatura da cidade (não vira "ativa" com uma pesquisa só).
-- 3. Com a coleta com IA ligada: grupo cujo dado falta ou é mais velho que a idade
--    mínima do grupo (temperatura.idade_minima_sob_demanda_dias) vai para a fila:
--    dentro do limite diário → sob demanda (prioridade 1); acima → rotina (3).
-- 4. Cria os campos faltantes como 'coletando' (o Realtime avisa o site).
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
  v_idades     jsonb   := coalesce((select valor -> 'idade_minima_sob_demanda_dias' from public.configuracoes where chave = 'temperatura'), '{}'::jsonb);
  v_ativa_ia   boolean := public.coleta_ia_ativa();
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

  update public.municipios set ultima_pesquisa = now() where id = any (v_ids);
  foreach v_id in array v_ids loop
    perform public.atualizar_temperaturas(v_id);
  end loop;

  if v_ativa_ia then
    foreach v_id in array v_ids loop
      select count(distinct f.municipio_id) into v_usadas
        from public.fila_coleta f
       where f.motivo = 'pesquisa' and f.criado_em >= v_hoje and f.municipio_id <> v_id;
      v_sob_dem := v_usadas < v_limite
                   or exists (select 1 from public.fila_coleta f
                               where f.motivo = 'pesquisa' and f.criado_em >= v_hoje and f.municipio_id = v_id);

      for g in
        select gr.id, gr.chave
          from public.grupos gr
         where gr.ativo
           and public.grupo_precisa_coleta(v_id, gr.id, (v_idades ->> gr.chave)::integer)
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
  end if;

  return jsonb_build_object(
    'registrado',             not v_dup,
    'coleta_ia_ativa',        v_ativa_ia,
    'sob_demanda',            v_enf,
    'rotina',                 v_rotina,
    'limite_diario_atingido', v_rotina > 0
  );
end;
$$;

-- Rotina diária: cidades ativas (intervalo do grupo) e mornas (intervalo × multiplicador).
-- Frias ficam de fora. Grupos sem intervalo (fixo, eventual) só entram se faltar dado.
-- Não reenfileira município × grupo que deu erro nos últimos 7 dias.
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
  if not public.coleta_ia_ativa() then return 0; end if;

  insert into public.fila_coleta (municipio_id, grupo_id, prioridade, motivo)
  select m.id, g.id, case m.temperatura when 'ativa' then 2 else 4 end, 'agendada'
    from public.municipios m
   cross join public.grupos g
   where m.temperatura in ('ativa', 'morna')
     and g.ativo
     and public.grupo_precisa_coleta(m.id, g.id,
           g.intervalo_dias * case when m.temperatura = 'morna' then v_mult else 1 end)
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
-- 5. Funções da Edge Function "coletar" (service_role)
-- ---------------------------------------------------------------------
create or replace function public.coleta_config()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'ativa',     public.coleta_ia_ativa(),
    'coleta_ia', coalesce((select valor from public.configuracoes where chave = 'coleta_ia'), '{}'::jsonb),
    'precos',    coalesce((select valor from public.configuracoes where chave = 'precos_ia'), '{}'::jsonb),
    'fila',      coalesce((select valor from public.configuracoes where chave = 'fila'), '{}'::jsonb),
    'buscas_mes', coalesce((
        select jsonb_object_agg(provedor_busca, total)
          from (select provedor_busca, sum(buscas) as total
                  from public.execucoes
                 where fonte is null and provedor_busca is not null
                   and inicio >= date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'
                 group by provedor_busca) b), '{}'::jsonb),
    'gasto_mes_usd', (
        select coalesce(sum(custo_usd), 0)
          from public.execucoes
         where fonte is null
           and inicio >= date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo')
      + (select coalesce(sum(custo_usd), 0)
           from public.piloto_tarefas
          where iniciado_em >= date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo')
  );
$$;

-- Pega até p_limite itens da fila (o mais urgente primeiro) e marca 'processando'.
-- Item que falhou espera 5 min × tentativas antes de voltar.
create or replace function public.coleta_pegar_lote(p_limite integer default 3)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer := public.cfg_int('fila', 'max_tentativas', 3);
  v     jsonb;
begin
  update public.fila_coleta
     set status = 'pendente', iniciado_em = null
   where status = 'processando' and iniciado_em < now() - interval '20 minutes';

  update public.fila_coleta
     set status = 'erro', concluido_em = now(),
         erro = coalesce(erro || ' — ', '') || 'desistiu após ' || tentativas || ' tentativas'
   where status = 'pendente' and tentativas >= v_max;

  with alvo as (
    select f.id
      from public.fila_coleta f
     where f.status = 'pendente'
       and (f.iniciado_em is null or f.iniciado_em < now() - make_interval(mins => 5 * f.tentativas))
     order by f.prioridade, f.criado_em
     limit greatest(coalesce(p_limite, 3), 1)
     for update skip locked
  ),
  marcados as (
    update public.fila_coleta f
       set status = 'processando', iniciado_em = now(), tentativas = f.tentativas + 1
      from alvo
     where f.id = alvo.id
    returning f.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'fila_id', mk.id, 'municipio_id', mk.municipio_id, 'grupo_id', mk.grupo_id,
           'motivo', mk.motivo, 'prioridade', mk.prioridade, 'tentativas', mk.tentativas)
           order by mk.prioridade, mk.criado_em), '[]'::jsonb)
    into v
    from marcados mk;
  return v;
end;
$$;

-- Tudo o que a IA precisa saber de uma cidade × grupo.
-- p_pular_recentes_horas: deixa de fora campos tentados há menos de N horas (quando uma
-- rodada parou no meio pelo limite de gasto/tempo, a próxima não paga de novo o que já veio).
create or replace function public.coleta_contexto(p_municipio integer, p_grupo smallint,
                                                  p_incluir_gratuitos boolean default false,
                                                  p_pular_recentes_horas integer default 0)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'municipio', (select jsonb_build_object('id', m.id, 'nome', m.nome, 'uf', e.sigla, 'estado', e.nome,
                                            'populacao', m.populacao, 'capital', m.capital)
                    from public.municipios m join public.estados e on e.id = m.estado_id where m.id = p_municipio),
    'grupo', (select jsonb_build_object('id', g.id, 'chave', g.chave, 'nome', g.nome,
                                        'limite_gasto_usd', g.limite_gasto_usd, 'limite_variacao_pct', g.limite_variacao_pct)
                from public.grupos g where g.id = p_grupo),
    'indicadores', coalesce((
      select jsonb_agg(jsonb_build_object(
               'chave', i.chave, 'nome', i.nome, 'unidade', i.unidade, 'tipo', i.tipo,
               'instrucao', i.instrucao_ia, 'fonte_sugerida', i.fonte_sugerida,
               'faixa_min', i.faixa_min, 'faixa_max', i.faixa_max,
               'tema', coalesce(i.tema_busca, i.subbloco),
               'valor_atual', case when v.status = 'publicado' then v.valor_exibicao end,
               'fonte_gratuita', coalesce(v.fonte_gratuita, false))
             order by i.ordem)
        from public.indicadores i
        left join public.valores v on v.indicador_id = i.id and v.municipio_id = p_municipio
       where i.grupo_id = p_grupo and i.origem = 'ia' and i.ativo
         and (p_incluir_gratuitos or not coalesce(v.fonte_gratuita, false))
         and (coalesce(p_pular_recentes_horas, 0) <= 0 or v.coletado_em is null
              or v.coletado_em < now() - make_interval(hours => p_pular_recentes_horas))), '[]'::jsonb)
  );
$$;

create or replace function public.coleta_iniciar_execucao(p_grupo smallint, p_origem text, p_modelo text, p_provedor text)
returns bigint
language sql
security definer
set search_path = ''
as $$
  insert into public.execucoes (grupo_id, origem, status, modelo, provedor_busca)
  values (p_grupo, case when p_origem in ('agendada', 'manual', 'sob_demanda') then p_origem else 'agendada' end,
          'rodando', p_modelo, p_provedor)
  returning id;
$$;

-- Grava o resultado de uma cidade. Para cada item:
--   indicador desconhecido / não é da IA → ignorado
--   valor de fonte gratuita → pulado (e a trava do banco impede gravar mesmo assim)
--   inválido → historico 'invalido' com motivo
--   primeira coleta → publica (se confiança ≥ mínima e publicar_primeira_coleta)
--   igual ao atual → historico 'sem_mudanca'
--   variação acima de grupos.limite_variacao_pct, texto mudou ou confiança baixa → 'pendente' (revisão)
--   senão → publica
-- p_ausentes: chaves pedidas que a IA não trouxe → historico 'invalido' ("não encontrado").
create or replace function public.coleta_gravar_itens(p_execucao bigint, p_municipio integer, p_itens jsonb, p_ausentes text[] default '{}')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cfg      jsonb := coalesce((select valor from public.configuracoes where chave = 'coleta_ia'), '{}'::jsonb);
  v_conf_min numeric := coalesce((v_cfg ->> 'confianca_minima')::numeric, 0);
  v_pub1     boolean := coalesce((v_cfg ->> 'publicar_primeira_coleta')::boolean, true);
  v_rev_txt  boolean := coalesce((v_cfg ->> 'revisar_mudanca_texto')::boolean, true);
  v_exigir   boolean := coalesce((v_cfg ->> 'exigir_data_referencia')::boolean, false);
  it         jsonb;
  ind        public.indicadores%rowtype;
  gr         public.grupos%rowtype;
  v          public.valores%rowtype;
  v_tem      boolean;
  v_motivo   text;
  v_num      numeric;
  v_txt      text;
  v_exib     text;
  v_ref      date;
  v_conf     numeric;
  v_var      numeric;
  v_igual    boolean;
  v_acao     text;
  v_idade    integer;
  v_chave    text;
  c          jsonb := '{"publicados":0,"pendentes":0,"invalidos":0,"sem_mudanca":0,"gratuitos":0,"ignorados":0,"ausentes":0,"bloqueados":0}'::jsonb;
begin
  for it in select * from jsonb_array_elements(coalesce(p_itens, '[]'::jsonb)) loop
    begin
      select * into ind from public.indicadores where chave = it ->> 'chave';
      if not found or ind.origem <> 'ia' or not ind.ativo then
        c := jsonb_set(c, '{ignorados}', to_jsonb((c ->> 'ignorados')::int + 1)); continue;
      end if;
      select * into gr from public.grupos where id = ind.grupo_id;
      select * into v from public.valores where municipio_id = p_municipio and indicador_id = ind.id for update;
      v_tem := found;
      if v_tem and v.fonte_gratuita then
        c := jsonb_set(c, '{gratuitos}', to_jsonb((c ->> 'gratuitos')::int + 1)); continue;
      end if;

      v_idade := case when (v_cfg -> 'idade_max_fonte_dias') ? gr.chave
                      then (v_cfg -> 'idade_max_fonte_dias' ->> gr.chave)::integer
                      else (v_cfg -> 'idade_max_fonte_dias' ->> 'padrao')::integer end;
      v_motivo := public.coleta_validar(ind, it, v_idade, v_exigir);
      v_num  := public.numero_seguro(it ->> 'valor_num');
      v_txt  := nullif(trim(it ->> 'valor_texto'), '');
      v_ref  := public.data_segura(it ->> 'data_referencia');
      v_conf := public.numero_seguro(it ->> 'confianca');
      if v_conf > 1 and v_conf <= 100 then v_conf := v_conf / 100; end if;
      if ind.tipo in ('texto', 'faixa') then v_num := null; end if;
      v_exib := public.formatar_valor(ind.tipo, ind.unidade, v_num, v_txt);

      if v_motivo is not null then
        insert into public.historico (municipio_id, indicador_id, execucao_id, valor_anterior_num, valor_anterior_texto,
               valor_anterior_exibicao, valor_novo_num, valor_novo_texto, valor_novo_exibicao, fonte_nome, fonte_url,
               data_referencia, status, motivo)
        values (p_municipio, ind.id, p_execucao, v.valor_num, v.valor_texto, v.valor_exibicao, v_num,
                coalesce(v_txt, it ->> 'valor_num'), v_exib, it ->> 'fonte_nome', left(it ->> 'fonte_url', 1000),
                v_ref, 'invalido', v_motivo);
        if not v_tem or v.status <> 'publicado' then
          insert into public.valores (municipio_id, indicador_id, status, coletado_em, execucao_id)
          values (p_municipio, ind.id, 'erro', now(), p_execucao)
          on conflict (municipio_id, indicador_id) do update
             set status = 'erro', coletado_em = now(), execucao_id = excluded.execucao_id;
        end if;
        c := jsonb_set(c, '{invalidos}', to_jsonb((c ->> 'invalidos')::int + 1)); continue;
      end if;

      -- decisão
      v_var := null; v_igual := false;
      if not v_tem or v.status <> 'publicado' then
        v_acao := case when not v_pub1 then 'pendente:primeira coleta (publicação automática desligada)'
                       when coalesce(v_conf, 1) < v_conf_min then format('pendente:confiança %s abaixo da mínima %s', v_conf, v_conf_min)
                       else 'publicar' end;
      else
        if ind.tipo in ('texto', 'faixa') then
          v_igual := lower(trim(coalesce(v.valor_texto, v.valor_exibicao, ''))) = lower(v_txt);
        else
          v_igual := v.valor_num = v_num;
          v_var := case when v.valor_num is null then null
                        when v.valor_num = 0 then case when v_num = 0 then 0 end
                        else round((v_num - v.valor_num) / abs(v.valor_num) * 100, 3) end;
        end if;
        v_acao := case
          when v_igual then 'sem_mudanca'
          when coalesce(v_conf, 1) < v_conf_min then format('pendente:confiança %s abaixo da mínima %s', v_conf, v_conf_min)
          when ind.tipo not in ('texto', 'faixa') and (v_var is null or abs(v_var) > gr.limite_variacao_pct)
            then format('pendente:variação de %s%% acima do limite de %s%% do grupo', coalesce(round(v_var, 1)::text, '?'), gr.limite_variacao_pct)
          when ind.tipo in ('texto', 'faixa') and v_rev_txt then 'pendente:texto mudou'
          else 'publicar' end;
      end if;

      if v_acao = 'sem_mudanca' then
        insert into public.historico (municipio_id, indicador_id, execucao_id, valor_anterior_num, valor_anterior_texto,
               valor_anterior_exibicao, valor_novo_num, valor_novo_texto, valor_novo_exibicao, variacao_pct,
               fonte_nome, fonte_url, data_referencia, status)
        values (p_municipio, ind.id, p_execucao, v.valor_num, v.valor_texto, v.valor_exibicao, v_num, v_txt, v_exib,
                coalesce(v_var, 0), it ->> 'fonte_nome', left(it ->> 'fonte_url', 1000), v_ref, 'sem_mudanca');
        update public.valores set coletado_em = now(), execucao_id = p_execucao
         where municipio_id = p_municipio and indicador_id = ind.id;
        c := jsonb_set(c, '{sem_mudanca}', to_jsonb((c ->> 'sem_mudanca')::int + 1));

      elsif v_acao like 'pendente:%' then
        -- um pendente por campo: o mais novo substitui o anterior
        update public.historico
           set status = 'rejeitado', revisado_em = now(), obs = 'substituído por coleta mais nova'
         where municipio_id = p_municipio and indicador_id = ind.id and status = 'pendente';
        insert into public.historico (municipio_id, indicador_id, execucao_id, valor_anterior_num, valor_anterior_texto,
               valor_anterior_exibicao, valor_novo_num, valor_novo_texto, valor_novo_exibicao, variacao_pct,
               fonte_nome, fonte_url, data_referencia, status, motivo)
        values (p_municipio, ind.id, p_execucao, v.valor_num, v.valor_texto, v.valor_exibicao, v_num, v_txt, v_exib,
                v_var, it ->> 'fonte_nome', left(it ->> 'fonte_url', 1000), v_ref, 'pendente', substr(v_acao, 10));
        if v_tem and v.status = 'publicado' then
          update public.valores set coletado_em = now() where municipio_id = p_municipio and indicador_id = ind.id;
        else
          insert into public.valores (municipio_id, indicador_id, status, coletado_em, execucao_id)
          values (p_municipio, ind.id, 'erro', now(), p_execucao)
          on conflict (municipio_id, indicador_id) do update
             set status = 'erro', coletado_em = now(), execucao_id = excluded.execucao_id;
        end if;
        c := jsonb_set(c, '{pendentes}', to_jsonb((c ->> 'pendentes')::int + 1));

      else -- publicar
        insert into public.historico (municipio_id, indicador_id, execucao_id, valor_anterior_num, valor_anterior_texto,
               valor_anterior_exibicao, valor_novo_num, valor_novo_texto, valor_novo_exibicao, variacao_pct,
               fonte_nome, fonte_url, data_referencia, status, motivo)
        values (p_municipio, ind.id, p_execucao, v.valor_num, v.valor_texto, v.valor_exibicao, v_num, v_txt, v_exib,
                v_var, it ->> 'fonte_nome', left(it ->> 'fonte_url', 1000), v_ref, 'publicado',
                case when v_tem and v.status = 'publicado' then 'atualização da IA' else 'primeira coleta da IA' end);
        insert into public.valores (municipio_id, indicador_id, valor_num, valor_texto, valor_exibicao,
               fonte_nome, fonte_url, data_referencia, status, coletado_em, execucao_id)
        values (p_municipio, ind.id, v_num, v_txt, v_exib, left(it ->> 'fonte_nome', 300), left(it ->> 'fonte_url', 1000),
                v_ref, 'publicado', now(), p_execucao)
        on conflict (municipio_id, indicador_id) do update
           set valor_num = excluded.valor_num, valor_texto = excluded.valor_texto,
               valor_exibicao = excluded.valor_exibicao, fonte_nome = excluded.fonte_nome,
               fonte_url = excluded.fonte_url, data_referencia = excluded.data_referencia,
               status = 'publicado', coletado_em = excluded.coletado_em, execucao_id = excluded.execucao_id;
        c := jsonb_set(c, '{publicados}', to_jsonb((c ->> 'publicados')::int + 1));
      end if;
    exception when insufficient_privilege then
      -- trava valores_protege_gratuito: uma carga gratuita gravou o campo no meio da coleta
      c := jsonb_set(c, '{bloqueados}', to_jsonb((c ->> 'bloqueados')::int + 1));
    end;
  end loop;

  foreach v_chave in array coalesce(p_ausentes, '{}') loop
    select * into ind from public.indicadores where chave = v_chave and origem = 'ia';
    if not found then continue; end if;
    select * into v from public.valores where municipio_id = p_municipio and indicador_id = ind.id;
    v_tem := found;
    if v_tem and v.fonte_gratuita then continue; end if;
    insert into public.historico (municipio_id, indicador_id, execucao_id, valor_anterior_num, valor_anterior_texto,
           valor_anterior_exibicao, status, motivo)
    values (p_municipio, ind.id, p_execucao, v.valor_num, v.valor_texto, v.valor_exibicao, 'invalido', 'não encontrado pela IA');
    if not v_tem or v.status <> 'publicado' then
      insert into public.valores (municipio_id, indicador_id, status, coletado_em, execucao_id)
      values (p_municipio, ind.id, 'erro', now(), p_execucao)
      on conflict (municipio_id, indicador_id) do update
         set status = 'erro', coletado_em = now(), execucao_id = excluded.execucao_id;
    end if;
    c := jsonb_set(c, '{ausentes}', to_jsonb((c ->> 'ausentes')::int + 1));
  end loop;

  update public.municipios set ultima_coleta = now() where id = p_municipio;
  return c;
end;
$$;

-- Fecha a execução: métricas vindas da Edge Function + contagens do historico
create or replace function public.coleta_finalizar_execucao(p_execucao bigint, p_status text, p_metricas jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_grupo smallint;
begin
  update public.execucoes e
     set status             = case when p_status in ('sucesso', 'parcial', 'erro', 'limite_atingido') then p_status else 'erro' end,
         fim                = now(),
         municipios         = coalesce((p_metricas ->> 'municipios')::int, 0),
         campos_consultados = coalesce((p_metricas ->> 'campos_consultados')::int, 0),
         buscas             = coalesce((p_metricas ->> 'buscas')::int, 0),
         tokens_entrada     = coalesce((p_metricas ->> 'tokens_entrada')::int, 0),
         tokens_saida       = coalesce((p_metricas ->> 'tokens_saida')::int, 0),
         custo_usd          = coalesce((p_metricas ->> 'custo_usd')::numeric, 0),
         erro               = left(p_metricas ->> 'erro', 2000),
         campos_alterados   = h.publicados,
         campos_revisao     = h.pendentes,
         campos_invalidos   = h.invalidos,
         variacao_media_pct = h.var_media
    from (select count(*) filter (where status = 'publicado') as publicados,
                 count(*) filter (where status = 'pendente')  as pendentes,
                 count(*) filter (where status = 'invalido')  as invalidos,
                 round(avg(abs(variacao_pct)) filter (where status in ('publicado', 'pendente', 'sem_mudanca')
                                                       and variacao_pct is not null), 3) as var_media
            from public.historico where execucao_id = p_execucao) h
   where e.id = p_execucao
  returning e.grupo_id into v_grupo;

  update public.grupos set ultima_execucao = now() where id = v_grupo;
end;
$$;

-- Fecha um item da fila: 'concluida', 'erro' (volta para a fila até o máximo de
-- tentativas, com espera) ou 'devolver' (limite de gasto: volta sem contar tentativa)
create or replace function public.coleta_concluir_item(p_fila_id bigint, p_status text, p_execucao bigint default null, p_erro text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer := public.cfg_int('fila', 'max_tentativas', 3);
begin
  if p_status = 'concluida' then
    update public.fila_coleta
       set status = 'concluida', concluido_em = now(), execucao_id = p_execucao, erro = null
     where id = p_fila_id;
  elsif p_status = 'devolver' then
    update public.fila_coleta
       set status = 'pendente', iniciado_em = null, tentativas = greatest(tentativas - 1, 0),
           execucao_id = coalesce(p_execucao, execucao_id), erro = left(p_erro, 1000)
     where id = p_fila_id;
  else
    update public.fila_coleta
       set status = case when tentativas >= v_max then 'erro' else 'pendente' end,
           concluido_em = case when tentativas >= v_max then now() end,
           execucao_id = coalesce(p_execucao, execucao_id), erro = left(p_erro, 1000)
     where id = p_fila_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Piloto
-- ---------------------------------------------------------------------
create or replace function public.piloto_criar(p_combinacoes jsonb default null, p_municipios integer[] default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cfg   jsonb := coalesce((select valor from public.configuracoes where chave = 'coleta_ia'), '{}'::jsonb);
  v_comb  jsonb := coalesce(p_combinacoes, v_cfg -> 'piloto_combinacoes', '[]'::jsonb);
  v_muns  integer[] := p_municipios;
  v_id    bigint;
begin
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;
  if jsonb_array_length(v_comb) = 0 then raise exception 'Nenhuma combinação para o piloto' using errcode = '22023'; end if;

  if v_muns is null then
    select array_agg(m.id order by c.ord) into v_muns
      from jsonb_array_elements(coalesce(v_cfg -> 'piloto_cidades', '[]'::jsonb)) with ordinality as c(par, ord)
      join public.estados e on e.sigla = c.par ->> 1
      join public.municipios m on m.estado_id = e.id
                              and lower(public.f_unaccent(m.nome)) = lower(public.f_unaccent(c.par ->> 0));
  end if;
  if coalesce(array_length(v_muns, 1), 0) = 0 then
    raise exception 'Nenhuma cidade do piloto encontrada (rode carregar_ibge antes)' using errcode = '22023';
  end if;

  insert into public.piloto_rodadas (combinacoes, municipios, criado_por)
  values (v_comb, v_muns, auth.uid()) returning id into v_id;

  insert into public.piloto_tarefas (rodada_id, rotulo, busca, modelo, municipio_id, grupo_id)
  select v_id, coalesce(c ->> 'rotulo', (c ->> 'busca') || ' + ' || (c ->> 'modelo')), c ->> 'busca', c ->> 'modelo', m, g.id
    from jsonb_array_elements(v_comb) c
   cross join unnest(v_muns) m
   cross join public.grupos g
   where exists (select 1 from public.indicadores i where i.grupo_id = g.id and i.origem = 'ia' and i.ativo)
   order by m, g.ordem;
  return v_id;
end;
$$;

create or replace function public.piloto_pegar_tarefas(p_rodada bigint, p_limite integer default 2)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v jsonb;
begin
  update public.piloto_tarefas set status = 'pendente', iniciado_em = null
   where rodada_id = p_rodada and status = 'processando' and iniciado_em < now() - interval '20 minutes';

  with alvo as (
    select id from public.piloto_tarefas
     where rodada_id = p_rodada and status = 'pendente'
     order by id limit greatest(coalesce(p_limite, 2), 1)
     for update skip locked
  ),
  marcadas as (
    update public.piloto_tarefas t set status = 'processando', iniciado_em = now()
      from alvo where t.id = alvo.id
    returning t.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('tarefa_id', id, 'rotulo', rotulo, 'busca', busca, 'modelo', modelo,
                                               'municipio_id', municipio_id, 'grupo_id', grupo_id) order by id), '[]'::jsonb)
    into v from marcadas;
  return v;
end;
$$;

create or replace function public.piloto_gravar(p_tarefa bigint, p_itens jsonb, p_ausentes text[], p_metricas jsonb, p_erro text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t        public.piloto_tarefas%rowtype;
  v_cfg    jsonb := coalesce((select valor from public.configuracoes where chave = 'coleta_ia'), '{}'::jsonb);
  v_exigir boolean := coalesce((v_cfg ->> 'exigir_data_referencia')::boolean, false);
  it       jsonb;
  ind      public.indicadores%rowtype;
  v_gchave text;
  v_idade  integer;
  v_motivo text;
  v_num    numeric;
  v_txt    text;
  v_conf   numeric;
  v_val    integer := 0;
  v_inv    integer := 0;
begin
  select * into t from public.piloto_tarefas where id = p_tarefa for update;
  if not found then raise exception 'Tarefa % não existe', p_tarefa using errcode = '22023'; end if;
  select chave into v_gchave from public.grupos where id = t.grupo_id;
  v_idade := case when (v_cfg -> 'idade_max_fonte_dias') ? v_gchave
                  then (v_cfg -> 'idade_max_fonte_dias' ->> v_gchave)::integer
                  else (v_cfg -> 'idade_max_fonte_dias' ->> 'padrao')::integer end;

  for it in select * from jsonb_array_elements(coalesce(p_itens, '[]'::jsonb)) loop
    select * into ind from public.indicadores where chave = it ->> 'chave' and origem = 'ia';
    if not found then continue; end if;
    v_motivo := public.coleta_validar(ind, it, v_idade, v_exigir);
    v_num := case when ind.tipo in ('texto', 'faixa') then null else public.numero_seguro(it ->> 'valor_num') end;
    v_txt := nullif(trim(it ->> 'valor_texto'), '');
    v_conf := public.numero_seguro(it ->> 'confianca');
    if v_conf > 1 and v_conf <= 100 then v_conf := v_conf / 100; end if;
    insert into public.piloto_resultados (rodada_id, tarefa_id, rotulo, municipio_id, indicador_id, valor_num, valor_texto,
           valor_exibicao, fonte_nome, fonte_url, data_referencia, confianca, situacao, motivo)
    values (t.rodada_id, t.id, t.rotulo, t.municipio_id, ind.id, v_num, v_txt,
            public.formatar_valor(ind.tipo, ind.unidade, v_num, v_txt), left(it ->> 'fonte_nome', 300),
            left(it ->> 'fonte_url', 1000), public.data_segura(it ->> 'data_referencia'), v_conf,
            case when v_motivo is null then 'valido' else 'invalido' end, v_motivo);
    if v_motivo is null then v_val := v_val + 1; else v_inv := v_inv + 1; end if;
  end loop;

  insert into public.piloto_resultados (rodada_id, tarefa_id, rotulo, municipio_id, indicador_id, situacao, motivo)
  select t.rodada_id, t.id, t.rotulo, t.municipio_id, i.id, 'ausente', 'não encontrado pela IA'
    from public.indicadores i where i.chave = any (coalesce(p_ausentes, '{}')) and i.origem = 'ia';

  update public.piloto_tarefas
     set status = case when p_erro is null then 'concluida' else 'erro' end,
         erro = left(p_erro, 1000), concluido_em = now(),
         buscas = coalesce((p_metricas ->> 'buscas')::int, 0),
         tokens_entrada = coalesce((p_metricas ->> 'tokens_entrada')::int, 0),
         tokens_saida = coalesce((p_metricas ->> 'tokens_saida')::int, 0),
         custo_usd = coalesce((p_metricas ->> 'custo_usd')::numeric, 0),
         tempo_ms = coalesce((p_metricas ->> 'tempo_ms')::int, 0)
   where id = p_tarefa;
  return jsonb_build_object('validos', v_val, 'invalidos', v_inv, 'ausentes', coalesce(array_length(p_ausentes, 1), 0));
end;
$$;

-- Comparação por combinação + valores lado a lado (painel)
create or replace function public.piloto_resumo(p_rodada bigint default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_rod bigint := coalesce(p_rodada, (select max(id) from public.piloto_rodadas));
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if v_rod is null then return null; end if;
  return jsonb_build_object(
    'rodada', (select jsonb_build_object('id', r.id, 'criado_em', r.criado_em, 'combinacoes', r.combinacoes)
                 from public.piloto_rodadas r where r.id = v_rod),
    'rodadas', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'criado_em', criado_em) order by id desc), '[]'::jsonb)
                  from (select id, criado_em from public.piloto_rodadas order by id desc limit 20) x),
    'tarefas', (select jsonb_build_object('total', count(*), 'pendentes', count(*) filter (where status in ('pendente', 'processando')),
                                          'erros', count(*) filter (where status = 'erro'))
                  from public.piloto_tarefas where rodada_id = v_rod),
    'combinacoes', (select coalesce(jsonb_agg(x order by x.rotulo), '[]'::jsonb) from (
        select t.rotulo,
               count(*) as tarefas,
               count(*) filter (where t.status = 'concluida') as concluidas,
               count(*) filter (where t.status = 'erro') as erros,
               sum(t.custo_usd) as custo_usd, sum(t.tempo_ms) as tempo_ms, sum(t.buscas) as buscas,
               sum(t.tokens_entrada) as tokens_entrada, sum(t.tokens_saida) as tokens_saida,
               (select count(*) from public.piloto_resultados r where r.rodada_id = v_rod and r.rotulo = t.rotulo and r.situacao = 'valido') as validos,
               (select count(*) from public.piloto_resultados r where r.rodada_id = v_rod and r.rotulo = t.rotulo and r.situacao = 'invalido') as invalidos,
               (select count(*) from public.piloto_resultados r where r.rodada_id = v_rod and r.rotulo = t.rotulo and r.situacao = 'ausente') as ausentes
          from public.piloto_tarefas t where t.rodada_id = v_rod group by t.rotulo) x),
    'resultados', (select coalesce(jsonb_agg(jsonb_build_object(
          'municipio', m.nome || ' / ' || e.sigla, 'municipio_id', r.municipio_id, 'chave', i.chave, 'indicador', i.nome,
          'ordem', i.ordem, 'rotulo', r.rotulo, 'valor', r.valor_exibicao, 'fonte_nome', r.fonte_nome, 'fonte_url', r.fonte_url,
          'data_referencia', r.data_referencia, 'confianca', r.confianca, 'situacao', r.situacao, 'motivo', r.motivo)
          order by m.nome, i.ordem, r.rotulo), '[]'::jsonb)
        from public.piloto_resultados r
        join public.indicadores i on i.id = r.indicador_id
        join public.municipios m on m.id = r.municipio_id
        join public.estados e on e.id = m.estado_id
       where r.rodada_id = v_rod)
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Resumo do painel (aba Atualizar Dados IA)
-- ---------------------------------------------------------------------
create or replace function public.coleta_painel()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cron jsonb;
begin
  if not public.is_admin() then raise exception 'Acesso negado' using errcode = '42501'; end if;
  if to_regclass('cron.job') is not null then
    execute $q$select coalesce(jsonb_agg(jsonb_build_object('nome', jobname, 'agenda', schedule, 'ativo', active)), '[]'::jsonb)
                 from cron.job where jobname like 'cc-%'$q$ into v_cron;
  end if;
  return jsonb_build_object(
    'temperaturas', (select jsonb_build_object(
        'ativa', count(*) filter (where temperatura = 'ativa'),
        'morna', count(*) filter (where temperatura = 'morna'),
        'fria_pesquisadas', count(*) filter (where temperatura = 'fria' and ultima_pesquisa is not null),
        'fria_total', count(*) filter (where temperatura = 'fria'),
        'prioritarias', count(*) filter (where prioritaria))
       from public.municipios),
    'fila', (select jsonb_build_object(
        'pendentes', count(*) filter (where status = 'pendente'),
        'processando', count(*) filter (where status = 'processando'),
        'erros_7d', count(*) filter (where status = 'erro' and concluido_em > now() - interval '7 days'),
        'hoje_sob_demanda', count(distinct municipio_id) filter (where motivo = 'pesquisa'
            and criado_em >= date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'))
       from public.fila_coleta),
    'custo_30d', (select coalesce(jsonb_agg(x order by x.custo_usd desc), '[]'::jsonb) from (
        select coalesce(provedor_busca, '—') as provedor_busca, coalesce(modelo, '—') as modelo,
               count(*) as execucoes, sum(buscas) as buscas, sum(tokens_entrada) as tokens_entrada,
               sum(tokens_saida) as tokens_saida, sum(custo_usd) as custo_usd
          from public.execucoes
         where fonte is null and inicio > now() - interval '30 days'
         group by 1, 2) x),
    'gasto_mes_usd', (public.coleta_config() ->> 'gasto_mes_usd')::numeric,
    'revisoes_pendentes', (select count(*) from public.historico where status = 'pendente'),
    'cron', v_cron
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 8. Disparo da Edge Function (pg_cron → pg_net). A URL e o segredo ficam no
--    Vault (nomes 'coleta_url' e 'coleta_segredo'); nunca a service_role no SQL.
--    Só dispara com a coleta ligada, fila pendente e nenhuma rodada em andamento.
-- ---------------------------------------------------------------------
create or replace function public.disparar_coleta()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url     text;
  v_segredo text;
begin
  if not public.coleta_ia_ativa() then return 'coleta desligada'; end if;
  if not exists (select 1 from public.fila_coleta
                  where status = 'pendente'
                    and (iniciado_em is null or iniciado_em < now() - make_interval(mins => 5 * tentativas))) then
    return 'fila vazia';
  end if;
  if exists (select 1 from public.fila_coleta where status = 'processando' and iniciado_em > now() - interval '3 minutes') then
    return 'coleta em andamento';
  end if;
  if to_regclass('vault.decrypted_secrets') is null then return 'Vault indisponível'; end if;
  if to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return 'pg_net indisponível'; end if;

  execute $q$select decrypted_secret from vault.decrypted_secrets where name = 'coleta_url' limit 1$q$ into v_url;
  execute $q$select decrypted_secret from vault.decrypted_secrets where name = 'coleta_segredo' limit 1$q$ into v_segredo;
  if v_url is null or v_segredo is null then return 'segredos coleta_url / coleta_segredo ausentes no Vault'; end if;

  execute $q$select net.http_post(url := $1, body := '{"modo":"fila"}'::jsonb,
                                  headers := jsonb_build_object('Content-Type', 'application/json', 'x-coleta-segredo', $2),
                                  timeout_milliseconds := 5000)$q$
    using v_url, v_segredo;
  return 'disparada';
end;
$$;

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_net') then
    begin
      create extension pg_net;
    exception when others then
      raise notice 'pg_net não está ativo (%). Ative em Database → Extensions → pg_net e rode esta migration de novo.', sqlerrm;
    end;
  end if;

  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    begin
      create extension pg_cron with schema pg_catalog;
    exception when others then
      raise notice 'pg_cron não está ativo (%). Ative em Database → Extensions → pg_cron e rode esta migration de novo.', sqlerrm;
      return;
    end;
  end if;

  perform cron.unschedule(j.jobid) from cron.job j where j.jobname in ('cc-coleta-disparo', 'cc-coleta-rotina');
  perform cron.schedule('cc-coleta-disparo', '* * * * *', $job$ select public.disparar_coleta(); $job$);
  perform cron.schedule('cc-coleta-rotina', '0 7 * * *', $job$ select public.enfileirar_agendadas(); $job$);  -- 04:00 BRT
  raise notice 'Agendado: cc-coleta-disparo (a cada minuto) e cc-coleta-rotina (todo dia, 04:00 BRT).';
end;
$$;

-- ---------------------------------------------------------------------
-- Permissões
-- ---------------------------------------------------------------------
revoke execute on function
  public.numero_seguro(text), public.data_segura(text),
  public.formatar_valor(text, text, numeric, text),
  public.coleta_validar(public.indicadores, jsonb, integer, boolean),
  public.grupo_precisa_coleta(integer, smallint, integer),
  public.coleta_ia_ativa(),
  public.coleta_config(), public.coleta_pegar_lote(integer),
  public.coleta_contexto(integer, smallint, boolean, integer),
  public.coleta_iniciar_execucao(smallint, text, text, text),
  public.coleta_gravar_itens(bigint, integer, jsonb, text[]),
  public.coleta_finalizar_execucao(bigint, text, jsonb),
  public.coleta_concluir_item(bigint, text, bigint, text),
  public.piloto_criar(jsonb, integer[]), public.piloto_pegar_tarefas(bigint, integer),
  public.piloto_gravar(bigint, jsonb, text[], jsonb, text),
  public.piloto_resumo(bigint), public.coleta_painel(), public.disparar_coleta()
from public, anon, authenticated;

-- Edge Function (service_role)
grant execute on function
  public.coleta_config(), public.coleta_pegar_lote(integer),
  public.coleta_contexto(integer, smallint, boolean, integer),
  public.coleta_iniciar_execucao(smallint, text, text, text),
  public.coleta_gravar_itens(bigint, integer, jsonb, text[]),
  public.coleta_finalizar_execucao(bigint, text, jsonb),
  public.coleta_concluir_item(bigint, text, bigint, text),
  public.piloto_pegar_tarefas(bigint, integer),
  public.piloto_gravar(bigint, jsonb, text[], jsonb, text),
  public.piloto_criar(jsonb, integer[]),
  public.disparar_coleta()
to service_role;

-- painel (checam is_admin() por dentro)
grant execute on function public.piloto_criar(jsonb, integer[]), public.piloto_resumo(bigint), public.coleta_painel()
to authenticated;
