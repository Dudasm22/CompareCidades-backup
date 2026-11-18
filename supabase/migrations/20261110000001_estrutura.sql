-- =====================================================================
-- CompareCidades · Migration 1/5 · ESTRUTURA
-- 12 tabelas: estados, municipios, grupos, indicadores, valores,
-- historico, execucoes, fila_coleta, configuracoes, banners,
-- eventos_uso, admins.
-- Nenhum dado é inserido aqui.
-- =====================================================================

create extension if not exists unaccent with schema extensions;
create extension if not exists pg_trgm  with schema extensions;

-- unaccent() não é IMMUTABLE; este wrapper permite usá-lo em coluna gerada e índice.
create or replace function public.f_unaccent(text)
returns text
language sql
immutable
parallel safe
strict
set search_path = ''
as $$ select extensions.unaccent('extensions.unaccent'::regdictionary, $1) $$;

-- Atualiza a coluna atualizado_em automaticamente.
create or replace function public.set_atualizado_em()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.atualizado_em := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- 1. estados (carregados da API do IBGE — migration 5)
-- ---------------------------------------------------------------------
create table public.estados (
  id      smallint primary key,            -- código IBGE da UF (ex.: 35 = SP)
  sigla   char(2)  not null unique,
  nome    text     not null,
  regiao  text     not null                -- Norte, Nordeste, Sudeste, Sul, Centro-Oeste
);

-- ---------------------------------------------------------------------
-- 2. municipios (carregados da API do IBGE — migration 5)
-- ---------------------------------------------------------------------
create table public.municipios (
  id                    integer  primary key,   -- código IBGE de 7 dígitos
  estado_id             smallint not null references public.estados(id),
  nome                  text     not null,
  nome_busca            text generated always as (lower(public.f_unaccent(nome))) stored,
  mesorregiao           text,
  microrregiao          text,
  regiao_imediata       text,
  regiao_intermediaria  text,
  populacao             bigint,
  area_km2              numeric(12,3),
  -- uso / coleta
  -- ativa: pesquisada nos últimos 30 dias ou prioritária · morna: 30–180 dias · fria: +180 dias
  -- (limites ajustáveis em configuracoes 'temperatura'; recalculada por atualizar_temperaturas())
  temperatura           text not null default 'fria'
                        check (temperatura in ('ativa','morna','fria')),
  prioritaria           boolean not null default false,  -- marcada no painel: sempre ativa
  total_pesquisas       integer not null default 0,
  ultima_pesquisa       timestamptz,
  ultima_coleta         timestamptz,
  criado_em             timestamptz not null default now(),
  atualizado_em         timestamptz not null default now()
);
create index municipios_estado_idx      on public.municipios (estado_id);
create index municipios_temperatura_idx on public.municipios (temperatura) where temperatura <> 'fria';
create index municipios_busca_trgm_idx  on public.municipios using gin (nome_busca extensions.gin_trgm_ops);
create trigger municipios_atualizado_em before update on public.municipios
  for each row execute function public.set_atualizado_em();

-- ---------------------------------------------------------------------
-- 3. grupos (frequência de coleta: fixo, eventual, anual, custo_anual, mensal)
-- ---------------------------------------------------------------------
create table public.grupos (
  id                   smallint primary key,
  chave                text not null unique,
  nome                 text not null,
  descricao            text,
  intervalo_dias       integer check (intervalo_dias is null or intervalo_dias > 0), -- null = não recoleta automaticamente
  limite_gasto_usd     numeric(10,4) not null default 1.00,   -- teto por execução
  limite_variacao_pct  numeric(6,2)  not null default 15,     -- acima disso vai para revisão
  ativo                boolean not null default true,
  ultima_execucao      timestamptz,
  ordem                smallint not null default 0,
  atualizado_em        timestamptz not null default now()
);
create trigger grupos_atualizado_em before update on public.grupos
  for each row execute function public.set_atualizado_em();

