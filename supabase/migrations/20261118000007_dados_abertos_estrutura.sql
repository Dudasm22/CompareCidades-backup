-- =====================================================================
-- CompareCidades · Migration 7 · DADOS ABERTOS — ESTRUTURA E CATÁLOGO
-- - Nova origem de indicador: 'dados_abertos' (fontes públicas gratuitas
--   que não são o IBGE: Anatel, TSE, cálculos de distância).
-- - execucoes ganha a coluna "fonte" e o status 'sem_novidade'.
-- - municipios ganha latitude/longitude da sede e marcação de capital.
-- - Tabela fontes_dados: uma linha por fonte, com último período carregado,
--   última verificação e se é automática ou manual (painel admin).
-- - Catálogo: indicadores que passam a ter fonte aberta saem de 'ia'.
--   A coleta com IA busca SÓ origem 'ia'.
-- Pode rodar de novo sem duplicar nada.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Origens de indicador
-- ---------------------------------------------------------------------
alter table public.indicadores drop constraint if exists indicadores_origem_check;
alter table public.indicadores add  constraint indicadores_origem_check
  check (origem in ('ibge', 'dados_abertos', 'ia', 'calculado'));

-- ---------------------------------------------------------------------
-- 2. Execuções: fonte da carga e status "sem novidade"
-- ---------------------------------------------------------------------
alter table public.execucoes add column if not exists fonte text;
alter table public.execucoes drop constraint if exists execucoes_status_check;
alter table public.execucoes add  constraint execucoes_status_check
  check (status in ('rodando', 'sucesso', 'parcial', 'erro', 'limite_gasto', 'sem_novidade'));
create index if not exists execucoes_fonte_idx on public.execucoes (fonte, inicio desc) where fonte is not null;

-- ---------------------------------------------------------------------
-- 3. Coordenadas da sede (IBGE — Localidades) e capitais
-- ---------------------------------------------------------------------
alter table public.municipios add column if not exists latitude  double precision;
alter table public.municipios add column if not exists longitude double precision;
alter table public.municipios add column if not exists capital   boolean not null default false;
create index if not exists municipios_lat_idx on public.municipios (latitude) where latitude is not null;

-- ---------------------------------------------------------------------
-- 4. Fontes de dados (painel: último período, última verificação, modo)
-- ---------------------------------------------------------------------
create table if not exists public.fontes_dados (
  id                  text primary key,
  nome                text not null,
  url                 text,
  indicadores         text[] not null default '{}',
  modo                text not null check (modo in ('automatica', 'manual')),
  frequencia          text,
  como_rodar          text,
  ultimo_periodo      text,          -- ex.: '2026', '2022', 'arquivo de 09/04/2019'
  ultima_verificacao  timestamptz,
  ultima_atualizacao  timestamptz,   -- última vez que algum valor mudou
  ultimo_status       text,
  ultimo_resumo       jsonb,
  ordem               smallint not null default 0
);

-- RLS: visitante não vê nada; admin só LÊ (quem grava são as funções de carga,
-- security definer). Sem política para anon = acesso negado.
alter table public.fontes_dados enable row level security;
drop policy if exists fontes_dados_admin on public.fontes_dados;
create policy fontes_dados_admin on public.fontes_dados for select to authenticated
  using ((select public.is_admin()));
-- reforço além do RLS: tira os privilégios padrão que o Supabase dá a anon/authenticated
revoke all on table public.fontes_dados from anon;
revoke insert, update, delete, truncate, references, trigger on table public.fontes_dados from authenticated;
grant select on table public.fontes_dados to authenticated;   -- o RLS acima deixa só o admin ver linhas

