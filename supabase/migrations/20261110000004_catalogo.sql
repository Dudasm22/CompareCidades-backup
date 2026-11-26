-- =====================================================================
-- CompareCidades · Migration 4/5 · CATÁLOGO
-- 5 grupos de frequência, configurações e 102 indicadores:
--   5 do IBGE, 82 coletados pela IA, 15 calculados (questionário de gastos).
-- Gerado a partir de dadosPlanilhaCompleta do protótipo (mesma ordem e textos).
-- Nenhum valor de cidade é inserido.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Grupos de frequência
-- intervalo_dias null = não recoleta sozinho (só se faltar dado ou "rodar agora")
-- limite_gasto_usd = teto por execução · limite_variacao_pct = acima disso vai para revisão
-- (nas cidades mornas o intervalo é multiplicado por configuracoes.temperatura.multiplicador_morna)
-- ---------------------------------------------------------------------
insert into public.grupos (id, chave, nome, descricao, intervalo_dias, limite_gasto_usd, limite_variacao_pct, ordem) values
  (1, 'fixo',        'Dados fixos',    'Fundação, CEP, DDD, distância da capital, clima. Coletados uma vez.',             null, 1.00,  0, 1),
  (2, 'eventual',    'Eventuais',      'Mudam em datas conhecidas (ex.: prefeito após eleição). Só manual ou se faltar.', null, 1.00,  0, 2),
  (3, 'anual',       'Anuais',         'Indicadores socioeconômicos publicados uma vez por ano (IDH, IDEB, rankings…).', 365,  2.00, 10, 3),
  (4, 'custo_anual', 'Custos anuais',  'Mensalidades, IPVA, seguro e plano de saúde (reajuste anual).',                   180,  2.00, 15, 4),
  (5, 'mensal',      'Custos mensais', 'Aluguel, contas, combustível, ônibus, cesta básica e prato feito.',              30,   1.00, 15, 5);

-- ---------------------------------------------------------------------
-- Configurações (editáveis no painel)
-- ---------------------------------------------------------------------
insert into public.configuracoes (chave, valor, descricao) values
  ('coleta', '{
     "modelo": "claude-sonnet-5-5",
     "busca_web": true,
     "max_buscas_por_chamada": 5,
     "limite_gasto_mensal_usd": 20,
     "publicar_primeira_coleta": true,
     "revisar_mudanca_texto": true
   }'::jsonb, 'Modelo de IA, busca web, teto mensal de gasto e regras de publicação.'),
  ('fila', '{
     "max_cidades_sob_demanda_por_dia": 30,
     "max_tentativas": 3,
     "itens_por_execucao": 5
   }'::jsonb, 'Limite diário de cidades coletadas sob demanda (acima disso vão para a rotina), tentativas e lote.'),
  ('temperatura', '{
     "ativa_dias": 30,
     "morna_dias": 180,
     "multiplicador_morna": 2
   }'::jsonb, 'Ativa: pesquisada até N dias ou prioritária. Morna: até N dias, intervalo multiplicado. Fria: fora da rotina.'),
  ('sugestao_intervalo', '{
     "execucoes_consecutivas": 3,
     "variacao_media_max_pct": 2
   }'::jsonb, 'Sugere dobrar o intervalo quando as últimas N execuções do grupo variaram menos que X%.'),
  ('estatisticas', '{
     "dedup_minutos": 10
   }'::jsonb, 'Ignora a mesma pesquisa da mesma sessão dentro de N minutos.');

-- ---------------------------------------------------------------------
-- Indicadores
-- ---------------------------------------------------------------------
insert into public.indicadores
  (id, chave, nome, unidade, bloco, subbloco, ordem, origem, grupo_id, tipo, comparavel, calculo, faixa_min, faixa_max, fonte_sugerida, instrucao_ia)
