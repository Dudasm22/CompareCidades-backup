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

As migrations 7 a 10 podem rodar de novo sem duplicar nada (se rodar a 7 de novo, rode a 10 depois).

## Cargas de dados abertos

**Automáticas** (rodam no banco; também agendadas todo dia 5):

```sql
set statement_timeout = '15min';
select public.carregar_ibge();            -- estados, municípios, código IBGE, meso, micro
select public.carregar_dados_abertos();   -- população, área, idade mediana, distâncias
```

`carregar_dados_abertos()` devolve um resumo por fonte (status, período, municípios, erro).
Para recarregar mesmo sem período novo: `select public.carregar_dados_abertos('manual', true);`

**De arquivo (GitHub Actions, todo dia 6)** — IBGE sedes (coordenadas + distâncias), Anatel DDD
e TSE prefeitos. O workflow `.github/workflows/dados-abertos.yml` roda os scripts de `scripts/`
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

## Admin

Em *Authentication → Users → Add user*, crie o usuário com e-mail e senha. Depois:

```sql
insert into public.admins (user_id, nome)
select id, 'Administrador' from auth.users where email = 'SEU_EMAIL_AQUI';
```

## Regras principais

- **Visitante** só lê `estados`, `municipios`, `indicadores` ativos, `valores` e `banners` ativos. Grava só pelas funções `registrar_acesso` e `registrar_pesquisa`.
- **Admin** é quem está na tabela `admins`.
- **Coleta com IA (Edge Function, etapa futura)** busca só indicadores de origem `ia` e usa a `service_role`.
- **Temperatura:** ativa (pesquisada em até 30 dias ou prioritária), morna (até 180 dias, com intervalo ×2) e fria (fora da rotina). Tudo ajustável em `configuracoes`.
- **Sob demanda:** até `fila.max_cidades_sob_demanda_por_dia` cidades por dia. Acima disso, a cidade entra na rotina normal. Cada cidade × grupo tem no máximo uma coleta por vez.