insert into public.fontes_dados (id, nome, url, indicadores, modo, frequencia, como_rodar, ordem) values
  ('ibge_localidades', 'IBGE — API de Localidades (estados, municípios, meso e microrregião)',
   'https://servicodados.ibge.gov.br/api/docs/localidades',
   array['codigo_ibge','meso','micro'], 'automatica', 'Mensal (pg_cron, dia 5)',
   'select public.carregar_ibge();', 1),
  ('ibge_populacao', 'IBGE — Estimativas da População (tabela 6579), com Censo 2022 como reserva',
   'https://sidra.ibge.gov.br/tabela/6579',
   array['hab'], 'automatica', 'Mensal (pg_cron); o IBGE publica 1x por ano, em agosto',
   'select public.carregar_dados_abertos();', 2),
  ('ibge_area', 'IBGE Cidades — Área da unidade territorial (indicador 29167)',
   'https://cidades.ibge.gov.br',
   array['area'], 'automatica', 'Mensal (pg_cron); o IBGE publica 1x por ano',
   'select public.carregar_dados_abertos();', 3),
  ('ibge_idade_mediana', 'IBGE — Censo Demográfico, idade mediana (tabela 9515)',
   'https://sidra.ibge.gov.br/tabela/9515',
   array['idade_media'], 'automatica', 'Mensal (pg_cron); muda só a cada Censo',
   'select public.carregar_dados_abertos();', 4),
  ('ibge_sedes', 'IBGE — Localidades do Brasil (coordenadas das sedes municipais)',
   'https://geoftp.ibge.gov.br/organizacao_do_territorio/estrutura_territorial/localidades/Localidades_do_Brasil/',
   array['capNome','capKm','cidades_proximas'], 'manual', '1x por ano (o IBGE atualiza raramente)',
   'node scripts/ibge-sedes.js → colar supabase/cargas/ibge_sedes.sql', 5),
  ('distancias', 'Cálculo CompareCidades — distância em linha reta entre sedes (coordenadas IBGE)',
   null,
   array['capNome','capKm','cidades_proximas'], 'automatica', 'Recalcula quando as coordenadas mudam',
   'select public.carregar_dados_abertos();', 6),
  ('anatel_ddd', 'Anatel — Plano Geral de Códigos Nacionais (PGCN)',
   'https://www.anatel.gov.br/dadosabertos/PDA/Codigo_Nacional/PGCN.csv',
   array['ddd'], 'manual', '1x por ano',
   'node scripts/anatel-ddd.js → colar supabase/cargas/anatel_ddd.sql', 7),
  ('tse_prefeitos', 'TSE — Candidatos eleitos a prefeito (eleição municipal e suplementares)',
   'https://dadosabertos.tse.jus.br/dataset/candidatos-2024',
   array['prefeito'], 'manual', 'Mensal (pega as eleições suplementares)',
   'node scripts/tse-prefeitos.js → colar supabase/cargas/tse_prefeitos.sql', 8)
on conflict (id) do update set
  nome = excluded.nome, url = excluded.url, indicadores = excluded.indicadores, modo = excluded.modo,
  frequencia = excluded.frequencia, como_rodar = excluded.como_rodar, ordem = excluded.ordem;

-- ---------------------------------------------------------------------
-- 5. Catálogo: quem sai da IA
-- ---------------------------------------------------------------------
update public.indicadores set unidade = 'km²', fonte_sugerida = 'IBGE Cidades — Área da unidade territorial'
 where chave = 'area';
update public.indicadores set origem = 'ibge', fonte_sugerida = 'IBGE — Estimativas da População (tabela 6579)'
 where chave = 'hab';
update public.indicadores set origem = 'ibge', nome = 'Idade Mediana da População',
       fonte_sugerida = 'IBGE — Censo 2022, idade mediana (tabela 9515)'
 where chave = 'idade_media';
update public.indicadores set origem = 'dados_abertos', fonte_sugerida = 'Anatel — PGCN'
 where chave = 'ddd';
update public.indicadores set origem = 'dados_abertos', nome = 'Prefeito Eleito e Partido',
       fonte_sugerida = 'TSE — candidatos eleitos'
 where chave = 'prefeito';
update public.indicadores set origem = 'dados_abertos',
       fonte_sugerida = 'Cálculo em linha reta a partir das coordenadas das sedes (IBGE)'
 where chave in ('capNome', 'capKm', 'cidades_proximas');

-- Campos "coletando…" que já existiam para indicadores que não são mais da IA
delete from public.valores v
 using public.indicadores i
 where i.id = v.indicador_id and v.status = 'coletando' and i.origem <> 'ia';
