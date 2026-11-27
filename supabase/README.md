# Supabase — CompareCidades

## Como aplicar (SQL Editor do Supabase)

Cole e rode **um arquivo por vez, nesta ordem**. Cada arquivo roda numa transação: se der erro, nada fica pela metade.

| # | Arquivo | Conteúdo |
|---|---------|----------|
| 1 | `migrations/20261110000001_estrutura.sql` | 12 tabelas |
| 2 | `migrations/20261110000002_seguranca.sql` | RLS, bucket `banners`, Realtime |
| 3 | `migrations/20261110000003_funcoes.sql` | busca, pesquisa + fila, temperatura, estatísticas, revisão |
| 4 | `migrations/20261110000004_catalogo.sql` | 5 grupos, configurações, 102 indicadores |
| 5 | `migrations/20261110000005_carga_ibge.sql` | função `carregar_ibge()` (versão inicial) |
| 6 | `migrations/20261117000006_site_banco.sql` | parâmetros do questionário (leitura pública) e `buscar_municipios` com filtro por UF |
| 7 | `migrations/20261118000007_dados_abertos_estrutura.sql` | origem `dados_abertos`, coordenadas, tabela `fontes_dados`, catálogo atualizado |
| 8 | `migrations/20261118000008_dados_abertos_cargas.sql` | cargas de fontes abertas + `carregar_dados_abertos()`; redefine `carregar_ibge()` |
| 9 | `migrations/20261118000009_agendamento_dados_abertos.sql` | pg_cron: dia 5 de cada mês, de madrugada |
| 10 | `migrations/20261119000010_automacao_cargas.sql` | IBGE sedes, Anatel e TSE viram automáticas (GitHub Actions, dia 6); origem certa em `execucoes` |
| 11 | `migrations/20261119000011_dados_abertos_2_estrutura.sql` | leva 2: `coleta_ia_ativa`, rankings configuráveis, `valores.fonte_gratuita` + trava contra a IA, regra de cobertura parcial, fontes novas e catálogo |
| 12 | `migrations/20261119000012_dados_abertos_2_cargas.sql` | leva 2: cargas IBGE (salário, PIB, desemprego, arborização, esgoto, IDHM), rankings, aeroportos, clima, `finalizar_cargas()` |
| 13 | `migrations/20261125000013_fontes_manuais_gov.sql` | Tesouro, SINISA e ANP passam a manuais (o gov.br bloqueia o GitHub Actions) |
| 14 | `migrations/20261125000014_fontes_gov_runner.sql` | Tesouro, SINISA e ANP voltam a automáticas: geradas no seu computador (runner do GitHub) |
| 15 | `migrations/20261126000015_corrigir_nomes_educacao.sql` | corrige "Ensino Médio" e "Engenharia Mecânica" |
| 16 | `migrations/20261126000016_banners_adsense.sql` | banners no banco + Google AdSense |
| 17 | `migrations/20261126000017_coleta_ia.sql` | **coleta com IA**: configurações, preços, temperatura nova, fila, gravação com validação e revisão, piloto, agendamento |
| 18 | `migrations/20261127000018_padroes_coleta.sql` | padrões de fábrica num lugar só (`configuracoes.padroes_coleta`), intervalos mensal 90 / custo anual 365 / anual 365 e "Voltar ao padrão" no painel |

As migrations 7 a 18 podem rodar de novo sem duplicar nada (se rodar a 7 de novo, rode a 10, a 11 e a 14 depois; se rodar a 11, rode a 14 depois).

## Cargas de dados abertos

**Automáticas** (rodam no banco; também agendadas todo dia 5):

```sql
set statement_timeout = '15min';
select public.carregar_ibge();            -- estados, municípios, código IBGE, meso, micro
select public.carregar_dados_abertos();   -- população, área, idade mediana, salário, PIB por setor,
                                          -- desemprego, arborização, esgoto (Censo), IDHM, distâncias, rankings
```

`carregar_dados_abertos()` devolve um resumo por fonte (status, período, municípios, erro).
Para recarregar mesmo sem período novo: `select public.carregar_dados_abertos('manual', true);`

**De arquivo (GitHub Actions, todo dia 6)** — IBGE sedes, Anatel DDD, TSE prefeitos,
DATASUS (SINASC/SIM e CNES), INEP (IDEB, escolas, faculdades), IBGE MUNIC, ANCINE, ANAC,
INMET e DIEESE (lista completa em `scripts/README.md`); no fim, `finalizar_cargas()`.

**Tesouro CAPAG, SINISA e ANP** — o gov.br corta a conexão vinda do GitHub (EUA): o mesmo workflow as
gera no **seu computador** (runner do GitHub instalado nele, grátis) e aplica no banco. Instalação e
plano B (`node scripts/cargas-manuais.js` + colar no SQL Editor) em `scripts/README.md`. O workflow `.github/workflows/dados-abertos.yml` roda os scripts de `scripts/`
e aplica os `.sql` gerados com `psql`. Precisa de um secret no GitHub:

