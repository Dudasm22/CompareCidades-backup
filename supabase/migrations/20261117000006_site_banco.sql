-- =====================================================================
-- CompareCidades · Migration 6 · SITE LENDO DO BANCO
-- 1. Parâmetros do questionário de gastos em configuracoes
--    ('parametros_calculo'), com leitura pública só desta chave.
-- 2. buscar_municipios ganha filtro opcional por UF.
-- Pode rodar de novo sem duplicar nada.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Parâmetros do questionário (antes fixos no código do site)
--    Fatores do plano de saúde seguem as faixas do questionário:
--    adulto, c3 (≤3a), c9 (≤9a), c14 (≤14a), c18 (≤18a), adol (+18a), idoso (+60a)
-- ---------------------------------------------------------------------
insert into public.configuracoes (chave, valor, descricao) values
  ('parametros_calculo', '{
     "pessoas_conta_base": 4,
     "rendimento_carro_km_l": 10,
     "rendimento_moto_km_l": 25,
     "meses_ipva": 12,
     "dias_uteis_mes": 22,
     "viagens_transporte_por_dia": 2,
     "refeicoes_fora_por_adulto_mes": 12,
     "lazer_por_adulto": 150,
     "lazer_por_crianca": 80,
     "curso_faculdade": "fAdm",
     "fatores_plano_saude": {
       "adulto": 1.00, "c3": 0.40, "c9": 0.50, "c14": 0.60,
       "c18": 0.70, "adol": 0.80, "idoso": 1.95
     }
   }'::jsonb,
   'Parâmetros do questionário de gastos estimados: contas base de N pessoas, km/l, dias úteis, refeições fora, lazer e fatores etários do plano de saúde.')
on conflict (chave) do nothing;   -- não sobrescreve o que o admin ajustar

-- O site (visitante) lê só esta chave; o resto de configuracoes continua só admin.
drop policy if exists configuracoes_leitura_publica on public.configuracoes;
create policy configuracoes_leitura_publica on public.configuracoes
  for select to anon, authenticated
  using (chave = 'parametros_calculo');

-- ---------------------------------------------------------------------
-- 2. Busca de cidades sem acento, com filtro opcional por UF
--    Ex.: buscar_municipios('sao jose', 'SP')
-- ---------------------------------------------------------------------
drop function if exists public.buscar_municipios(text, integer);
drop function if exists public.buscar_municipios(text, text, integer);

create function public.buscar_municipios(
  p_termo  text,
  p_uf     text    default null,
  p_limite integer default 20
)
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
    select regexp_replace(lower(public.f_unaccent(trim(coalesce(p_termo, '')))), '[%_\\]', '', 'g') as q,
           upper(nullif(trim(p_uf), '')) as uf
  )
  select m.id, m.nome, e.sigla::text, m.nome || ' / ' || e.sigla, m.temperatura, m.ultima_coleta is not null
  from public.municipios m
  join public.estados e on e.id = m.estado_id
  cross join t
  where length(t.q) >= 2
    and (t.uf is null or e.sigla = t.uf)
    and (m.nome_busca like t.q || '%'
         or m.nome_busca like '% ' || t.q || '%'
         or m.nome_busca % t.q)
  order by (m.nome_busca like t.q || '%') desc,
           m.total_pesquisas desc,
           similarity(m.nome_busca, t.q) desc,
           m.nome
  limit least(greatest(coalesce(p_limite, 20), 1), 50);
$$;

revoke execute on function public.buscar_municipios(text, text, integer) from public;
grant  execute on function public.buscar_municipios(text, text, integer) to anon, authenticated;