-- ---------------------------------------------------------------------
-- 4. indicadores (catálogo: o que coletar, de onde e em que grupo)
-- ---------------------------------------------------------------------
create table public.indicadores (
  id              smallint primary key,
  chave           text not null unique,          -- ex.: hab, cApto2, codigo_ibge, calc_aluguel
  nome            text not null,                 -- texto exibido na tabela
  unidade         text not null,
  bloco           text not null,                 -- Informações Gerais | Custos | Gastos Estimados
  subbloco        text not null,                 -- Sobre, Economia, Moradia…
  ordem           smallint not null,
  origem          text not null check (origem in ('ibge','ia','calculado')),
  grupo_id        smallint references public.grupos(id),
  tipo            text not null check (tipo in ('numero','moeda','percentual','posicao','texto','faixa')),
  comparavel      boolean not null default true, -- mostra diferença A × B
  calculo         text,                          -- chave usada em calcularGastosEstimados()
  faixa_min       numeric,
  faixa_max       numeric,
  fonte_sugerida  text,
  instrucao_ia    text,
  ativo           boolean not null default true,
  atualizado_em   timestamptz not null default now(),
  check ((origem = 'calculado') = (calculo is not null)),
  check (origem = 'calculado' or grupo_id is not null)
);
create index indicadores_grupo_idx on public.indicadores (grupo_id);
create trigger indicadores_atualizado_em before update on public.indicadores
  for each row execute function public.set_atualizado_em();

-- ---------------------------------------------------------------------
-- 5. execucoes (cada rodada da IA, com métricas e custo)
-- ---------------------------------------------------------------------
create table public.execucoes (
  id                  bigint generated always as identity primary key,
  grupo_id            smallint references public.grupos(id),
  municipio_id        integer  references public.municipios(id),
  origem              text not null check (origem in ('agendada','manual','sob_demanda')),
  status              text not null default 'rodando'
                      check (status in ('rodando','sucesso','parcial','erro','limite_gasto')),
  inicio              timestamptz not null default now(),
  fim                 timestamptz,
  municipios          integer not null default 0,
  campos_consultados  integer not null default 0,
  campos_alterados    integer not null default 0,
  campos_revisao      integer not null default 0,
  campos_invalidos    integer not null default 0,
  variacao_media_pct  numeric(8,3),
  modelo              text,
  tokens_entrada      integer not null default 0,
  tokens_saida        integer not null default 0,
  custo_usd           numeric(10,4) not null default 0,
  erro                text
);
create index execucoes_inicio_idx on public.execucoes (inicio desc);
create index execucoes_grupo_idx  on public.execucoes (grupo_id, inicio desc);

-- ---------------------------------------------------------------------
-- 6. valores (valor atual publicado de cada indicador × município)
-- ---------------------------------------------------------------------
create table public.valores (
  municipio_id     integer  not null references public.municipios(id) on delete cascade,
  indicador_id     smallint not null references public.indicadores(id) on delete cascade,
  valor_num        numeric,
  valor_texto      text,
  valor_exibicao   text,                 -- texto formatado mostrado no site
  fonte_nome       text,
  fonte_url        text,
  data_referencia  date,
  status           text not null default 'coletando'
                   check (status in ('coletando','publicado','erro')),
  coletado_em      timestamptz,
  execucao_id      bigint references public.execucoes(id) on delete set null,
  atualizado_em    timestamptz not null default now(),
  primary key (municipio_id, indicador_id)
);
create index valores_indicador_idx on public.valores (indicador_id);
create trigger valores_atualizado_em before update on public.valores
  for each row execute function public.set_atualizado_em();

-- ---------------------------------------------------------------------
-- 7. historico (toda mudança coletada; status 'pendente' = fila de revisão)
-- ---------------------------------------------------------------------
create table public.historico (
  id                       bigint generated always as identity primary key,
  municipio_id             integer  not null references public.municipios(id) on delete cascade,
  indicador_id             smallint not null references public.indicadores(id) on delete cascade,
  execucao_id              bigint references public.execucoes(id) on delete set null,
  valor_anterior_num       numeric,
  valor_anterior_texto     text,
  valor_anterior_exibicao  text,
  valor_novo_num           numeric,
  valor_novo_texto         text,
  valor_novo_exibicao      text,
  variacao_pct             numeric(10,3),
  fonte_nome               text,
  fonte_url                text,
  data_referencia          date,
  status                   text not null
                           check (status in ('publicado','pendente','aprovado','rejeitado','sem_mudanca','invalido')),
  motivo                   text,          -- por que foi para revisão / foi invalidado
  revisado_por             uuid references auth.users(id) on delete set null,
  revisado_em              timestamptz,
  obs                      text,
  criado_em                timestamptz not null default now()
);
create index historico_pendente_idx  on public.historico (criado_em) where status = 'pendente';
create index historico_valor_idx     on public.historico (municipio_id, indicador_id, criado_em desc);
create index historico_execucao_idx  on public.historico (execucao_id);