1. Supabase → **Connect** → **Session pooler** → copie a URI
   (`postgresql://postgres.<ref>:[YOUR-PASSWORD]@aws-0-<regiao>.pooler.supabase.com:5432/postgres`).
2. Troque `[YOUR-PASSWORD]` pela senha do banco (caracteres especiais codificados em URL, ex.: `@` → `%40`).
3. GitHub → **Settings → Secrets and variables → Actions → New repository secret**:
   nome `SUPABASE_DB_URL`, valor a URI.

Rodar na hora: GitHub → **Actions → Cargas de dados abertos → Run workflow**. O resumo do job
mostra status, período e municípios de cada fonte; se alguma falhar, o job fica vermelho e o
GitHub avisa. Detalhes e a alternativa sem GitHub (colar o `.sql` no SQL Editor): `scripts/README.md`.

Regras de toda carga: descobre o período mais recente publicado; só grava se for mais novo
que o `data_referencia` do banco (ou se a fonte corrigiu o valor no mesmo período); o valor
anterior vai para `historico`; cada rodada fica em `execucoes` (fonte, municípios, erro, custo 0)
e atualiza `fontes_dados` (painel → aba de atualização).

## Fonte gratuita × IA

- `valores.fonte_gratuita = true`: valor gravado por carga de fonte aberta ou cálculo.
- **Trava**: gatilho `valores_protege_gratuito` — uma gravação que não vem de fonte gratuita (a IA
  grava com uma execução SEM `execucoes.fonte`) não pode mudar o conteúdo de um valor gratuito
  (dá erro). A marca é definida pelo banco; a IA não precisa (nem consegue) mexer nela.
- **Fila da IA**: `registrar_pesquisa` e `enfileirar_agendadas` pulam município × indicador com
  `fonte_gratuita`. A coleta com IA (etapa futura) também deve pular esses pares.
- **Cobertura parcial** (ANP combustíveis, DIEESE cesta): o indicador continua `ia`; o dado gratuito
  vale onde existe. Se o valor gratuito de um município ficar **mais de 2 períodos** atrás do mais
  recente da fonte (`configuracoes.fonte_gratuita`: `periodos_tolerados` e `meses_por_periodo`,
  padrão 12 meses; gasolina/etanol 1 mês; IDEB 24), `liberar_gratuitos_desatualizados()` tira a
  marca: o valor continua no site até a IA coletar um novo. Roda em `finalizar_cargas()`.
- **Rankings** (`configuracoes.rankings`): `direcao` `"maior"` = 1º é o maior valor (IDEB, esgoto);
  `"menor"` = 1º é o menor (homicídios, desemprego). Só entram municípios com o dado-base do
  período mais recente; empates dividem a posição.
- **Site**: `configuracoes.coleta_ia_ativa = false` → indicadores da IA sem valor mostram "em breve".

## Admin

Em *Authentication → Users → Add user*, crie o usuário com e-mail e senha. Depois:

```sql
insert into public.admins (user_id, nome)
select id, 'Administrador' from auth.users where email = 'SEU_EMAIL_AQUI';
```

## Regras principais

- **Visitante** só lê `estados`, `municipios`, `indicadores` ativos, `valores` e `banners` ativos. Grava só pelas funções `registrar_acesso` e `registrar_pesquisa`.
- **Admin** é quem está na tabela `admins`.
- **Coleta com IA (Edge Function `coletar`)** busca só indicadores de origem `ia`, pula os de fonte gratuita e usa a `service_role`. Detalhes em "Coleta com IA" abaixo.
- **Temperatura:** ativa (prioritária ou N pesquisas em X dias), morna (N pesquisas nos últimos dias da morna, intervalo × multiplicador) e fria (fora da rotina). Tudo ajustável no painel.
- **Sob demanda:** até `fila.max_cidades_sob_demanda_por_dia` cidades por dia. Acima disso, a cidade entra na rotina normal. Cada cidade × grupo tem no máximo uma coleta por vez.

## Coleta com IA

### Como funciona

```
pesquisa no site ──► registrar_pesquisa ──┐
rotina diária 04:00 (cc-coleta-rotina) ───┼──► fila_coleta (cidade × grupo)
botão "Rodar agora" (rodar_agora) ────────┘          │
                                                     ▼
pg_cron a cada minuto (cc-coleta-disparo) → disparar_coleta() → pg_net → Edge Function "coletar"
   (só se a coleta estiver ligada, houver fila e nenhuma rodada em andamento)
                                                     │
                     coleta_pegar_lote → busca + IA por tema → coleta_gravar_itens
                                                     │
            válido e 1ª coleta → publica · igual → sem_mudanca · variação acima do limite do
            grupo / texto mudou / confiança baixa → historico 'pendente' (aba Revisão) ·
            inválido → historico 'invalido' com o motivo
```

- **Temperatura** (`configuracoes.temperatura`, painel → Cidades): a cidade só fica **ativa** com
  `pesquisas_para_ativar` pesquisas (sessões diferentes) nos últimos `janela_ativacao_dias` — ou se
  for prioritária. **Morna**: o mesmo número de pesquisas nos últimos `morna_dias` (intervalo ×
  `multiplicador_morna`). **Fria**: fora da rotina.
