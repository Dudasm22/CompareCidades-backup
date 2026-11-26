-- =====================================================================
-- Testes da coleta com IA (migration 17).
-- Rodar SÓ num banco de TESTE (cria cidades fictícias e liga a coleta):
--   veja scripts/README.md → "Testes locais da coleta com IA".
-- Cada bloco imprime "ok: ..."; qualquer falha para com "FALHOU: ...".
-- =====================================================================
\set ON_ERROR_STOP 1
set client_min_messages = notice;

create or replace function pg_temp.afirmar(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FALHOU: %', msg; end if;
end $$;
create or replace function pg_temp.ok(msg text) returns void language plpgsql as $$
begin raise notice 'ok: %', msg; end $$;

-- ---------- dados de teste ----------
insert into public.estados (id, sigla, nome, regiao) values (35, 'SP', 'São Paulo', 'Sudeste'), (31, 'MG', 'Minas Gerais', 'Sudeste')
on conflict do nothing;
insert into public.municipios (id, estado_id, nome) values
  (3525904, 35, 'Jundiaí'), (3550308, 35, 'São Paulo'), (3101607, 31, 'Alfenas'),
  (3507209, 35, 'Borá'), (3147600, 31, 'Paraisópolis'), (9999991, 35, 'Cidade Teste A'), (9999992, 35, 'Cidade Teste B')
on conflict do nothing;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a1', 'admin@teste') on conflict do nothing;
insert into public.admins (user_id, nome) values ('00000000-0000-0000-0000-0000000000a1', 'Admin teste') on conflict do nothing;

-- ---------- 1. formatação ----------
select pg_temp.afirmar(public.formatar_valor('moeda', 'R$', 1234.5, null) = 'R$ 1.234,50', 'moeda');
select pg_temp.afirmar(public.formatar_valor('percentual', '%', 12.34, null) = '12,3%', 'percentual');
select pg_temp.afirmar(public.formatar_valor('numero', 'QTD', 12000, null) = '12.000', 'número inteiro');
select pg_temp.afirmar(public.formatar_valor('numero', 'Ano', 1865, null) = '1865', 'ano sem ponto');
select pg_temp.afirmar(public.formatar_valor('numero', 'Nota', 5.25, null) = '5,25', 'número decimal');
select pg_temp.afirmar(public.formatar_valor('texto', 'Texto', null, ' Parque X ') = 'Parque X', 'texto');
select pg_temp.ok('formatar_valor');

-- ---------- 2. validação ----------
do $$
declare ind public.indicadores; cep public.indicadores; hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  select * into ind from public.indicadores where chave = 'cApto2';       -- moeda, faixa 100..30000
  select * into cep from public.indicadores where chave = 'faixa_cep';
  perform pg_temp.afirmar(public.coleta_validar(ind, '{"valor_num":2500,"fonte_url":"https://www.zapimoveis.com.br/x","data_referencia":"2026-10-01"}', 730, false) is null, 'item válido');
  perform pg_temp.afirmar(public.coleta_validar(ind, '{"valor_num":"abc","fonte_url":"https://a.com"}', 730, false) = 'sem valor numérico', 'tipo');
  perform pg_temp.afirmar(public.coleta_validar(ind, '{"valor_num":50,"fonte_url":"https://a.com"}', 730, false) like 'valor 50 abaixo%', 'faixa mínima');
  perform pg_temp.afirmar(public.coleta_validar(ind, '{"valor_num":90000,"fonte_url":"https://a.com"}', 730, false) like '%acima do máximo%', 'faixa máxima');
  perform pg_temp.afirmar(public.coleta_validar(ind, '{"valor_num":2500}', 730, false) = 'sem fonte_url', 'url obrigatória');
  perform pg_temp.afirmar(public.coleta_validar(ind, '{"valor_num":2500,"fonte_url":"ftp://a.com/x"}', 730, false) like 'fonte_url não é%', 'url http(s)');
  perform pg_temp.afirmar(public.coleta_validar(ind, '{"valor_num":2500,"fonte_url":"https://a.com","data_referencia":"2099-01-01"}', 730, false) like '%futuro%', 'data futura');
  perform pg_temp.afirmar(public.coleta_validar(ind, format('{"valor_num":2500,"fonte_url":"https://a.com","data_referencia":"%s"}', hoje - 800)::jsonb, 730, false) like 'dado antigo%', 'data antiga');
  perform pg_temp.afirmar(public.coleta_validar(ind, '{"valor_num":2500,"fonte_url":"https://a.com","data_referencia":"ontem"}', 730, false) like 'data_referencia inválida%', 'data inválida');
  perform pg_temp.afirmar(public.coleta_validar(ind, '{"valor_num":2500,"fonte_url":"https://a.com"}', 730, true) = 'sem data_referencia', 'exigir data');
  perform pg_temp.afirmar(public.coleta_validar(ind, '{"valor_num":2500,"fonte_url":"https://a.com","data_referencia":"2026-09"}', 730, false) is null, 'data só com mês');
  perform pg_temp.afirmar(public.coleta_validar(cep, '{"valor_texto":"13200-000 a 13219-999","fonte_url":"https://a.com"}', null, false) is null, 'cep válido');
  perform pg_temp.afirmar(public.coleta_validar(cep, '{"valor_texto":"13200","fonte_url":"https://a.com"}', null, false) like 'faixa de CEP%', 'cep inválido');
  perform pg_temp.ok('coleta_validar');
end $$;

-- ---------- 3. temperatura ----------
do $$
declare t text;
begin
  update public.configuracoes set valor = valor || '{"pesquisas_para_ativar":3,"janela_ativacao_dias":30}' where chave = 'temperatura';
  perform public.registrar_pesquisa(9999991, null, 'sessao-1');
  select temperatura into t from public.municipios where id = 9999991;
  perform pg_temp.afirmar(t = 'fria', '1 pesquisa não ativa (veio ' || t || ')');
  perform public.registrar_pesquisa(9999991, null, 'sessao-1');   -- mesma sessão: não conta de novo
  perform public.registrar_pesquisa(9999991, null, 'sessao-2');
  select temperatura into t from public.municipios where id = 9999991;
  perform pg_temp.afirmar(t = 'fria', '2 sessões ainda fria');
  perform public.registrar_pesquisa(9999991, 9999992, 'sessao-3');
  select temperatura into t from public.municipios where id = 9999991;
  perform pg_temp.afirmar(t = 'ativa', '3 sessões → ativa (veio ' || t || ')');
  -- pesquisas de 40 dias atrás: sai de ativa, fica morna
  update public.eventos_uso set criado_em = now() - interval '40 days' where municipio_a = 9999991 or municipio_b = 9999991;
  update public.municipios set ultima_pesquisa = now() - interval '40 days' where id = 9999991;
  perform public.atualizar_temperaturas();
  select temperatura into t from public.municipios where id = 9999991;
  perform pg_temp.afirmar(t = 'morna', 'pesquisas de 40 dias → morna (veio ' || t || ')');
  update public.municipios set prioritaria = true where id = 9999992;
  perform public.atualizar_temperaturas(9999992);
  select temperatura into t from public.municipios where id = 9999992;
  perform pg_temp.afirmar(t = 'ativa', 'prioritária → ativa');
  update public.municipios set prioritaria = false where id = 9999992;
  perform public.atualizar_temperaturas(9999992);
  perform pg_temp.ok('temperatura (N pesquisas em X dias, morna, prioritária)');
end $$;

-- ---------- 4. fila sob demanda: desligada, ligada, limite diário ----------
do $$
declare r jsonb; n int;
begin
  delete from public.fila_coleta;
  r := public.registrar_pesquisa(3525904, null, 'f1');
  select count(*) into n from public.fila_coleta;
  perform pg_temp.afirmar(n = 0 and (r ->> 'coleta_ia_ativa')::boolean = false, 'coleta desligada não enfileira');

  update public.configuracoes set valor = 'true'::jsonb where chave = 'coleta_ia_ativa';
  update public.configuracoes set valor = valor || '{"max_cidades_sob_demanda_por_dia":1}' where chave = 'fila';
  r := public.registrar_pesquisa(3525904, null, 'f2');
  select count(*) into n from public.fila_coleta where municipio_id = 3525904 and motivo = 'pesquisa' and prioridade = 1;
  perform pg_temp.afirmar(n = 4 and (r ->> 'sob_demanda')::int = 4, '4 grupos sob demanda (veio ' || n || ')');
  select count(*) into n from public.valores where municipio_id = 3525904 and status = 'coletando';
  perform pg_temp.afirmar(n = 40, 'campos coletando = 40 (veio ' || n || ')');
  r := public.registrar_pesquisa(3550308, null, 'f3');           -- 2ª cidade do dia: acima do limite
  select count(*) into n from public.fila_coleta where municipio_id = 3550308 and motivo = 'agendada' and prioridade = 3;
  perform pg_temp.afirmar(n = 4 and (r ->> 'limite_diario_atingido')::boolean, 'limite diário → rotina (veio ' || n || ')');
  r := public.registrar_pesquisa(3525904, null, 'f4');           -- mesma cidade: não duplica
  select count(*) into n from public.fila_coleta where municipio_id = 3525904;
  perform pg_temp.afirmar(n = 4, 'sem duplicar na fila');
  perform pg_temp.ok('registrar_pesquisa (desligada, sob demanda, limite diário, sem duplicar)');
end $$;

-- ---------- 5. idade mínima sob demanda + fonte gratuita ----------
do $$
declare n int; v_exec bigint; g_mensal smallint := 5; ok boolean;
begin
  delete from public.fila_coleta;
  update public.configuracoes set valor = valor || '{"max_cidades_sob_demanda_por_dia":30}' where chave = 'fila';
  -- Alfenas: todo o grupo mensal coletado há 30 dias (idade mínima do mensal = 90)
  insert into public.execucoes (origem, status) values ('agendada', 'sucesso') returning id into v_exec;
  insert into public.valores (municipio_id, indicador_id, valor_num, valor_exibicao, status, coletado_em, execucao_id)
  select 3101607, i.id, 10, 'x', 'publicado', now() - interval '30 days', v_exec
    from public.indicadores i where i.origem = 'ia' and i.grupo_id = g_mensal
  on conflict (municipio_id, indicador_id) do update set status = 'publicado', coletado_em = excluded.coletado_em;
  perform pg_temp.afirmar(not public.grupo_precisa_coleta(3101607, g_mensal, 90), 'dado de 30 dias não recoleta (idade 90)');
  perform public.registrar_pesquisa(3101607, null, 'i1');
  select count(*) into n from public.fila_coleta where municipio_id = 3101607 and grupo_id = g_mensal;
  perform pg_temp.afirmar(n = 0, 'mensal fora da fila');
  select count(*) into n from public.fila_coleta where municipio_id = 3101607;
  perform pg_temp.afirmar(n = 3, 'os outros 3 grupos (sem dado) entram (veio ' || n || ')');
  update public.valores set coletado_em = now() - interval '100 days' where municipio_id = 3101607;
  perform pg_temp.afirmar(public.grupo_precisa_coleta(3101607, g_mensal, 90), 'dado de 100 dias recoleta');

  -- fonte gratuita: gasolina de Alfenas vem da ANP (execução com fonte)
  insert into public.execucoes (origem, status, fonte) values ('agendada', 'sucesso', 'anp_combustiveis') returning id into v_exec;
  update public.valores set coletado_em = now() where municipio_id = 3101607;
  update public.valores set valor_num = 6.45, valor_exibicao = 'R$ 6,45', execucao_id = v_exec, coletado_em = now() - interval '400 days'
   where municipio_id = 3101607 and indicador_id = (select id from public.indicadores where chave = 'cGas');
  select fonte_gratuita into ok from public.valores where municipio_id = 3101607 and indicador_id = (select id from public.indicadores where chave = 'cGas');
  perform pg_temp.afirmar(ok, 'carga gratuita marca fonte_gratuita');
  perform pg_temp.afirmar(not public.grupo_precisa_coleta(3101607, g_mensal, 90), 'gratuito velho não força coleta');
  perform pg_temp.ok('idade mínima por grupo e pulo de fonte gratuita na fila');
end $$;

-- ---------- 6. gravação: publicar, sem mudança, revisão, inválidos, trava gratuita ----------
do $$
declare
  v_exec bigint; r jsonb; v public.valores; h public.historico; n int;
  id_apto int := (select id from public.indicadores where chave = 'cApto2');
  id_gas  int := (select id from public.indicadores where chave = 'cGas');
  url text := 'https://www.exemplo.com.br/aluguel';
begin
  delete from public.valores where municipio_id = 3525904;
  v_exec := public.coleta_iniciar_execucao(5::smallint, 'sob_demanda', 'claude-haiku-5-5', 'claude_web_search');

  -- 1ª coleta → publica direto
  r := public.coleta_gravar_itens(v_exec, 3525904, format('[{"chave":"cApto2","valor_num":2500,"fonte_nome":"Zap","fonte_url":"%s","data_referencia":"2026-10-01","confianca":0.9}]', url)::jsonb);
  select * into v from public.valores where municipio_id = 3525904 and indicador_id = id_apto;
  perform pg_temp.afirmar((r ->> 'publicados')::int = 1 and v.status = 'publicado' and v.valor_exibicao = 'R$ 2.500,00' and not v.fonte_gratuita, '1ª coleta publica');

  -- mesmo valor → sem_mudanca
  r := public.coleta_gravar_itens(v_exec, 3525904, format('[{"chave":"cApto2","valor_num":2500,"fonte_url":"%s","confianca":0.9}]', url)::jsonb);
  perform pg_temp.afirmar((r ->> 'sem_mudanca')::int = 1, 'sem mudança');

  -- +10% (limite do mensal 15%) → publica
  r := public.coleta_gravar_itens(v_exec, 3525904, format('[{"chave":"cApto2","valor_num":2750,"fonte_url":"%s","confianca":0.9}]', url)::jsonb);
  select * into v from public.valores where municipio_id = 3525904 and indicador_id = id_apto;
  perform pg_temp.afirmar((r ->> 'publicados')::int = 1 and v.valor_num = 2750, '+10% publica');

  -- +50% → pendente, valor publicado não muda
  r := public.coleta_gravar_itens(v_exec, 3525904, format('[{"chave":"cApto2","valor_num":4125,"fonte_url":"%s","confianca":0.9}]', url)::jsonb);
  select * into v from public.valores where municipio_id = 3525904 and indicador_id = id_apto;
  select * into h from public.historico where municipio_id = 3525904 and indicador_id = id_apto and status = 'pendente';
  perform pg_temp.afirmar((r ->> 'pendentes')::int = 1 and v.valor_num = 2750 and h.variacao_pct = 50 and h.motivo like 'variação de 50%', '+50% vai para revisão');

  -- nova coleta pendente substitui a anterior
  r := public.coleta_gravar_itens(v_exec, 3525904, format('[{"chave":"cApto2","valor_num":4400,"fonte_url":"%s","confianca":0.9}]', url)::jsonb);
  select count(*) into n from public.historico where municipio_id = 3525904 and indicador_id = id_apto and status = 'pendente';
  perform pg_temp.afirmar(n = 1, 'um pendente por campo');

  -- aprovar (função existente) publica o valor revisado
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  select * into h from public.historico where municipio_id = 3525904 and indicador_id = id_apto and status = 'pendente';
  perform public.aprovar_revisao(h.id, 4300, null, 'R$ 4.300,00', 'conferido');
  select * into v from public.valores where municipio_id = 3525904 and indicador_id = id_apto;
  perform pg_temp.afirmar(v.valor_num = 4300 and v.status = 'publicado', 'aprovar com edição publica');

  -- confiança baixa → pendente
  r := public.coleta_gravar_itens(v_exec, 3525904, format('[{"chave":"cApto2","valor_num":4350,"fonte_url":"%s","confianca":0.2}]', url)::jsonb);
  perform pg_temp.afirmar((r ->> 'pendentes')::int = 1, 'confiança baixa → revisão');

  -- inválidos: fora da faixa, sem url, data futura → historico 'invalido' e campo vira 'erro' (era vazio)
  r := public.coleta_gravar_itens(v_exec, 3525904,
        '[{"chave":"cCasa1","valor_num":5,"fonte_url":"https://a.com.br"},
          {"chave":"cCasa2","valor_num":1500},
          {"chave":"cCasa3","valor_num":1500,"fonte_url":"https://a.com.br","data_referencia":"2099-01-01"},
          {"chave":"nao_existe","valor_num":1}]'::jsonb);
  perform pg_temp.afirmar((r ->> 'invalidos')::int = 3 and (r ->> 'ignorados')::int = 1, 'inválidos e ignorado');
  select count(*) into n from public.historico where execucao_id = v_exec and status = 'invalido';
  perform pg_temp.afirmar(n = 3, 'historico com 3 inválidos');
  select count(*) into n from public.valores vv join public.indicadores i on i.id = vv.indicador_id
   where vv.municipio_id = 3525904 and i.chave in ('cCasa1','cCasa2','cCasa3') and vv.status = 'erro' and vv.coletado_em is not null;
  perform pg_temp.afirmar(n = 3, 'campos inválidos ficam erro com data da tentativa');

  -- texto: 1ª publica, mudança vai para revisão
  r := public.coleta_gravar_itens(v_exec, 3525904, '[{"chave":"atracoes","valor_texto":"Serra do Japi, Parque da Cidade","fonte_url":"https://jundiai.sp.gov.br"}]');
  r := public.coleta_gravar_itens(v_exec, 3525904, '[{"chave":"atracoes","valor_texto":"Serra do Japi","fonte_url":"https://jundiai.sp.gov.br"}]');
  perform pg_temp.afirmar((r ->> 'pendentes')::int = 1, 'texto mudou → revisão');

  -- ausentes
  r := public.coleta_gravar_itens(v_exec, 3525904, '[]', array['cNet']);
  select * into v from public.valores where municipio_id = 3525904 and indicador_id = (select id from public.indicadores where chave = 'cNet');
  perform pg_temp.afirmar((r ->> 'ausentes')::int = 1 and v.status = 'erro', 'não encontrado → erro');

  -- trava: gasolina de Alfenas é gratuita → pulada, valor intacto
  r := public.coleta_gravar_itens(v_exec, 3101607, '[{"chave":"cGas","valor_num":7.99,"fonte_url":"https://a.com.br"}]');
  select * into v from public.valores where municipio_id = 3101607 and indicador_id = id_gas;
  perform pg_temp.afirmar((r ->> 'gratuitos')::int = 1 and v.valor_num = 6.45, 'fonte gratuita pulada');
  -- e mesmo um update direto com execução da IA é barrado pelo gatilho
  begin
    update public.valores set valor_num = 7.99, execucao_id = v_exec where municipio_id = 3101607 and indicador_id = id_gas;
    perform pg_temp.afirmar(false, 'gatilho deveria barrar');
  exception when insufficient_privilege then null;
  end;

  -- finalizar: métricas e variação média
  perform public.coleta_finalizar_execucao(v_exec, 'sucesso', '{"municipios":2,"campos_consultados":12,"buscas":4,"tokens_entrada":1000,"tokens_saida":200,"custo_usd":0.0421}');
  select count(*) into n from public.execucoes e
   where e.id = v_exec and e.status = 'sucesso' and e.fim is not null and e.buscas = 4 and e.custo_usd = 0.0421
     and e.campos_alterados = 3 and e.campos_revisao = 2 and e.campos_invalidos = 4 and e.variacao_media_pct > 0;
  perform pg_temp.afirmar(n = 1, 'execução finalizada com métricas');
  perform public.coleta_finalizar_execucao(v_exec, 'limite_atingido', '{}');
  perform pg_temp.afirmar((select status from public.execucoes where id = v_exec) = 'limite_atingido', 'status limite_atingido');
  perform pg_temp.ok('coleta_gravar_itens (publicar, sem mudança, revisão, inválidos, ausentes, trava gratuita) e finalizar');
end $$;

-- ---------- 7. fila: lote, devolver, erro com espera, máximo de tentativas ----------
do $$
declare l jsonb; n int; f bigint;
begin
  delete from public.fila_coleta;
  insert into public.fila_coleta (municipio_id, grupo_id, prioridade, motivo) values
    (3525904, 5, 1, 'pesquisa'), (3550308, 5, 3, 'agendada'), (3101607, 4, 0, 'manual');
  l := public.coleta_pegar_lote(2);
  perform pg_temp.afirmar(jsonb_array_length(l) = 2 and (l -> 0 ->> 'motivo') = 'manual' and (l -> 1 ->> 'motivo') = 'pesquisa', 'lote por prioridade');
  f := (l -> 0 ->> 'fila_id')::bigint;
  perform public.coleta_concluir_item(f, 'devolver', null, 'limite de gasto');
  select tentativas into n from public.fila_coleta where id = f;
  perform pg_temp.afirmar(n = 0 and (select status from public.fila_coleta where id = f) = 'pendente', 'devolver não gasta tentativa');
  f := (l -> 1 ->> 'fila_id')::bigint;
  perform public.coleta_concluir_item(f, 'erro', null, 'HTTP 429');
  perform pg_temp.afirmar((select status from public.fila_coleta where id = f) = 'pendente', 'erro volta para a fila');
  l := public.coleta_pegar_lote(5);
  perform pg_temp.afirmar(jsonb_array_length(l) = 2
                          and not exists (select 1 from jsonb_array_elements(l) x where (x ->> 'fila_id')::bigint = f), 'espera antes de tentar de novo');
  perform public.coleta_concluir_item((l -> 0 ->> 'fila_id')::bigint, 'concluida', null, null);
  update public.fila_coleta set tentativas = 3, iniciado_em = now() - interval '1 hour', status = 'pendente' where id = f;
  perform public.coleta_pegar_lote(5);
  perform pg_temp.afirmar((select status from public.fila_coleta where id = f) = 'erro', 'desiste após o máximo de tentativas');
  perform pg_temp.afirmar(exists (select 1 from public.fila_coleta where status = 'concluida'), 'concluída');
  perform pg_temp.ok('fila (prioridade, devolver, espera, tentativas)');
end $$;

-- ---------- 8. disparo ----------
do $$
begin
  update public.configuracoes set valor = 'false'::jsonb where chave = 'coleta_ia_ativa';
  perform pg_temp.afirmar(public.disparar_coleta() = 'coleta desligada', 'disparo desligado');
  update public.configuracoes set valor = 'true'::jsonb where chave = 'coleta_ia_ativa';
  delete from public.fila_coleta;
  perform pg_temp.afirmar(public.disparar_coleta() = 'fila vazia', 'disparo sem fila');
  insert into public.fila_coleta (municipio_id, grupo_id, motivo) values (3525904, 3, 'manual');
  perform pg_temp.afirmar(public.disparar_coleta() in ('Vault indisponível', 'pg_net indisponível', 'segredos coleta_url / coleta_segredo ausentes no Vault', 'disparada'), 'disparo com fila');
  perform pg_temp.ok('disparar_coleta: ' || public.disparar_coleta());
end $$;

-- ---------- 9. piloto ----------
do $$
declare v_rod bigint; l jsonb; r jsonb; n int; t bigint;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  v_rod := public.piloto_criar();
  select count(*) into n from public.piloto_tarefas where rodada_id = v_rod;
  perform pg_temp.afirmar(n = 3 * 5 * 4, '3 combinações × 5 cidades × 4 grupos (veio ' || n || ')');
  l := public.piloto_pegar_tarefas(v_rod, 2);
  t := (l -> 0 ->> 'tarefa_id')::bigint;
  r := public.piloto_gravar(t, '[{"chave":"fundacao","valor_num":1655,"fonte_url":"https://pt.wikipedia.org/wiki/Jundia%C3%AD","confianca":0.95},
                                {"chave":"faixa_cep","valor_texto":"132","fonte_url":"https://a.com.br"}]', array['cNet'],
                           '{"buscas":2,"tokens_entrada":3000,"tokens_saida":400,"custo_usd":0.0123,"tempo_ms":8100}');
  perform pg_temp.afirmar((r ->> 'validos')::int = 1 and (r ->> 'invalidos')::int = 1, 'piloto valida');
  select count(*) into n from public.valores v join public.indicadores i on i.id = v.indicador_id where i.chave = 'fundacao' and v.status = 'publicado';
  perform pg_temp.afirmar(n = 0, 'piloto não publica em valores');
  r := public.piloto_resumo(v_rod);
  perform pg_temp.afirmar(jsonb_array_length(r -> 'combinacoes') = 3 and jsonb_array_length(r -> 'resultados') = 3, 'resumo do piloto');
  perform pg_temp.ok('piloto (criar, pegar, gravar, resumo)');
end $$;

-- ---------- 10. painel e permissões ----------
do $$
declare p jsonb;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  p := public.coleta_painel();
  perform pg_temp.afirmar(p ? 'temperaturas' and p ? 'custo_30d' and (p ->> 'revisoes_pendentes')::int >= 1, 'coleta_painel');
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b2', true);
  begin
    perform public.coleta_painel();
    perform pg_temp.afirmar(false, 'não-admin não vê o painel');
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.ok('coleta_painel só admin');
end $$;

set role anon;
do $$
begin
  begin
    perform public.coleta_gravar_itens(1, 3525904, '[]');
    raise exception 'FALHOU: visitante executou coleta_gravar_itens';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.disparar_coleta();
    raise exception 'FALHOU: visitante executou disparar_coleta';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok: visitante não executa funções da coleta';
end $$;
reset role;
select 'TODOS OS TESTES PASSARAM' as resultado;
