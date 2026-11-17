# Supabase — CompareCidades

## Como aplicar (SQL Editor do Supabase)

Cole e rode **um arquivo por vez, nesta ordem**. Cada arquivo roda numa transação: se der erro, nada fica pela metade.

| # | Arquivo | Conteúdo |
|---|---------|----------|
| 1 | `migrations/20261110000001_estrutura.sql` | 12 tabelas |
| 2 | `migrations/20261110000002_seguranca.sql` | RLS, bucket `banners`, Realtime |
| 3 | `migrations/20261110000003_funcoes.sql` | busca, pesquisa + fila, temperatura, estatísticas, revisão |
| 4 | `migrations/20261110000004_catalogo.sql` | 5 grupos, configurações, 102 indicadores |
| 5 | `migrations/20261110000005_carga_ibge.sql` | função `carregar_ibge()` |
| 6 | `migrations/20261117000006_site_banco.sql` | parâmetros do questionário (leitura pública) e `buscar_municipios` com filtro por UF |

## Depois das migrations

**1. Carregar estados e municípios do IBGE** (leva ~1 min):

```sql
set statement_timeout = '5min';
select public.carregar_ibge();
```

Retorna algo como `{"estados": 27, "municipios": 5571, "censo_atualizados": 5570, "valores_ibge": 27850, "erro_censo": null}`.

**2. Criar o admin:** em *Authentication → Users → Add user*, crie o usuário com e-mail e senha. Depois:

```sql
insert into public.admins (user_id, nome)
select id, 'Administrador' from auth.users where email = 'SEU_EMAIL_AQUI';
```

**3. Agendamento diário (opcional, quando a coleta por IA existir):** em *Integrations → Cron*, ative o `pg_cron` e crie:

```sql
select cron.schedule('cc-rotina-diaria', '0 6 * * *', $$ select public.enfileirar_agendadas(); $$);
```

## Regras principais

- **Visitante** só lê `estados`, `municipios`, `indicadores` ativos, `valores` e `banners` ativos. Grava só pelas funções `registrar_acesso` e `registrar_pesquisa`.
- **Admin** é quem está na tabela `admins`.
- **Coleta (Edge Function)** usa a `service_role`, que ignora o RLS.
- **Temperatura:** ativa (pesquisada em até 30 dias ou prioritária), morna (até 180 dias, com intervalo ×2) e fria (fora da rotina). Tudo ajustável em `configuracoes`.
- **Sob demanda:** até `fila.max_cidades_sob_demanda_por_dia` cidades por dia. Acima disso, a cidade entra na rotina normal. Cada cidade × grupo tem no máximo uma coleta por vez.