-- ---------------------------------------------------------------------
-- 8. fila_coleta (o que a IA precisa coletar: município × grupo)
-- ---------------------------------------------------------------------
create table public.fila_coleta (
  id            bigint generated always as identity primary key,
  municipio_id  integer  not null references public.municipios(id) on delete cascade,
  grupo_id      smallint not null references public.grupos(id) on delete cascade,
  prioridade    smallint not null default 5,  -- menor = mais urgente
  motivo        text not null check (motivo in ('pesquisa','agendada','manual')),
  status        text not null default 'pendente'
                check (status in ('pendente','processando','concluida','erro')),
  tentativas    smallint not null default 0,
  erro          text,
  execucao_id   bigint references public.execucoes(id) on delete set null,
  criado_em     timestamptz not null default now(),
  iniciado_em   timestamptz,
  concluido_em  timestamptz
);
-- impede o mesmo município × grupo duas vezes na fila ativa
create unique index fila_coleta_ativa_uidx on public.fila_coleta (municipio_id, grupo_id)
  where status in ('pendente','processando');
create index fila_coleta_proximos_idx on public.fila_coleta (prioridade, criado_em) where status = 'pendente';
create index fila_coleta_criado_idx   on public.fila_coleta (criado_em desc);

-- ---------------------------------------------------------------------
-- 9. configuracoes (parâmetros ajustáveis pelo painel)
-- ---------------------------------------------------------------------
create table public.configuracoes (
  chave           text primary key,
  valor           jsonb not null,
  descricao       text,
  atualizado_em   timestamptz not null default now(),
  atualizado_por  uuid references auth.users(id) on delete set null
);
create trigger configuracoes_atualizado_em before update on public.configuracoes
  for each row execute function public.set_atualizado_em();

-- ---------------------------------------------------------------------
-- 10. banners (4 posições do site; imagem no bucket "banners")
-- ---------------------------------------------------------------------
create table public.banners (
  posicao        text primary key check (posicao in ('topo','esq','dir','rod')),
  imagem_path    text,            -- caminho no Storage
  imagem_url     text,            -- URL pública
  link           text check (link is null or link ~* '^https?://'),
  alt            text,
  ativo          boolean not null default false,
  inicio         timestamptz,
  fim            timestamptz,
  atualizado_em  timestamptz not null default now()
);
create trigger banners_atualizado_em before update on public.banners
  for each row execute function public.set_atualizado_em();

-- ---------------------------------------------------------------------
-- 11. eventos_uso (acessos e pesquisas de todos os visitantes, sem dados pessoais)
-- ---------------------------------------------------------------------
create table public.eventos_uso (
  id           bigint generated always as identity primary key,
  tipo         text not null check (tipo in ('acesso','pesquisa1','pesquisa2')),
  municipio_a  integer references public.municipios(id) on delete set null,
  municipio_b  integer references public.municipios(id) on delete set null,
  sessao       text,            -- id aleatório gerado no navegador
  criado_em    timestamptz not null default now()
);
create index eventos_uso_criado_idx on public.eventos_uso (criado_em);
create index eventos_uso_a_idx      on public.eventos_uso (municipio_a, criado_em) where municipio_a is not null;
create index eventos_uso_b_idx      on public.eventos_uso (municipio_b, criado_em) where municipio_b is not null;
create index eventos_uso_sessao_idx on public.eventos_uso (sessao, criado_em) where sessao is not null;

-- ---------------------------------------------------------------------
-- 12. admins (usuários do Supabase Auth com acesso ao painel)
-- ---------------------------------------------------------------------
create table public.admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  nome       text,
  criado_em  timestamptz not null default now()
);