values
  (1, 'fundacao', 'Ano de Fundação', 'Ano', 'Informações Gerais', 'Sobre', 1, 'ia', 1, 'numero', true, null, 1500, 2030, 'IBGE Cidades / site da prefeitura', 'Ano de fundação ou emancipação política (4 dígitos).'),
  (2, 'hab', 'Habitantes', 'QTD', 'Informações Gerais', 'Sobre', 2, 'ibge', 3, 'numero', true, null, 0, null, 'IBGE — Censo 2022 (tabela 4714)', null),
  (3, 'area', 'Tamanho', 'M2', 'Informações Gerais', 'Sobre', 3, 'ibge', 1, 'numero', true, null, 0, null, 'IBGE — Censo 2022 (tabela 4714)', null),
  (4, 'idade_media', 'Idade Média da População', 'Ano', 'Informações Gerais', 'Sobre', 4, 'ia', 3, 'numero', true, null, 15, 60, 'IBGE — Censo 2022', 'Idade média (ou mediana) da população, em anos.'),
  (5, 'atracoes', 'Principais Atrações da Cidade', 'Texto', 'Informações Gerais', 'Sobre', 5, 'ia', 3, 'texto', false, null, null, null, 'Prefeitura / secretaria de turismo', 'Até 3 atrações principais, separadas por vírgula.'),
  (6, 'cidades_proximas', 'As 3 cidades mais próximas', 'Texto', 'Informações Gerais', 'Sobre', 6, 'ia', 3, 'texto', false, null, null, null, 'IBGE / mapas', 'Os 3 municípios mais próximos, separados por vírgula.'),
  (7, 'divida_publica', 'Dívida Pública', 'R$', 'Informações Gerais', 'Sobre', 7, 'ia', 3, 'texto', false, null, null, null, 'Tesouro Nacional (SICONFI) / TCE', 'Classifique em: Baixa / Controlada, Equilibrada / Saudável, Moderada / Em ajuste ou Alta / Preocupante, pela relação dívida consolidada ÷ receita corrente líquida.'),
  (8, 'prefeito', 'Atual Prefeito e Partido', 'Texto', 'Informações Gerais', 'Sobre', 8, 'ia', 2, 'texto', false, null, null, null, 'TSE / site da prefeitura', 'Prefeito em exercício e sigla do partido, no formato: Nome (SIGLA).'),
  (9, 'codigo_ibge', 'Código IBGE', 'Número', 'Informações Gerais', 'Sobre', 9, 'ibge', 1, 'numero', false, null, null, null, 'IBGE — API de Localidades', null),
  (10, 'faixa_cep', 'Faixa de CEP', 'CEP', 'Informações Gerais', 'Sobre', 10, 'ia', 1, 'faixa', false, null, null, null, 'Correios', 'Faixa de CEP do município, formato 00000-000 a 00000-000.'),
  (11, 'ddd', 'DDD', 'Número', 'Informações Gerais', 'Sobre', 11, 'ia', 1, 'numero', false, null, null, null, 'Anatel', 'Código DDD de 2 dígitos.'),
  (12, 'meso', 'Meso Região', 'Texto', 'Informações Gerais', 'Localização', 12, 'ibge', 1, 'texto', false, null, null, null, 'IBGE — API de Localidades', null),
  (13, 'micro', 'Micro Região', 'Texto', 'Informações Gerais', 'Localização', 13, 'ibge', 1, 'texto', false, null, null, null, 'IBGE — API de Localidades', null),
  (14, 'capNome', 'Capital mais Próxima', 'Texto', 'Informações Gerais', 'Localização', 14, 'ia', 1, 'texto', false, null, null, null, 'IBGE', 'Nome da capital estadual mais próxima.'),
  (15, 'capKm', 'KM da Capital Mais Próxima', 'KM', 'Informações Gerais', 'Localização', 15, 'ia', 1, 'numero', true, null, 0, 4000, 'Rota rodoviária', 'Distância rodoviária até a capital mais próxima, em km (só o número).'),
  (16, 'melhor_regiao', 'Melhor Região para Morar (Norte, Sul, Leste e Oeste)', 'Texto', 'Informações Gerais', 'Localização', 16, 'ia', 3, 'texto', false, null, null, null, 'Imobiliárias / notícias locais', 'Região da cidade (Norte, Sul, Leste, Oeste ou Centro) mais bem avaliada para morar, com o motivo em poucas palavras.'),
  (17, 'txDes', 'Taxa de Desemprego', '%', 'Informações Gerais', 'Economia', 17, 'ia', 3, 'percentual', true, null, 0, 100, 'IBGE PNAD Contínua / CAGED', 'Taxa de desemprego mais recente do município ou da região, em %.'),
  (18, 'rkEst', 'Ranking Desemprego Estado', 'Posição', 'Informações Gerais', 'Economia', 18, 'ia', 3, 'posicao', true, null, 1, null, 'IBGE / CAGED', 'Posição no ranking (1 = melhor). Informe a fonte do ranking.'),
  (19, 'rkBr', 'Ranking Desemprego Brasil', 'Posição', 'Informações Gerais', 'Economia', 19, 'ia', 3, 'posicao', true, null, 1, null, 'IBGE / CAGED', 'Posição no ranking (1 = melhor). Informe a fonte do ranking.'),
  (20, 'salMed', 'Salário Médio', 'R$', 'Informações Gerais', 'Economia', 20, 'ia', 3, 'moeda', true, null, 500, 50000, 'IBGE Cidades (Cadastro Central de Empresas)', 'Salário médio mensal dos trabalhadores formais em R$. O IBGE informa em salários mínimos: converta pelo mínimo do ano de referência.'),
  (21, 'atividade_1', 'Principal Atividade Economica da Região e seu %', 'Texto e %', 'Informações Gerais', 'Economia', 21, 'ia', 3, 'texto', false, null, null, null, 'IBGE — PIB dos Municípios', 'Setor e participação no PIB municipal, formato: Setor (xx%).'),
  (22, 'atividade_2', 'Segunda Atividade Economica da Região e seu %', 'Texto e %', 'Informações Gerais', 'Economia', 22, 'ia', 3, 'texto', false, null, null, null, 'IBGE — PIB dos Municípios', 'Setor e participação no PIB municipal, formato: Setor (xx%).'),
  (23, 'atividade_3', 'Terceira Atividade Economica da Região e seu %', 'Texto e %', 'Informações Gerais', 'Economia', 23, 'ia', 3, 'texto', false, null, null, null, 'IBGE — PIB dos Municípios', 'Setor e participação no PIB municipal, formato: Setor (xx%).'),
  (24, 'atividade_outras', 'Outras Atividade Economica da Região e seu %', 'Texto e %', 'Informações Gerais', 'Economia', 24, 'ia', 3, 'texto', false, null, null, null, 'IBGE — PIB dos Municípios', 'Demais setores somados, formato: Outros (xx%).'),
  (25, 'empresas', 'Principais Empresas da Região', 'Texto', 'Informações Gerais', 'Economia', 25, 'ia', 3, 'texto', false, null, null, null, 'Associação comercial / notícias', 'Até 5 maiores empresas empregadoras, separadas por vírgula.'),
  (26, 'natal', 'Índice de Natalidade', '%', 'Informações Gerais', 'Saúde', 26, 'ia', 3, 'percentual', true, null, 0, 100, 'DataSUS (SINASC) / órgão estadual', 'Taxa bruta de natalidade, em % da população.'),
  (27, 'mort', 'Índice de Mortalidade', '%', 'Informações Gerais', 'Saúde', 27, 'ia', 3, 'percentual', true, null, 0, 100, 'DataSUS (SIM) / órgão estadual', 'Taxa bruta de mortalidade, em % da população.'),
  (28, 'saudeIdx', 'Índice de Saúde', '%', 'Informações Gerais', 'Saúde', 28, 'ia', 3, 'percentual', true, null, 0, 100, 'IDSUS / índice estadual', 'Índice de desempenho da saúde, em %. Informe qual índice foi usado.'),
  (29, 'hospPub', 'Hospitáis Públicos', 'QTD', 'Informações Gerais', 'Saúde', 29, 'ia', 3, 'numero', true, null, null, null, 'CNES / DataSUS', 'Quantidade de hospitais públicos no município.'),
  (30, 'hospPriv', 'Hospitáis Particulares', 'QTD', 'Informações Gerais', 'Saúde', 30, 'ia', 3, 'numero', true, null, null, null, 'CNES / DataSUS', 'Quantidade de hospitais particulares no município.'),
  (31, 'ideb', 'Índice do IDEB', 'Nota', 'Informações Gerais', 'Educação', 31, 'ia', 3, 'numero', true, null, 0, 10, 'INEP', 'IDEB dos anos iniciais da rede pública, edição mais recente.'),
  (32, 'ioeb', 'Índice do IOEB', 'Nota', 'Informações Gerais', 'Educação', 32, 'ia', 3, 'numero', true, null, 0, 10, 'IOEB — Instituto Positivo', 'Nota do IOEB mais recente.'),
  (33, 'rkEdEst', 'Ranking Educação Estado', 'Posição', 'Informações Gerais', 'Educação', 33, 'ia', 3, 'posicao', true, null, 1, null, 'INEP (IDEB)', 'Posição no ranking (1 = melhor). Informe a fonte do ranking.'),
  (34, 'rkEdBr', 'Ranking Educação Brasil', 'Número', 'Informações Gerais', 'Educação', 34, 'ia', 3, 'posicao', true, null, 1, null, 'INEP (IDEB)', 'Posição no ranking (1 = melhor). Informe a fonte do ranking.'),
  (35, 'escPub', 'Escolas e Colégios Públicos', 'QTD', 'Informações Gerais', 'Educação', 35, 'ia', 3, 'numero', true, null, null, null, 'INEP — Censo Escolar', 'Quantidade de escolas públicas.'),
  (36, 'facPub', 'Faculdades Públicas', 'QTD', 'Informações Gerais', 'Educação', 36, 'ia', 3, 'numero', true, null, null, null, 'e-MEC', 'Instituições de ensino superior públicas com campus no município.'),
  (37, 'escPriv', 'Escolas e Colégios Particiulares', 'QTD', 'Informações Gerais', 'Educação', 37, 'ia', 3, 'numero', true, null, null, null, 'INEP — Censo Escolar', 'Quantidade de escolas particulares.'),
  (38, 'facPriv', 'Faculdades Particulares', 'QTD', 'Informações Gerais', 'Educação', 38, 'ia', 3, 'numero', true, null, null, null, 'e-MEC', 'Instituições de ensino superior particulares com campus no município.'),
  (39, 'crim', 'Índice de Criminalidade', '%', 'Informações Gerais', 'Segurança', 39, 'ia', 3, 'texto', false, null, null, null, 'Secretaria de Segurança Pública do estado', 'Classifique em: Baixo, Baixo-Médio, Médio, Médio-Alto ou Alto, com base nos indicadores da SSP.'),
  (40, 'hom', 'Índice de Homicidios por 100.000 Habitante', '%', 'Informações Gerais', 'Segurança', 40, 'ia', 3, 'percentual', true, null, 0, 100, 'Atlas da Violência / SSP', 'Homicídios em % da população (taxa por 100 mil ÷ 1000).'),
  (41, 'rkSegEst', 'Ranking Segurança Pública Estado', 'Posição', 'Informações Gerais', 'Segurança', 41, 'ia', 3, 'posicao', true, null, 1, null, 'Atlas da Violência / SSP', 'Posição no ranking (1 = melhor). Informe a fonte do ranking.'),
  (42, 'rkSegBr', 'Ranking Segurança Pública Brasil', 'Posição', 'Informações Gerais', 'Segurança', 42, 'ia', 3, 'posicao', true, null, 1, null, 'Atlas da Violência / SSP', 'Posição no ranking (1 = melhor). Informe a fonte do ranking.'),
  (43, 'del', 'Delegacias', 'QTD', 'Informações Gerais', 'Segurança', 43, 'ia', 3, 'numero', true, null, null, null, 'Secretaria de Segurança Pública do estado', 'Quantidade de delegacias de polícia civil.'),
  (44, 'efet', 'Efetivo Municipal por Habitante', 'QTD', 'Informações Gerais', 'Segurança', 44, 'ia', 3, 'texto', false, null, null, null, 'SSP / Guarda Municipal', 'Efetivo policial e de guarda municipal por habitante, formato: 1 por N.'),
  (45, 'san', 'Índice Saneamento Básico de Esgoto', '%', 'Informações Gerais', 'Saneamento', 45, 'ia', 3, 'percentual', true, null, 0, 100, 'SNIS / Instituto Trata Brasil', '% da população atendida por coleta de esgoto.'),
  (46, 'rkSanEst', 'Ranking Saneamento Estado', 'Ranking', 'Informações Gerais', 'Saneamento', 46, 'ia', 3, 'posicao', true, null, 1, null, 'Ranking do Saneamento — Instituto Trata Brasil', 'Posição no ranking (1 = melhor). Informe a fonte do ranking.'),
  (47, 'rkSanBr', 'Ranking Saneamento Brasil', 'Ranking', 'Informações Gerais', 'Saneamento', 47, 'ia', 3, 'posicao', true, null, 1, null, 'Ranking do Saneamento — Instituto Trata Brasil', 'Posição no ranking (1 = melhor). Informe a fonte do ranking.'),
  (48, 'idh', 'Índice de Qualidade de Vida (IDH)', 'Número', 'Informações Gerais', 'Qualidade', 48, 'ia', 3, 'numero', true, null, 0, 1, 'Atlas Brasil (PNUD)', 'IDHM, entre 0 e 1.'),
  (49, 'iqar', 'Índice da Qualidade do Ar (IQAr)', 'Número', 'Informações Gerais', 'Qualidade', 49, 'ia', 3, 'numero', true, null, 0, 500, 'Órgão ambiental estadual (ex.: CETESB)', 'Índice de Qualidade do Ar médio da estação mais próxima.'),
  (50, 'areaVerde', 'Índice de Área Verde (IAV)', '%', 'Informações Gerais', 'Qualidade', 50, 'ia', 3, 'percentual', true, null, 0, 100, 'Prefeitura / estudos urbanos', '% de área verde urbana.'),
  (51, 'aero', 'Aeroporto', 'QTD', 'Informações Gerais', 'Estrutura', 51, 'ia', 3, 'numero', true, null, null, null, 'ANAC', 'Aeroportos com voos regulares no município.'),
  (52, 'parq', 'Parques', 'QTD', 'Informações Gerais', 'Estrutura', 52, 'ia', 3, 'numero', true, null, null, null, 'Prefeitura', 'Quantidade de parques públicos.'),
  (53, 'shop', 'Shoppings', 'QTD', 'Informações Gerais', 'Estrutura', 53, 'ia', 3, 'numero', true, null, null, null, 'Abrasce', 'Quantidade de shopping centers.'),
  (54, 'cine', 'Cinemas', 'QTD', 'Informações Gerais', 'Estrutura', 54, 'ia', 3, 'numero', true, null, null, null, 'Ancine', 'Quantidade de cinemas.'),
  (55, 'teat', 'Teatros', 'QTD', 'Informações Gerais', 'Estrutura', 55, 'ia', 3, 'numero', true, null, null, null, 'Prefeitura / secretaria de cultura', 'Quantidade de teatros.'),
  (56, 'bib', 'Bibliotecas', 'QTD', 'Informações Gerais', 'Estrutura', 56, 'ia', 3, 'numero', true, null, null, null, 'Prefeitura / SNBP', 'Quantidade de bibliotecas públicas.'),
  (57, 'climPri', 'Mímima E máxima Primavera', 'Grau', 'Informações Gerais', 'Tempo', 57, 'ia', 1, 'faixa', false, null, null, null, 'INMET / Climatempo', 'Faixa média de temperatura na primavera, formato: 16°C a 26°C.'),
  (58, 'climVer', 'Mímima E máxima Verão', 'Grau', 'Informações Gerais', 'Tempo', 58, 'ia', 1, 'faixa', false, null, null, null, 'INMET / Climatempo', 'Faixa média de temperatura no verão, formato: 20°C a 30°C.'),
  (59, 'climOut', 'Mímima E máxima Outono', 'Grau', 'Informações Gerais', 'Tempo', 59, 'ia', 1, 'faixa', false, null, null, null, 'INMET / Climatempo', 'Faixa média de temperatura no outono, formato: 15°C a 25°C.'),
  (60, 'climInv', 'Mímima E máxima Inverno', 'Grau', 'Informações Gerais', 'Tempo', 60, 'ia', 1, 'faixa', false, null, null, null, 'INMET / Climatempo', 'Faixa média de temperatura no inverno, formato: 12°C a 23°C.'),
  (61, 'cCasa1', 'Aluguel (Casa 1 Quarto)', 'R$', 'Custos', 'Moradia', 61, 'ia', 5, 'moeda', true, null, 100, 30000, 'FipeZAP / ZAP Imóveis / QuintoAndar', 'Aluguel médio mensal de casa de 1 quarto, sem condomínio, em R$.'),
  (62, 'cCasa2', 'Aluguel (Casa 2 Quartos)', 'R$', 'Custos', 'Moradia', 62, 'ia', 5, 'moeda', true, null, 100, 30000, 'FipeZAP / ZAP Imóveis / QuintoAndar', 'Aluguel médio mensal de casa de 2 quartos, sem condomínio, em R$.'),
  (63, 'cCasa3', 'Aluguel (Casa 3 Quartos)', 'R$', 'Custos', 'Moradia', 63, 'ia', 5, 'moeda', true, null, 100, 30000, 'FipeZAP / ZAP Imóveis / QuintoAndar', 'Aluguel médio mensal de casa de 3 quartos, sem condomínio, em R$.'),
  (64, 'cApto2', 'Aluguel (Apartamento 2 Quartos)', 'R$', 'Custos', 'Moradia', 64, 'ia', 5, 'moeda', true, null, 100, 30000, 'FipeZAP / ZAP Imóveis / QuintoAndar', 'Aluguel médio mensal de apartamento de 2 quartos, sem condomínio, em R$.'),
  (65, 'cApto3', 'Aluguel (Apartamento 3 Quartos)', 'R$', 'Custos', 'Moradia', 65, 'ia', 5, 'moeda', true, null, 100, 30000, 'FipeZAP / ZAP Imóveis / QuintoAndar', 'Aluguel médio mensal de apartamento de 3 quartos, sem condomínio, em R$.'),
  (66, 'cAgua', 'Água', 'R$', 'Custos', 'Moradia', 66, 'ia', 5, 'moeda', true, null, 10, 1000, 'Tarifa da concessionária local', 'Conta média mensal de água de uma residência de 4 pessoas, em R$.'),
  (67, 'cEnergia', 'Energia', 'R$', 'Custos', 'Moradia', 67, 'ia', 5, 'moeda', true, null, 30, 2000, 'Tarifa da distribuidora (ANEEL)', 'Conta média mensal de energia de uma residência de 4 pessoas, em R$.'),
  (68, 'cNet', 'Internet', 'R$', 'Custos', 'Moradia', 68, 'ia', 5, 'moeda', true, null, 30, 1000, 'Operadoras locais', 'Mensalidade de banda larga fibra de cerca de 300 Mbps, em R$.'),
  (69, 'cGas', 'Custo Litro Gasolina', 'R$', 'Custos', 'Deslocamento', 69, 'ia', 5, 'moeda', true, null, 2, 15, 'ANP — Levantamento de Preços', 'Preço médio do litro da gasolina comum no município (ou no mais próximo pesquisado pela ANP).'),
  (70, 'cAlc', 'Custo Litro Alcool', 'R$', 'Custos', 'Deslocamento', 70, 'ia', 5, 'moeda', true, null, 2, 15, 'ANP — Levantamento de Preços', 'Preço médio do litro do etanol no município (ou no mais próximo pesquisado pela ANP).'),
  (71, 'cOniM', 'Custo da Passagem de ônibus municipal', 'R$', 'Custos', 'Deslocamento', 71, 'ia', 5, 'moeda', true, null, 0, 30, 'Prefeitura / empresa de transporte', 'Tarifa atual do ônibus municipal.'),
  (72, 'cOniI', 'Custo da Passagem de ônibus intermunicipal', 'R$', 'Custos', 'Deslocamento', 72, 'ia', 5, 'moeda', true, null, 0, 300, 'Agência estadual de transporte (ex.: ARTESP)', 'Passagem intermunicipal até a capital ou cidade-polo mais próxima.'),
  (73, 'cIpva', 'Custo Médio IPVA Carro', 'R$', 'Custos', 'Deslocamento', 73, 'ia', 4, 'moeda', true, null, 0, 20000, 'SEFAZ do estado', 'IPVA anual de um carro popular de 5 anos, em R$.'),
  (74, 'cSeg', 'Custo Médio Seguro Carro Popular', 'R$', 'Custos', 'Deslocamento', 74, 'ia', 4, 'moeda', true, null, 20, 2000, 'Corretoras / comparadores de seguro', 'Valor mensal do seguro de um carro popular, em R$.'),
  (75, 'cCesta', 'Mercado (Cesta Básica)', 'R$', 'Custos', 'Alimentação', 75, 'ia', 5, 'moeda', true, null, 100, 3000, 'DIEESE / PROCON', 'Valor mensal da cesta básica por pessoa. Sem pesquisa municipal, use a da capital do estado e indique na fonte.'),
  (76, 'cPf', 'Restaurante (Prato Feito)', 'R$', 'Custos', 'Alimentação', 76, 'ia', 5, 'moeda', true, null, 5, 200, 'Pesquisa de mercado local', 'Preço médio de um prato feito.'),
  (77, 'cPlano', 'Custo Médio Plano Saúde', 'R$', 'Custos', 'Saúde', 77, 'ia', 4, 'moeda', true, null, 50, 10000, 'ANS / operadoras', 'Mensalidade média de plano de saúde individual, adulto de 30 a 38 anos, enfermaria.'),
  (78, 'cMed', 'Custo Médio de Consulta Médica', 'R$', 'Custos', 'Saúde', 78, 'ia', 4, 'moeda', true, null, 50, 2000, 'Clínicas particulares', 'Valor médio de uma consulta médica particular.'),
  (79, 'cDent', 'Custo Médio de uma Restauração Dentária', 'R$', 'Custos', 'Saúde', 79, 'ia', 4, 'moeda', true, null, 50, 3000, 'Clínicas odontológicas', 'Valor médio de uma restauração dentária.'),
  (80, 'cVet', 'Consulta Veterinária', 'R$', 'Custos', 'Saúde', 80, 'ia', 4, 'moeda', true, null, 30, 1000, 'Clínicas veterinárias', 'Valor médio de uma consulta veterinária.'),
  (81, 'eJard', 'Escola (Jardim)', 'R$', 'Custos', 'Educação', 81, 'ia', 4, 'moeda', true, null, 100, 15000, 'Escolas particulares locais', 'Mensalidade média de escola particular — jardim.'),
  (82, 'ePre', 'Escola (Pré)', 'R$', 'Custos', 'Educação', 82, 'ia', 4, 'moeda', true, null, 100, 15000, 'Escolas particulares locais', 'Mensalidade média de escola particular — pré-escola.'),
  (83, 'eFund', 'Escola (Primeiro Ano do Ensino Fundamental)', 'R$', 'Custos', 'Educação', 83, 'ia', 4, 'moeda', true, null, 100, 15000, 'Escolas particulares locais', 'Mensalidade média de escola particular — 1º ano do fundamental.'),
  (84, 'eMedio', 'Escola (Primeiro Ano do Ensino Médio)', 'R$', 'Custos', 'Educação', 84, 'ia', 4, 'moeda', true, null, 100, 15000, 'Escolas particulares locais', 'Mensalidade média de escola particular — 1º ano do ensino médio.'),
  (85, 'fAdm', 'Faculdade (Administração)', 'R$', 'Custos', 'Educação', 85, 'ia', 4, 'moeda', true, null, 100, 10000, 'Faculdades particulares locais', 'Mensalidade média do curso de Administração.'),
  (86, 'fEng', 'Faculdade (Engenharia Mecânica)', 'R$', 'Custos', 'Educação', 86, 'ia', 4, 'moeda', true, null, 100, 10000, 'Faculdades particulares locais', 'Mensalidade média do curso de Engenharia Mecânica.'),
  (87, 'fMed', 'Faculdade (Medicina)', 'R$', 'Custos', 'Educação', 87, 'ia', 4, 'moeda', true, null, 1000, 30000, 'Faculdades particulares locais', 'Mensalidade média do curso de Medicina.'),
  (88, 'calc_aluguel', 'Aluguel', 'R$', 'Gastos Estimados', 'Moradia', 88, 'calculado', null, 'moeda', true, 'aluguel', null, null, null, null),
  (89, 'calc_agua', 'Água', 'R$', 'Gastos Estimados', 'Moradia', 89, 'calculado', null, 'moeda', true, 'agua', null, null, null, null),
  (90, 'calc_energia', 'Energia Elétrica', 'R$', 'Gastos Estimados', 'Moradia', 90, 'calculado', null, 'moeda', true, 'energia', null, null, null, null),
  (91, 'calc_internet', 'Internet', 'R$', 'Gastos Estimados', 'Moradia', 91, 'calculado', null, 'moeda', true, 'internet', null, null, null, null),
  (92, 'calc_comb_carros', 'Combustível + Manutenção (Carros)', 'R$', 'Gastos Estimados', 'Mobilidade', 92, 'calculado', null, 'moeda', true, 'comb_carros', null, null, null, null),
  (93, 'calc_ipva_seg', 'IPVA + Seguro (Carros)', 'R$', 'Gastos Estimados', 'Mobilidade', 93, 'calculado', null, 'moeda', true, 'ipva_seg', null, null, null, null),
  (94, 'calc_comb_motos', 'Combustível + Manutenção (Motos)', 'R$', 'Gastos Estimados', 'Mobilidade', 94, 'calculado', null, 'moeda', true, 'comb_motos', null, null, null, null),
  (95, 'calc_transp_pub', 'Transporte Público', 'R$', 'Gastos Estimados', 'Mobilidade', 95, 'calculado', null, 'moeda', true, 'transp_pub', null, null, null, null),
  (96, 'calc_escola', 'Escola (Pré / Fundamental / Médio)', 'R$', 'Gastos Estimados', 'Educação', 96, 'calculado', null, 'moeda', true, 'escola', null, null, null, null),
  (97, 'calc_faculdade', 'Faculdade', 'R$', 'Gastos Estimados', 'Educação', 97, 'calculado', null, 'moeda', true, 'faculdade', null, null, null, null),
  (98, 'calc_mercado', 'Mercado / Cesta Básica', 'R$', 'Gastos Estimados', 'Alimentação', 98, 'calculado', null, 'moeda', true, 'mercado', null, null, null, null),
  (99, 'calc_restaurante', 'Restaurante / Refeições Fora', 'R$', 'Gastos Estimados', 'Alimentação', 99, 'calculado', null, 'moeda', true, 'restaurante', null, null, null, null),
  (100, 'calc_plano_saude', 'Plano de Saúde (total família)', 'R$', 'Gastos Estimados', 'Saúde', 100, 'calculado', null, 'moeda', true, 'plano_saude', null, null, null, null),
  (101, 'calc_lazer', 'Lazer', 'R$', 'Gastos Estimados', 'Lazer', 101, 'calculado', null, 'moeda', true, 'lazer', null, null, null, null),
  (102, 'calc_gastoTotal', 'TOTAL MENSAL ESTIMADO', 'R$', 'Gastos Estimados', 'Total', 102, 'calculado', null, 'moeda', true, 'gastoTotal', null, null, null, null);