- **Sob demanda** (`temperatura.idade_minima_sob_demanda_dias`, por grupo): quando alguém pesquisa,
  o grupo só vai para a fila se o dado faltar ou for mais velho que isso (`null` = só se faltar).
  Uma cidade visitada uma vez no ano não é recoletada a cada pesquisa.
- **Rotina** (`enfileirar_agendadas`, todo dia): ativas pelo `grupos.intervalo_dias`; mornas pelo
  intervalo × multiplicador. Grupo sem intervalo só entra se faltar dado.
- **Fonte gratuita**: indicadores com `valores.fonte_gratuita` são pulados na fila e na gravação; o
  gatilho `valores_protege_gratuito` barra qualquer gravação da IA neles.
- **Limites**: `grupos.limite_gasto_usd` por rodada (para com status `limite_atingido` e devolve o
  resto à fila), `coleta_ia.limite_gasto_mensal_usd` no mês, `coleta_ia.max_buscas_por_cidade`,
  `fila.max_cidades_sob_demanda_por_dia`, tentativas com espera (5 min × tentativa, máximo
  `fila.max_tentativas`) e repetição automática em erro de rede/429/5xx.
- **Custo**: `configuracoes.precos_ia` (painel → Provedor de IA → Tabela de preços), com cota grátis
  mensal por provedor de busca. **Confira os preços no site de cada provedor antes de ligar** — os
  valores iniciais são uma estimativa. Sem preço cadastrado para a combinação, a coleta não roda.
- **Provedores** (`coleta_ia.busca` + `coleta_ia.modelo`): `claude_web_search` (Claude com web
  search), `gemini_grounding` (Gemini com Google Search) e `serper` + extrator (`claude-*` ou
  `gemini-*`). `brave`, `tavily` e `exa` são pontos de extensão (comentário no topo de
  `functions/coletar/provedores.ts`). Com Claude Sonnet 5.5 a função liga o fallback do servidor
  (`fallbacks: "default"`): se o modelo recusar, a Anthropic tenta outro modelo automaticamente.

### Colocar no ar (uma vez)

1. **SQL Editor**: rode `migrations/20261126000017_coleta_ia.sql` (depois da 15 e da 16).
   Antes, ative em *Database → Extensions*: **pg_cron** e **pg_net** (se esquecer, a migration só
   avisa; ative e rode de novo).
2. **Secrets da Edge Function** (*Edge Functions → Secrets → Add new secret*):

   | Nome | Onde pegar | Precisa? |
   |---|---|---|
   | `COLETA_SEGREDO` | invente um texto longo e aleatório (ex.: gerador de senhas, 40+ caracteres) | sempre |
   | `ANTHROPIC_API_KEY` | console.anthropic.com → *API Keys* | para `claude_web_search` ou extrator `claude-*` |
   | `GEMINI_API_KEY` | aistudio.google.com → *Get API key* | para `gemini_grounding` ou extrator `gemini-*` |
   | `SERPER_API_KEY` | serper.dev → *API Key* | para `serper` |

   `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` o Supabase já fornece à função.
3. **Vault** (SQL Editor) — o disparo do pg_cron lê a URL e o segredo daqui, nunca do código:

   ```sql
   select vault.create_secret('https://SEU-PROJETO.supabase.co/functions/v1/coletar', 'coleta_url');
   select vault.create_secret('O MESMO TEXTO DO COLETA_SEGREDO', 'coleta_segredo');
   ```
   (para trocar depois: `select vault.update_secret(id, 'novo valor') from vault.secrets where name = 'coleta_segredo';`)
4. **Deploy da Edge Function** (Supabase CLI, na pasta do projeto):

   ```
   npx supabase login
   npx supabase link --project-ref SEU-PROJETO
   npx supabase functions deploy coletar --no-verify-jwt
   ```
   `--no-verify-jwt` porque o pg_cron chama com o segredo; a função confere o segredo ou o login de
   um admin por conta própria.
5. **Piloto** (painel → aba **Piloto** → *Nova rodada do piloto*): roda Jundiaí, São Paulo, Alfenas,
   Borá e Paraisópolis em cada combinação de `coleta_ia.piloto_combinacoes` e grava em
   `piloto_resultados` (não publica). Compare preenchidos, inválidos, custo e tempo; abra os links
   das fontes. **Faz chamadas pagas.**
6. Escolha a combinação no cartão **Provedor de IA**, confira os preços e **ligue a coleta** (a caixa
   no mesmo cartão = `configuracoes.coleta_ia_ativa`). O site passa de "em breve" para "coletando…".

### Testes locais (sem gastar)

- Edge Function (respostas simuladas dos provedores): `node --test supabase/functions/coletar/testes/`
- Banco: `testes/coleta_ia.sql` (migration 17) e `testes/padroes_coleta.sql` (migration 18) com cidades fictícias.
  **Só num banco de teste** (ele liga a coleta e grava dados de exemplo), nunca no de produção.
