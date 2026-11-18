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

As migrations 7, 8 e 9 podem rodar de novo sem duplicar nada.

## Cargas de dados abertos

**Automáticas** (rodam no banco; também agendadas todo dia 5):

```sql
set statement_timeout = '15min';
select public.carregar_ibge();            -- estados, municípios, código IBGE, meso, micro
select public.carregar_dados_abertos();   -- população, área, idade mediana, distâncias
```

`carregar_dados_abertos()` devolve um resumo por fonte (status, período, municípios, erro).
Para recarregar mesmo sem período novo: `select public.carregar_dados_abertos('manual', true);`

**Manuais** (script no computador gera um `.sql` — veja `scripts/README.md`):

```bash
node scripts/ibge-sedes.js      # → supabase/cargas/ibge_sedes.sql   (coordenadas + distâncias)
node scripts/anatel-ddd.js      # → supabase/cargas/anatel_ddd.sql   (DDD)
node scripts/tse-prefeitos.js   # → supabase/cargas/tse_prefeitos.sql (prefeito eleito)
```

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
