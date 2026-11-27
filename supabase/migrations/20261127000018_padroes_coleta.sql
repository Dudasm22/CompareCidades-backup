-- =====================================================================
-- CompareCidades · Migration 18 · Padrões de fábrica da coleta
--
-- 1. configuracoes.padroes_coleta: ÚNICO lugar com os valores padrão de cada grupo
--    (intervalo de recoleta e idade mínima para coleta sob demanda) e da temperatura.
--    O painel mostra "padrão: …" e o botão "Voltar ao padrão" lê daqui.
-- 2. Intervalos novos: mensal 90 dias, custo_anual 365, anual 365 (fixo e eventual
--    continuam null). Só muda o grupo que ainda está com o valor antigo de fábrica
--    (mensal 30, custo_anual 180) — o que o admin já ajustou fica como está.
-- 3. restaurar_padrao_grupo(grupo) e restaurar_padrao_temperatura(): só admin.
-- Pode rodar de novo sem duplicar nem sobrescrever ajustes do admin.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Padrões (são de fábrica: a migration é a dona deste valor)
-- ---------------------------------------------------------------------
insert into public.configuracoes (chave, valor, descricao) values
  ('padroes_coleta', '{
     "grupos": {
       "fixo":        {"intervalo_dias": null, "idade_minima_sob_demanda_dias": null},
       "eventual":    {"intervalo_dias": null, "idade_minima_sob_demanda_dias": null},
       "anual":       {"intervalo_dias": 365,  "idade_minima_sob_demanda_dias": 365},
       "custo_anual": {"intervalo_dias": 365,  "idade_minima_sob_demanda_dias": 365},
       "mensal":      {"intervalo_dias": 90,   "idade_minima_sob_demanda_dias": 90}
     },
     "temperatura": {
       "pesquisas_para_ativar": 3,
       "janela_ativacao_dias": 30,
       "ativa_dias": 30,
       "morna_dias": 180,
       "multiplicador_morna": 2
     }
   }'::jsonb,
   'Valores de fábrica da coleta (intervalo e idade mínima por grupo, temperatura). Usados pelo botão "Voltar ao padrão" do painel. Definidos pelas migrations — não edite aqui.')
on conflict (chave) do update set valor = excluded.valor, descricao = excluded.descricao;

-- ---------------------------------------------------------------------
-- 2. Intervalos: só troca o valor antigo de fábrica pelo novo
-- ---------------------------------------------------------------------
update public.grupos g
   set intervalo_dias = (p.valor #>> array['grupos', g.chave, 'intervalo_dias'])::integer
  from public.configuracoes p
 where p.chave = 'padroes_coleta'
   and ((g.chave = 'mensal' and g.intervalo_dias = 30)
     or (g.chave = 'custo_anual' and g.intervalo_dias = 180));

-- ---------------------------------------------------------------------
-- 3. Voltar ao padrão (painel). Só admin; devolve o que ficou gravado.
-- ---------------------------------------------------------------------
create or replace function public.restaurar_padrao_grupo(p_grupo_id smallint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_chave  text;
  v_padrao jsonb;
begin
  if not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;
  select chave into v_chave from public.grupos where id = p_grupo_id;
  if v_chave is null then raise exception 'Grupo % não existe', p_grupo_id using errcode = '22023'; end if;

  select valor -> 'grupos' -> v_chave into v_padrao from public.configuracoes where chave = 'padroes_coleta';
  if v_padrao is null then raise exception 'Sem padrão para o grupo %', v_chave using errcode = '22023'; end if;

  update public.grupos set intervalo_dias = (v_padrao ->> 'intervalo_dias')::integer where id = p_grupo_id;

  update public.configuracoes
     set valor = jsonb_set(valor, '{idade_minima_sob_demanda_dias}',
                           coalesce(valor -> 'idade_minima_sob_demanda_dias', '{}'::jsonb)
                           || jsonb_build_object(v_chave, v_padrao -> 'idade_minima_sob_demanda_dias'))
   where chave = 'temperatura';

  return v_padrao;
end;
$$;

create or replace function public.restaurar_padrao_temperatura()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_padrao jsonb;
begin
  if not public.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;
  select valor -> 'temperatura' into v_padrao from public.configuracoes where chave = 'padroes_coleta';
  if v_padrao is null then raise exception 'Sem padrão de temperatura' using errcode = '22023'; end if;

  -- mantém idade_minima_sob_demanda_dias (é por grupo, volta no cartão de cada grupo)
  update public.configuracoes set valor = valor || v_padrao where chave = 'temperatura';
  return v_padrao;
end;
$$;

revoke execute on function public.restaurar_padrao_grupo(smallint), public.restaurar_padrao_temperatura()
  from public, anon, authenticated;
grant execute on function public.restaurar_padrao_grupo(smallint), public.restaurar_padrao_temperatura()
  to authenticated;   -- checam is_admin() por dentro
